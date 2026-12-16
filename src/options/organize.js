// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings page, "Organize" tab: folders, organisations and collections on the left, items on the right. Items
// are moved by dragging (one, or all selected) or with "Move to…" (keyboard). The background checks and does
// every change (bg/organize.js); this page only decides what to offer.
import { t } from '../ui/i18n.js';
import { send } from '../ui/msg.js';
import { icon } from '../ui/icons.js';
import { askReprompt } from '../ui/reprompt.js';
import { openPopupOr } from '../ui/windows.js';

const $ = (id) => document.getElementById(id);
const DRAG_TYPE = 'application/x-vaultconnect-items';

let items = [];
let struct = { folders: [], orgs: [] };
let filter = 'all'; // 'all' | 'folder:<id>' | 'folder:' (no folder) | 'col:<id>'
const selected = new Set();
let dragging = null; // ids being dragged
let pressing = false; // the pointer is down on a row: a drag may start
let redrawLater = false; // a live update came in while pressing or dragging: redraw afterwards (keeps source and target)
let editingFolder = null; // folder id being renamed, '' for a new one, null: none
let queue = Promise.resolve(); // changes, one after the other (see run)
let lastStatus = null;
let selectNext = null; // item to select once the list is loaded (opened from the popup's "Organize…")

function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children.filter((c) => c != null && c !== false));
  return e;
}
function iconEl(name, size = 16) {
  const s = el('span', { className: 'ic' });
  s.innerHTML = icon(name, size); // static SVG from ui/icons.js, no data
  return s;
}

const collections = () => struct.orgs.flatMap((o) => o.collections.map((c) => ({ ...c, orgId: o.id, orgName: o.name })));
const collection = (id) => collections().find((c) => c.id === id);
const folderName = (id) => struct.folders.find((f) => f.id === id)?.name ?? t('noFolder');
const byId = (id) => items.find((x) => x.id === id);

// ---------- what may go where (the background checks the same) ----------

function allowed(target, ids) {
  if (!ids?.length) return false;
  const all = ids.map(byId);
  if (all.some((x) => !x)) return false;
  if (target.kind === 'folder') return true;
  if (all.some((x) => x.readOnly)) return false;
  // Personal: organisation items only (moved out: copy, then delete the original)
  if (target.kind === 'personal') return all.some((x) => x.organizationId);
  const c = collection(target.id);
  return !!c && !c.readOnly;
}

/** Items that leave their organisation for `orgId` (null: personal), grouped by organisation name. */
function leaving(ids, orgId) {
  const by = new Map();
  for (const x of ids.map(byId)) {
    if (x.organizationId && x.organizationId !== orgId) by.set(x.orgName, (by.get(x.orgName) ?? 0) + 1);
  }
  return by;
}

/** Explicit confirmation for moving out of organisations (the originals are deleted there). */
async function confirmMoveOut(by, targetName) {
  if (!by.size) return true;
  const n = [...by.values()].reduce((a, b) => a + b, 0);
  const orgs = [...by.keys()].join(', ');
  return confirmDialog({
    title: t('orgOutTitle', orgs),
    text: t('orgOutText', n, targetName, orgs),
    note: t('orgOutNote'),
    ack: t('orgOutAck', orgs),
    ok: t('orgOutOk', targetName),
  });
}

function status(text, error = false) {
  $('org-status').textContent = text;
  $('org-status').classList.toggle('error', error);
}

/** A small confirmation dialog; resolves true on OK. */
function confirmDialog({ title, text, note = '', ok, ack = '' }) {
  const dlg = $('org-dialog');
  $('org-dlg-title').textContent = title;
  $('org-dlg-text').textContent = text;
  $('org-dlg-note').textContent = note;
  $('org-dlg-note').hidden = !note;
  $('org-dlg-ok').textContent = ok;
  // `ack`: OK only after ticking it (for what cannot be undone)
  $('org-dlg-ack-wrap').hidden = !ack;
  $('org-dlg-ack-text').textContent = ack;
  $('org-dlg-ack').checked = false;
  $('org-dlg-ok').disabled = !!ack;
  $('org-dlg-ack').onchange = () => { $('org-dlg-ok').disabled = !$('org-dlg-ack').checked; };
  return new Promise((resolve) => {
    const done = (v) => { dlg.close(); resolve(v); };
    $('org-dlg-ok').onclick = () => done(true);
    $('org-dlg-cancel').onclick = () => done(false);
    dlg.oncancel = (e) => { e.preventDefault(); done(false); };
    dlg.showModal();
    $('org-dlg-cancel').focus();
  });
}

