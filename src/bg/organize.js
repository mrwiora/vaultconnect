// SPDX-License-Identifier: AGPL-3.0-or-later
// Organizing items (settings page, "Organize" tab): folders, collections, moving personal items into an
// organisation; and managing folders. Every change is checked here against the synced state, then the vault is
// synced again.
import { state, getAccount, apiFor, doSync, writableCollections } from './store.js';
import { encrypt } from '../core/crypto.js';
import { cipherRequest, encryptForShare, indexEntry } from '../core/vault.js';
import { useGrant, RepromptAction } from './reprompt.js';
import { dlog } from './debug.js';

const MAX_ITEMS = 500;
const MAX_FOLDER_NAME = 200;

/** Known items for these ids (deduplicated); throws on anything else. */
function known(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_ITEMS) throw new Error('Choose at least one item');
  return [...new Set(ids)].map((id) => {
    const c = state.ciphers.get(id);
    if (!c || !state.index.some((e) => e.id === id)) throw new Error('Item not found');
    return c;
  });
}

/** Known items the user may change (not view-only). */
function editable(ids) {
  const items = known(ids);
  if (items.some((c) => c.edit === false)) throw new Error('You can only view this item');
  return items;
}

function writableCollection(collectionId) {
  const col = state.collections.find((c) => c.id === collectionId);
  if (!col) throw new Error('Collection not found');
  if (!writableCollections(col.organizationId).some((c) => c.id === col.id)) throw new Error('You can only view this collection');
  return col;
}

const api = async () => apiFor(await getAccount());

/** Move items into a folder (null: no folder). Folders are the user's own and apply to any item, view-only too. */
export async function moveToFolder({ ids, folderId = null }) {
  const items = known(ids);
  if (folderId !== null && !state.folders.some((f) => f.id === folderId)) throw new Error('Folder not found');
  await (await api()).moveCiphers(items.map((c) => c.id), folderId);
  dlog('vault', 'organize: moved to folder', { items: items.length });
  await doSync();
  return { ok: true };
}

/**
 * Leaving an organisation: the server cannot change an item's organisation, so the item is copied to the new owner
 * (the stored item as it is, re-encrypted with a new item key: passkeys, custom fields, history, folder and
 * favourite kept), the copy is checked to decrypt, and only then the original is deleted permanently. The page
 * asked the user explicitly first (`confirmed`): everyone else in the organisation loses the item.
 */
function checkMoveOut(c, confirmed) {
  if (!confirmed) throw new Error('Moving out of an organisation needs your explicit confirmation');
  if (c.attachments?.length) throw new Error('Items with attachments cannot be moved yet');
  if (c.permissions?.delete === false) throw new Error('You cannot delete this item in its organisation, so it cannot be moved out');
}

async function moveOut(a, c, { organizationId = null, collectionIds = [] }) {
  const wrapKey = organizationId ? state.ring.orgKeys.get(organizationId) : state.ring.userKey;
  if (!wrapKey) throw new Error('Unknown organisation');
  const { lastKnownRevisionDate, ...req } = await encryptForShare(cipherRequest(c, { userId: state.userId }),
    await state.ring.cipherKey(c), wrapKey, organizationId);
  const copy = organizationId ? await a.createOrgCipher(req, collectionIds) : await a.createCipher(req);
  try {
    if (!copy?.id) throw new Error('no copy');
    await indexEntry(copy, state.ring); // the copy decrypts with its new owner's key
  } catch (e) {
    if (copy?.id) await a.deleteCipherPermanently(copy.id).catch(() => {});
    throw new Error(`Moving failed, nothing changed (${e.message})`);
  }
  try {
    await a.deleteCipherPermanently(c.id);
  } catch (e) {
    throw new Error(`Copied, but the original could not be deleted in its organisation: ${e.message}. Both exist now.`);
  }
}

/**
 * Put items into a collection: items of its organisation get it added; personal items are moved into the
 * organisation with this collection; items of another organisation are moved out of theirs (copy, then delete:
 * needs `confirmed`). Items that ask for the master password again need a `share` grant each (id -> grant).
 */
export async function toCollection({ ids, collectionId, grants = {}, confirmed = false }) {
  const items = editable(ids);
  const col = writableCollection(collectionId);
  for (const c of items) {
    if (c.organizationId && c.organizationId !== col.organizationId) checkMoveOut(c, confirmed);
    if (!c.organizationId && c.attachments?.length) throw new Error('Items with attachments cannot be moved yet');
  }
  for (const c of items) useGrant(c.id, RepromptAction.Share, grants?.[c.id]);
  const a = await api();
  const orgKey = state.ring.orgKeys.get(col.organizationId);
  if (!orgKey) throw new Error('Unknown organisation');
  let moved = 0, added = 0;
  try {
    for (const c of items) {
      if (c.organizationId === col.organizationId) {
        if ((c.collectionIds ?? []).includes(col.id)) continue;
        await a.updateCipherCollections(c.id, [...(c.collectionIds ?? []), col.id]);
        added++;
      } else if (c.organizationId) {
        await moveOut(a, c, { organizationId: col.organizationId, collectionIds: [col.id] });
        moved++;
      } else {
        const req = await encryptForShare(cipherRequest(c, { userId: state.userId }), await state.ring.cipherKey(c), orgKey, col.organizationId);
        await a.shareCipher(c.id, req, [col.id]);
        moved++;
      }
    }
  } finally {
    dlog('vault', 'organize: to collection', { added, moved });
    await doSync();
  }
  return { ok: true, added, moved };
}

/** Move organisation items into the personal vault (copy, then delete the original: needs `confirmed`). */
export async function toPersonal({ ids, grants = {}, confirmed = false }) {
  const items = editable(ids).filter((c) => c.organizationId); // personal ones are there already
  for (const c of items) checkMoveOut(c, confirmed);
  for (const c of items) useGrant(c.id, RepromptAction.Share, grants?.[c.id]);
  const a = await api();
  let moved = 0;
  try {
    for (const c of items) { await moveOut(a, c, {}); moved++; }
  } finally {
    dlog('vault', 'organize: to personal', { moved });
    await doSync();
  }
  return { ok: true, moved };
}

/** Take an organisation item out of one collection; it stays in at least one. */
export async function removeFromCollection({ id, collectionId }) {
  const [c] = editable([id]);
  const col = writableCollection(collectionId);
  const now = c.collectionIds ?? [];
  if (!now.includes(col.id)) return { ok: true };
  if (now.length < 2) throw new Error('An item stays in at least one collection');
  await (await api()).updateCipherCollections(c.id, now.filter((x) => x !== col.id));
  await doSync();
  return { ok: true };
}

export function folderName(name) {
  const n = String(name ?? '').trim();
  if (!n) throw new Error('Name is required');
  if (n.length > MAX_FOLDER_NAME) throw new Error('Name is too long');
  return n;
}

export async function folderCreate({ name }) {
  const created = await (await api()).createFolder(await encrypt(folderName(name), state.ring.userKey));
  await doSync();
  return { ok: true, id: created?.id ?? null };
}

export async function folderRename({ id, name }) {
  if (!state.folders.some((f) => f.id === id)) throw new Error('Folder not found');
  await (await api()).updateFolder(id, await encrypt(folderName(name), state.ring.userKey));
  await doSync();
  return { ok: true };
}

/** Delete a folder; its items stay, without a folder (as in Bitwarden). */
export async function folderDelete({ id }) {
  if (!state.folders.some((f) => f.id === id)) throw new Error('Folder not found');
  await (await api()).deleteFolder(id);
  await doSync();
  return { ok: true };
}
