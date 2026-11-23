// Organizing (bg/organize.js): what is refused before anything reaches the server. The changes themselves are
// tested end to end against a real Vaultwarden (tests/e2e-organize*.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const storage = { get: async () => ({ account: { server: 'https://vault.test' } }), set: async () => {}, remove: async () => {}, setAccessLevel: async () => {} };
globalThis.chrome = { storage: { local: storage, session: storage }, runtime: { getURL: (p) => p } };
const { state } = await import('../src/bg/store.js');
const org = await import('../src/bg/organize.js');
const { REPROMPT_REQUIRED } = await import('../src/core/vault.js');

const calls = [];
state.api = new Proxy({ base: 'https://vault.test' }, { get: (t, k) => (k in t || k === 'then' ? t[k] : (...a) => { calls.push([k, ...a]); return Promise.reject(new Error('server reached')); }) });
state.ring = { orgKeys: new Map([['fam', {}], ['acme', {}]]) };
state.folders = [{ id: 'work', name: 'Work' }];
state.collections = [
  { id: 'shared', organizationId: 'fam', readOnly: false },
  { id: 'fin', organizationId: 'acme', readOnly: true },
  { id: 'eng', organizationId: 'acme', readOnly: false },
];
const items = [
  { id: 'mine', organizationId: null },
  { id: 'files', organizationId: null, attachments: [{ id: 'a' }] },
  { id: 'fam1', organizationId: 'fam', collectionIds: ['shared'] },
  { id: 'acme1', organizationId: 'acme', collectionIds: ['eng'] },
  { id: 'view', organizationId: 'fam', collectionIds: ['shared'], edit: false },
  { id: 'bank', organizationId: null, reprompt: 1 },
  { id: 'nodel', organizationId: 'fam', collectionIds: ['shared'], permissions: { delete: false } },
  { id: 'orgfiles', organizationId: 'fam', collectionIds: ['shared'], attachments: [{ id: 'b' }] },
  { id: 'famrp', organizationId: 'fam', collectionIds: ['shared'], reprompt: 1 },
];
state.ciphers = new Map(items.map((c) => [c.id, c]));
state.index = items.map((c) => ({ id: c.id, reprompt: c.reprompt ?? 0 }));

const refused = async (p, re) => {
  const before = calls.length;
  await assert.rejects(p, re);
  assert.equal(calls.length, before, 'nothing sent to the server');
};

test('unknown, view-only or no items are refused', async () => {
  await refused(org.moveToFolder({ ids: [] }), /at least one item/);
  await refused(org.moveToFolder({ ids: 'mine' }), /at least one item/);
  await refused(org.moveToFolder({ ids: ['nope'] }), /not found/);
  await refused(org.toCollection({ ids: ['view'], collectionId: 'shared' }), /only view/);
  await refused(org.moveToFolder({ ids: Array.from({ length: 501 }, () => 'mine') }), /at least one item/);
});

test('folder must exist', async () => {
  await refused(org.moveToFolder({ ids: ['mine'], folderId: 'nope' }), /Folder not found/);
  await refused(org.folderRename({ id: 'nope', name: 'x' }), /Folder not found/);
  await refused(org.folderDelete({ id: 'nope' }), /Folder not found/);
  await refused(org.folderRename({ id: 'work', name: '   ' }), /Name is required/);
  await refused(org.folderRename({ id: 'work', name: 'x'.repeat(201) }), /too long/);
});

test('collections: read-only, unknown and other organisations are refused', async () => {
  await refused(org.toCollection({ ids: ['mine'], collectionId: 'nope' }), /Collection not found/);
  await refused(org.toCollection({ ids: ['acme1'], collectionId: 'fin' }), /only view this collection/);
  await refused(org.toCollection({ ids: ['fam1'], collectionId: 'eng' }), /explicit confirmation/);
  await refused(org.toCollection({ ids: ['mine', 'fam1'], collectionId: 'eng' }), /explicit confirmation/);
  await refused(org.toCollection({ ids: ['files'], collectionId: 'shared' }), /attachments/);
});

test('re-prompt items need a share grant before they go to a collection', async () => {
  await refused(org.toCollection({ ids: ['bank'], collectionId: 'shared' }), (e) => e.message === REPROMPT_REQUIRED);
  await refused(org.toCollection({ ids: ['bank'], collectionId: 'shared', grants: { bank: 'made-up' } }), (e) => e.message === REPROMPT_REQUIRED);
});

test('moving out of an organisation: explicit confirmation, delete permission, no attachments, grants', async () => {
  await refused(org.toPersonal({ ids: ['fam1'] }), /explicit confirmation/);
  await refused(org.toPersonal({ ids: ['nodel'], confirmed: true }), /cannot delete/);
  await refused(org.toPersonal({ ids: ['orgfiles'], confirmed: true }), /attachments/);
  await refused(org.toPersonal({ ids: ['view'], confirmed: true }), /only view/);
  await refused(org.toPersonal({ ids: ['famrp'], confirmed: true }), (e) => e.message === REPROMPT_REQUIRED);
  await refused(org.toCollection({ ids: ['nodel'], collectionId: 'eng', confirmed: true }), /cannot delete/);
});

test('an item stays in at least one collection', async () => {
  await refused(org.removeFromCollection({ id: 'fam1', collectionId: 'shared' }), /at least one collection/);
  await refused(org.removeFromCollection({ id: 'acme1', collectionId: 'fin' }), /only view this collection/);
});

test('folders work for view-only items too (they are the user\'s own)', async () => {
  await assert.rejects(org.moveToFolder({ ids: ['view'], folderId: 'work' }), /server reached/);
  assert.deepEqual(calls.at(-1), ['moveCiphers', ['view'], 'work']);
});

test('a folder move of a re-prompt item needs no confirmation', async () => {
  await assert.rejects(org.moveToFolder({ ids: ['bank'], folderId: 'work' }), /server reached/);
  assert.deepEqual(calls.at(-1), ['moveCiphers', ['bank'], 'work']);
});