/**
 * One change at a time, in the order the user asked for them; the tab is redrawn from the synced vault after each,
 * so the next one is decided on fresh data. A change asked for while another runs waits for it: the vault (and the
 * list) can show the first change before its request has returned, so a drop or click right after it is common.
 */
function run(fn) {
  queue = queue.then(async () => {
    try { await fn(); } catch (e) { status(e.message, true); }
    if (lastStatus) await renderOrganize(lastStatus).catch(() => {});
  });
  return queue;
}

/**
 * Move `ids` to a target (folder or collection), asking first where that is needed. The selection is used up at
 * once, not only when the server has answered: a drag right after must not carry it again. It comes back if the
 * move is cancelled or fails.
 */
function apply(target, ids) {
  const had = ids.filter((id) => selected.delete(id));
  if (had.length) render();
  return run(async () => {
    let moved = false;
    try { moved = await move(target, ids); } finally {
      if (!moved) for (const id of had) if (byId(id)) selected.add(id);
    }
  });
}

/** The move itself: true when done, false when not allowed or cancelled (throws when it failed). */
async function move(target, ids) {
  if (!allowed(target, ids)) return false;
  const n = ids.length;
  if (target.kind === 'folder') {
    await send('moveToFolder', { ids, folderId: target.id || null });
    status(target.id ? t('orgMovedFolder', n, folderName(target.id)) : t('orgNoFolderDone', n));
    return true;
  }
  // Items that ask for the master password again: one confirmation for all of them.
  const grantsFor = async () => {
    const ask = ids.filter((id) => byId(id).reprompt);
    return ask.length ? askReprompt({ ids: ask }, 'share') : {};
  };
  if (target.kind === 'personal') {
    if (!(await confirmMoveOut(leaving(ids, null), t('orgPersonal')))) return false;
    const grants = await grantsFor();
    if (!grants) return false;
    const r = await send('toPersonal', { ids, grants, confirmed: true });
    status(t('orgToPersonalDone', r.moved));
    return true;
  }
  const c = collection(target.id);
  const out = leaving(ids, c.orgId);
  if (!(await confirmMoveOut(out, c.orgName))) return false;
  const personal = ids.filter((id) => !byId(id).organizationId);
  if (personal.length && !(await confirmDialog({
    title: t('orgMoveTitle', c.orgName),
    text: t('orgMoveText', personal.length, c.name, c.orgName),
    note: t('orgMoveNote'),
    ok: t('orgMoveOk', c.orgName),
  }))) return false;
  const grants = await grantsFor();
  if (!grants) return false;
  const r = await send('toCollection', { ids, collectionId: c.id, grants, confirmed: out.size > 0 });
  status(t('orgToCollectionDone', r.added + r.moved, `${c.orgName} › ${c.name}`));
  return true;
}

// ---------- tree ----------

