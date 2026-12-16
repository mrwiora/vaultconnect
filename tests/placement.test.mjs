// "Save to" for new items (ui/placement.js): which rows the picker offers, and what choosing one does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePlacement, placementRows, choosePlacement } from '../src/ui/placement.js';

const struct = {
  folders: [{ id: 'work', name: 'Work' }, { id: 'trips', name: 'Trips' }],
  orgs: [
    { id: 'fam', name: 'Family', collections: [{ id: 'shared', name: 'Shared' }, { id: 'travel', name: 'Travel' }, { id: 'adm', name: 'Admins', readOnly: true }] },
    { id: 'one', name: 'Solo', collections: [{ id: 'only', name: 'Only' }] },
    { id: 'ro', name: 'Viewer', collections: [{ id: 'v', name: 'Look', readOnly: true }] },
  ],
};
const labels = { owner: 'Owner', folder: 'Folder', personal: 'Personal', noFolder: 'No folder',
  newFolder: (n) => `New folder "${n}"`, collections: (o) => `Collections in ${o}` };
const personal = normalizePlacement({}, struct);
const rows = (p, q = '') => placementRows(struct, p, q, labels);
const labelsOf = (r) => r.map((x) => (x.checked ? `[${x.label}]` : x.disabled ? `(${x.label})` : x.label));

test('without a search: owners, folders, and collections only for a chosen organisation', () => {
  assert.deepEqual(labelsOf(rows(personal)), ['Owner', '[Personal]', 'Family', 'Solo', '(Viewer)', 'Folder', '[No folder]', 'Work', 'Trips']);
  const fam = choosePlacement(struct, personal, { kind: 'owner', id: 'fam' });
  assert.deepEqual(fam.collectionIds, [], 'several writable collections: the user chooses');
  assert.deepEqual(labelsOf(rows(fam)).slice(-4), ['Collections in Family', 'Shared', 'Travel', '(Admins)']);
  assert.deepEqual(choosePlacement(struct, personal, { kind: 'owner', id: 'one' }).collectionIds, ['only'], 'a single one is preselected');
});

test('collections toggle, read-only ones and organisations without a writable one cannot be chosen', () => {
  let p = choosePlacement(struct, personal, { kind: 'owner', id: 'fam' });
  p = choosePlacement(struct, p, { kind: 'col', id: 'shared' });
  p = choosePlacement(struct, p, { kind: 'col', id: 'travel' });
  assert.deepEqual(p.collectionIds, ['shared', 'travel']);
  p = choosePlacement(struct, p, { kind: 'col', id: 'shared' });
  assert.deepEqual(p.collectionIds, ['travel']);
  const adm = rows(p).find((r) => r.id === 'adm');
  assert.deepEqual(choosePlacement(struct, p, adm), p);
  const viewer = rows(p).find((r) => r.id === 'ro');
  assert.equal(choosePlacement(struct, p, viewer).organizationId, 'fam');
  assert.deepEqual(choosePlacement(struct, p, { kind: 'owner', id: null }), { ...p, organizationId: null, collectionIds: [] });
});

test('search filters every group and offers a new folder when no folder has that name', () => {
  assert.deepEqual(labelsOf(rows(personal, 'tr')), ['Folder', 'Trips', 'New folder "tr"']);
  assert.deepEqual(labelsOf(rows(personal, 'trips')), ['Folder', 'Trips'], 'an existing name: no new folder');
  assert.deepEqual(labelsOf(rows(personal, 'TRIPS')), ['Folder', 'Trips'], 'case does not matter');
  const p = choosePlacement(struct, personal, rows(personal, '  Bank ').at(-1));
  assert.deepEqual([p.folderId, p.newFolder], [null, 'Bank']);
  assert.deepEqual(labelsOf(rows(p)).slice(5), ['Folder', 'No folder', 'Work', 'Trips', '[New folder "Bank"]']);
  assert.deepEqual(choosePlacement(struct, p, { kind: 'folder', id: 'work' }), { ...p, folderId: 'work', newFolder: '' });
});

test('normalize drops unknown owners, collections and folders', () => {
  assert.deepEqual(normalizePlacement({ organizationId: 'gone', collectionIds: ['shared'], folderId: 'gone', newFolder: ' x ' }, struct),
    { organizationId: null, collectionIds: [], folderId: null, newFolder: 'x' });
  assert.deepEqual(normalizePlacement({ organizationId: 'fam', collectionIds: ['adm', 'shared', 'shared', 'only'] }, struct).collectionIds, ['shared']);
});

test('the new-folder suggestion comes after every match, also after collections', () => {
  const fam = choosePlacement(struct, personal, { kind: 'owner', id: 'fam' });
  assert.deepEqual(labelsOf(rows(fam, 'shared')), ['Collections in Family', 'Shared', 'New folder "shared"']);
});
