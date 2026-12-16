// SPDX-License-Identifier: AGPL-3.0-or-later
// Where a new item goes ("Save to" in the popup): owner (Personal or an organisation), collections of that
// organisation, and a folder (an existing one or a new one, created on save). Only the choices: the background
// checks them again when saving (bg/items.js).

/** @typedef {{ organizationId: string|null, collectionIds: string[], folderId: string|null, newFolder: string }} Placement */

/** A placement with every field set; unknown or unusable parts dropped. */
export function normalizePlacement(p, struct) {
  const org = struct.orgs.find((o) => o.id === p?.organizationId);
  const writable = new Set(org ? writableOf(org).map((c) => c.id) : []);
  return {
    organizationId: org ? org.id : null,
    collectionIds: org ? [...new Set(p.collectionIds ?? [])].filter((id) => writable.has(id)) : [],
    folderId: struct.folders.some((f) => f.id === p?.folderId) ? p.folderId : null,
    newFolder: typeof p?.newFolder === 'string' ? p.newFolder.trim().slice(0, 200) : '',
  };
}

const writableOf = (org) => (org.collections ?? []).filter((c) => !c.readOnly);
const fold = (s) => String(s ?? '').toLocaleLowerCase();

/**
 * The picker's rows for a search text: headings and choices, grouped Owner / Folder / Collections (of the chosen
 * organisation). `labels` gives the fixed texts (personal, noFolder, newFolder(name), owner, folder, collections(org)).
 */
export function placementRows(struct, placement, query, labels) {
  const q = fold(query).trim();
  const hit = (name) => !q || fold(name).includes(q);
  const rows = [];
  const group = (heading, choices) => {
    const shown = choices.filter((c) => hit(c.label));
    if (shown.length) rows.push({ kind: 'head', label: heading }, ...shown);
  };
  group(labels.owner, [
    { kind: 'owner', id: null, label: labels.personal, checked: !placement.organizationId },
    ...struct.orgs.map((o) => ({ kind: 'owner', id: o.id, label: o.name, checked: placement.organizationId === o.id,
      disabled: !writableOf(o).length })),
  ]);
  const folders = [
    { kind: 'folder', id: null, label: labels.noFolder, checked: !placement.folderId && !placement.newFolder },
    ...struct.folders.map((f) => ({ kind: 'folder', id: f.id, label: f.name, checked: placement.folderId === f.id })),
  ];
  const typed = String(query ?? '').trim();
  const exists = (name) => struct.folders.some((f) => fold(f.name) === fold(name));
  const shownFolders = folders.filter((c) => hit(c.label));
  const chosenNew = placement.newFolder && hit(placement.newFolder)
    ? [{ kind: 'newFolder', name: placement.newFolder, label: labels.newFolder(placement.newFolder), checked: true }] : [];
  if (shownFolders.length || chosenNew.length) rows.push({ kind: 'head', label: labels.folder }, ...shownFolders, ...chosenNew);
  const org = struct.orgs.find((o) => o.id === placement.organizationId);
  if (org) {
    group(labels.collections(org.name), (org.collections ?? []).map((c) => ({ kind: 'col', id: c.id, label: c.name,
      checked: placement.collectionIds.includes(c.id), disabled: !!c.readOnly })));
  }
  // Last: a search that names no folder can become one (after every match, so Enter takes a match first)
  if (typed && !exists(typed) && fold(typed) !== fold(placement.newFolder)) {
    rows.push({ kind: 'newFolder', name: typed.slice(0, 200), label: labels.newFolder(typed.slice(0, 200)), checked: false });
  }
  return rows;
}

/** The placement after choosing a row. */
export function choosePlacement(struct, placement, row) {
  const p = { ...placement, collectionIds: [...placement.collectionIds] };
  if (row.disabled) return p;
  if (row.kind === 'owner') {
    if (row.id === p.organizationId) return p;
    const org = struct.orgs.find((o) => o.id === row.id);
    const writable = org ? writableOf(org) : [];
    p.organizationId = org ? org.id : null;
    p.collectionIds = writable.length === 1 ? [writable[0].id] : [];
  } else if (row.kind === 'folder') {
    p.folderId = row.id;
    p.newFolder = '';
  } else if (row.kind === 'newFolder') {
    p.folderId = null;
    p.newFolder = row.name;
  } else if (row.kind === 'col') {
    p.collectionIds = p.collectionIds.includes(row.id) ? p.collectionIds.filter((id) => id !== row.id) : [...p.collectionIds, row.id];
  }
  return p;
}