function node(target, label, count, iconName, extra = {}) {
  const key = target.kind === 'folder' ? `folder:${target.id ?? ''}` : target.kind === 'personal' ? 'personal' : `col:${target.id}`;
  const b = el('button', { type: 'button', className: 'org-node' }, iconEl(iconName), el('span', { className: 'grow', textContent: label }),
    extra.readOnly ? el('span', { className: 'ro', title: t('readOnly') }, iconEl('lock', 13)) : null,
    el('span', { className: 'count', textContent: String(count) }));
  b.dataset.target = key;
  if (filter === key) { b.classList.add('on'); b.setAttribute('aria-current', 'true'); }
  b.onclick = () => { filter = key; selected.clear(); render(); };
  b.addEventListener('dragover', (e) => {
    if (!dragging || !allowed(target, dragging)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    b.classList.add('hot');
  });
  b.addEventListener('dragleave', () => b.classList.remove('hot'));
  b.addEventListener('drop', (e) => {
    e.preventDefault();
    b.classList.remove('hot');
    const ids = dragging;
    endDrag();
    if (ids) apply(target, ids);
  });
  b._target = target;
  return b;
}

function folderEditor(folder) {
  const input = el('input', { type: 'text', value: folder?.name ?? '', className: 'org-folder-input' });
  input.setAttribute('aria-label', t(folder ? 'orgRenameFolder' : 'orgNewFolder'));
  let done = false;
  const finish = (save) => {
    if (done) return; // Enter, then the blur of the removed input: once
    done = true;
    editingFolder = null;
    const name = input.value.trim();
    run(async () => {
      if (save && name && name !== folder?.name) {
        if (folder) await send('folderRename', { id: folder.id, name });
        else await send('folderCreate', { name });
        status(t(folder ? 'orgFolderRenamed' : 'orgFolderCreated', name));
      }
    });
    render();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => { if (editingFolder !== null) finish(true); });
  queueMicrotask(() => { input.focus(); input.select(); });
  return el('div', { className: 'org-node editing' }, iconEl('folder'), input);
}

function renderTree() {
  const tree = $('org-tree');
  const all = el('button', { type: 'button', className: 'org-node' }, iconEl('items'), el('span', { className: 'grow', textContent: t('orgAllItems') }),
    el('span', { className: 'count', textContent: String(items.length) }));
  if (filter === 'all') { all.classList.add('on'); all.setAttribute('aria-current', 'true'); }
  all.onclick = () => { filter = 'all'; selected.clear(); render(); };

  const add = el('button', { type: 'button', className: 'icon org-add', title: t('orgNewFolder') }, iconEl('plus'));
  add.setAttribute('aria-label', t('orgNewFolder'));
  add.onclick = () => { editingFolder = ''; render(); };
  const parts = [all, el('div', { className: 'org-head' }, el('span', { textContent: t('orgMyFolders') }), add)];
  parts.push(node({ kind: 'folder', id: null }, t('noFolder'), items.filter((x) => !x.folderId).length, 'folder'));
  for (const f of struct.folders) {
    if (editingFolder === f.id) { parts.push(folderEditor(f)); continue; }
    const n = node({ kind: 'folder', id: f.id }, f.name, items.filter((x) => x.folderId === f.id).length, 'folder');
    const rename = el('button', { type: 'button', className: 'icon org-act', title: t('orgRenameFolder') }, iconEl('pencil', 14));
    rename.setAttribute('aria-label', t('orgRenameFolderNamed', f.name));
    rename.onclick = () => { editingFolder = f.id; render(); };
    const del = el('button', { type: 'button', className: 'icon org-act', title: t('orgDeleteFolder') }, iconEl('trash', 14));
    del.setAttribute('aria-label', t('orgDeleteFolderNamed', f.name));
    del.onclick = () => run(async () => {
      if (!struct.folders.some((x) => x.id === f.id)) return; // deleted meanwhile (e.g. clicked twice)
      const count = items.filter((x) => x.folderId === f.id).length;
      if (!(await confirmDialog({ title: t('orgDeleteTitle', f.name), text: t('orgDeleteText', count), ok: t('delete') }))) return;
      await send('folderDelete', { id: f.id });
      if (filter === `folder:${f.id}`) filter = 'all';
      status(t('orgFolderDeleted', f.name));
    });
    parts.push(el('div', { className: 'org-row-node' }, n, el('span', { className: 'org-acts' }, rename, del)));
  }
  if (editingFolder === '') parts.push(folderEditor(null));
  parts.push(el('div', { className: 'org-head' }, el('span', { textContent: t('orgOwners') })));
  parts.push(node({ kind: 'personal' }, t('orgPersonal'), items.filter((x) => !x.organizationId).length, 'user'));
  for (const o of struct.orgs) {
    parts.push(el('div', { className: 'org-head' }, el('span', { className: 'org-name' }, iconEl('org', 14), el('span', { textContent: o.name }))));
    for (const c of o.collections) {
      parts.push(node({ kind: 'col', id: c.id }, c.name, items.filter((x) => x.collectionIds?.includes(c.id)).length, 'collection', { readOnly: c.readOnly }));
    }
  }
  tree.replaceChildren(...parts);
}

// ---------- list ----------

function shown() {
  const q = $('org-search').value.trim().toLowerCase();
  let list = items;
  if (filter.startsWith('folder:')) { const id = filter.slice(7) || null; list = list.filter((x) => (x.folderId ?? null) === id); }
  else if (filter.startsWith('col:')) { const id = filter.slice(4); list = list.filter((x) => x.collectionIds?.includes(id)); }
  else if (filter === 'personal') list = list.filter((x) => !x.organizationId);
  if (q) list = list.filter((x) => x.name.toLowerCase().includes(q) || (x.host ?? '').toLowerCase().includes(q));
  return list;
}

function chip(text, iconName, cls = '') {
  return el('span', { className: `chip ${cls}`.trim() }, iconName ? iconEl(iconName, 12) : null, el('span', { textContent: text }));
}

function row(x) {
  const li = el('li', { className: 'org-item', draggable: true });
  li.dataset.id = x.id;
  if (selected.has(x.id)) li.classList.add('sel');
  const box = el('input', { type: 'checkbox', checked: selected.has(x.id) });
  box.setAttribute('aria-label', t('orgSelect', x.name));
  box.onchange = () => { if (box.checked) selected.add(x.id); else selected.delete(x.id); li.classList.toggle('sel', box.checked); renderBar(); };
  // Where it belongs, from the narrowest: folder, collection(s), organisation (or personal)
  const chips = el('span', { className: 'chips' });
  if (x.folderId) chips.append(chip(folderName(x.folderId), 'folder'));
  for (const id of x.collectionIds ?? []) {
    const c = collection(id);
    if (!c) continue;
    const ch = chip(c.name, 'collection');
    if ((x.collectionIds.length > 1) && !c.readOnly && !x.readOnly) {
      const rm = el('button', { type: 'button', className: 'chip-x', title: t('orgRemoveFrom', c.name) }, iconEl('x', 10));
      rm.setAttribute('aria-label', t('orgRemoveFromNamed', x.name, c.name));
      rm.onclick = () => run(async () => {
        await send('removeFromCollection', { id: x.id, collectionId: c.id });
        status(t('orgRemoved', x.name, c.name));
      });
      ch.append(rm);
    }
    chips.append(ch);
  }
  chips.append(chip(x.orgName ?? t('orgPersonal'), x.orgName ? 'org' : 'user', 'own'));
  li.append(el('span', { className: 'grip' }, iconEl('grip', 14)), box,
    el('span', { className: 'avatar', textContent: (x.name[0] ?? '?').toUpperCase() }),
    el('span', { className: 'who' }, el('span', { className: 'name', textContent: x.name }), el('span', { className: 'host', textContent: x.host ?? '' })),
    chips);
  li.addEventListener('dragstart', (e) => {
    dragging = selected.has(x.id) ? [...selected] : [x.id];
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(dragging));
    e.dataTransfer.setData('text/plain', t('orgDragCount', dragging.length));
    e.dataTransfer.effectAllowed = 'move';
    markTargets();
    for (const r of document.querySelectorAll('.org-item')) r.classList.toggle('drag', dragging.includes(r.dataset.id));
  });
  li.addEventListener('dragend', endDrag);
  return li;
}

