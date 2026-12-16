// Saving a new item (bg/items.js `save`): where it goes (owner, collections, folder) is checked before anything
// reaches the server, and a folder created for it is taken back when the item cannot be created.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const storage = { get: async () => ({ account: { server: 'https://vault.test' } }), set: async () => {}, remove: async () => {}, setAccessLevel: async () => {} };
globalThis.chrome = { storage: { local: storage, session: storage }, runtime: { getURL: (p) => p } };
const { state } = await import('../src/bg/store.js');
const { save } = await import('../src/bg/items.js');
const { SymmetricKey, randomBytes } = await import('../src/core/crypto.js');

const calls = [];
let reply = {}; // method -> function returning the server's answer
state.api = new Proxy({ base: 'https://vault.test' }, { get: (t, k) => (k in t || k === 'then' ? t[k] : (...a) => {
  calls.push(k);
  return reply[k] ? reply[k](...a) : Promise.reject(new Error('server reached'));
}) });
const key = () => SymmetricKey.fromBytes(randomBytes(64));
state.userId = 'me';
state.ring = { userKey: key(), orgKeys: new Map([['fam', key()], ['acme', key()]]) };
state.orgs = [{ id: 'fam', name: 'Family' }, { id: 'acme', name: 'Acme' }];
state.folders = [{ id: 'work', name: 'Work' }];
state.collections = [
  { id: 'shared', organizationId: 'fam', readOnly: false },
  { id: 'fin', organizationId: 'acme', readOnly: true },
];

const item = (extra = {}) => ({ name: 'Example', username: 'u', password: 'p', uris: [], ...extra });

test('an organisation item needs a writable collection of that organisation; nothing is created before', async () => {
  for (const placement of [
    { organizationId: 'fam', collectionIds: [] },
    { organizationId: 'fam', collectionIds: ['fin'] }, // another organisation's
    { organizationId: 'acme', collectionIds: ['fin'] }, // read-only
  ]) {
    calls.length = 0;
    await assert.rejects(save({ id: null, item: item({ ...placement, newFolder: 'Trips' }) }), /at least one collection/);
    assert.deepEqual(calls, [], 'nothing sent to the server');
  }
  await assert.rejects(save({ id: null, item: item({ organizationId: 'nope', collectionIds: ['shared'] }) }), /Unknown organisation/);
});

test('a new folder name is checked, an existing one with that name is reused', async () => {
  calls.length = 0;
  await assert.rejects(save({ id: null, item: item({ newFolder: 'x'.repeat(201) }) }), /too long/);
  assert.deepEqual(calls, []);
  let sent;
  reply = { createCipher: async (c) => { sent = c; return { id: 'new' }; } };
  await save({ id: null, item: item({ newFolder: ' Work ' }) }).catch(() => {}); // the sync afterwards is not faked
  assert.equal(sent?.folderId, 'work');
  assert.ok(!calls.includes('createFolder'));
});

test('a created folder is deleted again when the item cannot be created', async () => {
  calls.length = 0;
  const deleted = [];
  reply = {
    createFolder: async () => ({ id: 'f-new' }),
    createOrgCipher: async () => { throw new Error('refused by the server'); },
    deleteFolder: async (id) => { deleted.push(id); },
  };
  await assert.rejects(save({ id: null, item: item({ organizationId: 'fam', collectionIds: ['shared'], newFolder: 'Trips' }) }), /refused by the server/);
  assert.deepEqual(calls, ['createFolder', 'createOrgCipher', 'deleteFolder']);
  assert.deepEqual(deleted, ['f-new']);
});