/** While dragging: allowed targets outlined, the others greyed out. */
function markTargets() {
  for (const b of document.querySelectorAll('#org-tree .org-node[data-target]')) {
    const ok = allowed(b._target, dragging);
    b.classList.toggle('can', ok);
    b.classList.toggle('no', !ok);
  }
}
function endDrag() {
  dragging = null;
  for (const b of document.querySelectorAll('#org-tree .org-node')) b.classList.remove('can', 'no', 'hot');
  for (const r of document.querySelectorAll('.org-item.drag')) r.classList.remove('drag');
  redrawIfDue();
}
function redrawIfDue() {
  if (redrawLater && !dragging && !pressing) { redrawLater = false; render(); }
}
$('org-list').addEventListener('pointerdown', (e) => { if (e.button === 0 && e.target.closest('.org-item')) pressing = true; });
addEventListener('pointerup', () => { pressing = false; redrawIfDue(); });
addEventListener('dragstart', () => { pressing = false; });

/** The list ends above the window's bottom edge (with the help text below it): it scrolls, the page does not. */
function fitList() {
  const l = $('org-list');
  if (!l.isConnected || $('org-main').hidden) return;
  const below = $('org-main').getBoundingClientRect().bottom - l.getBoundingClientRect().bottom + 48;
  l.style.maxHeight = `${Math.max(200, Math.floor(innerHeight - (l.getBoundingClientRect().top + scrollY) - below))}px`;
}
addEventListener('resize', fitList);

function renderList() {
  const list = shown();
  $('org-list').replaceChildren(...list.map(row));
  requestAnimationFrame(fitList);
  $('org-list').setAttribute('aria-label', filter === 'all' ? t('orgAllItems') : filter === 'personal' ? t('orgPersonal') : filter.startsWith('col:') ? collection(filter.slice(4))?.name ?? '' : folderName(filter.slice(7) || null));
  $('org-empty').hidden = list.length > 0;
}

// ---------- "Move to…" (keyboard and mouse) ----------

function renderBar() {
  for (const id of [...selected]) if (!byId(id)) selected.delete(id);
  $('org-sel').textContent = selected.size ? t('orgSelected', selected.size) : '';
  $('org-move-btn').disabled = !selected.size;
  if (!selected.size) closeMenu();
}
function closeMenu() {
  $('org-menu').hidden = true;
  $('org-move-btn').setAttribute('aria-expanded', 'false');
}
function openMenu() {
  const ids = [...selected];
  const entry = (target, label, sub) => {
    const b = el('button', { type: 'button', className: 'org-menu-item', disabled: !allowed(target, ids) },
      el('span', { className: 'grow', textContent: label }), el('span', { className: 'muted small', textContent: sub }));
    b.setAttribute('role', 'menuitem');
    b.onclick = () => { closeMenu(); apply(target, ids); };
    return b;
  };
  $('org-menu').replaceChildren(
    entry({ kind: 'folder', id: null }, t('noFolder'), t('folder')),
    entry({ kind: 'personal' }, t('orgPersonal'), t('orgOwner')),
    ...struct.folders.map((f) => entry({ kind: 'folder', id: f.id }, f.name, t('folder'))),
    ...collections().map((c) => entry({ kind: 'col', id: c.id }, c.name, c.orgName)),
  );
  $('org-menu').hidden = false;
  $('org-move-btn').setAttribute('aria-expanded', 'true');
  $('org-menu').querySelector('button:not(:disabled)')?.focus();
}
$('org-move-btn').onclick = () => ($('org-menu').hidden ? openMenu() : closeMenu());
$('org-menu').addEventListener('keydown', (e) => {
  const all = [...$('org-menu').querySelectorAll('button:not(:disabled)')];
  const i = all.indexOf(document.activeElement);
  if (e.key === 'Escape') { e.preventDefault(); closeMenu(); $('org-move-btn').focus(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); all[(i + 1) % all.length]?.focus(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); all[(i - 1 + all.length) % all.length]?.focus(); }
});
document.addEventListener('click', (e) => { if (!e.target.closest('.org-move')) closeMenu(); });
$('org-search').addEventListener('input', () => renderList());
$('org-unlock').onclick = () => openPopupOr('unlock');

function render() {
  renderTree();
  renderList();
  renderBar();
}

/** Select this item (and only it) once the list is there: the popup's "Organize…" for one item. */
export function selectItem(id) { selectNext = typeof id === 'string' && id ? id : null; }

/**
 * Load and draw the tab for the current state (`st` from the status message). `passive`: a background event,
 * not the user (keeps the auto-lock timer running).
 */
export async function renderOrganize(st, passive = false) {
  lastStatus = st;
  const unlocked = st.configured && st.unlocked;
  $('org-locked').hidden = unlocked;
  $('org-main').hidden = !unlocked;
  if (!unlocked) {
    $('org-note').textContent = st.configured ? t('orgNeedUnlock') : t('needLogin');
    $('org-unlock').hidden = !st.configured;
    return;
  }
  const r = await send('list', { passive });
  items = [...r.items].sort((a, b) => a.name.localeCompare(b.name));
  struct = r.structure ?? struct;
  if (filter.startsWith('folder:') && filter !== 'folder:' && !struct.folders.some((f) => `folder:${f.id}` === filter)) filter = 'all';
  if (filter.startsWith('col:') && !collection(filter.slice(4))) filter = 'all';
  if (editingFolder !== null && document.activeElement?.classList.contains('org-folder-input')) return; // typing a name
  if (dragging || pressing) { redrawLater = true; return; }
  const pick = selectNext && items.some((x) => x.id === selectNext) ? selectNext : null;
  if (pick) { selectNext = null; filter = 'all'; $('org-search').value = ''; selected.clear(); selected.add(pick); }
  render();
  if (pick) document.querySelector(`.org-item[data-id="${CSS.escape(pick)}"]`)?.scrollIntoView({ block: 'center' });
}
