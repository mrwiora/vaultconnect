// "Fill anyway?" counts only for the tab and site the warning named.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = {};
let tab = { id: 1, url: 'https://other.example/login' };
const injected = [];
globalThis.chrome = {
  storage: {
    local: { get: async (k) => Object.fromEntries([k].flat().map((x) => [x, mem[x]])), set: async (o) => Object.assign(mem, o), remove: async () => {} },
    session: { get: async () => ({ lastActivity: Date.now() }), set: async () => {}, remove: async () => {}, setAccessLevel: async () => {} },
  },
  tabs: { query: async () => [tab] },
  scripting: { executeScript: async ({ args }) => { injected.push(args[0]); return [{ result: { user: true, password: true } }]; } },
};

const { state } = await import('../src/bg/store.js');
const { fill } = await import('../src/bg/items.js');
const { KeyRing } = await import('../src/core/account.js');
const { SymmetricKey, encrypt, randomBytes } = await import('../src/core/crypto.js');

const userKey = SymmetricKey.fromBytes(randomBytes(64));
state.ring = new KeyRing(userKey);
state.ciphers = new Map([['c1', { id: 'c1', type: 1, login: { username: await encrypt('alice', userKey), password: await encrypt('pw', userKey) } }]]);
state.index = [{ id: 'c1', uris: [{ uri: 'https://bank.com', match: null }] }];

test('a confirmation names the tab and origin it is about', async () => {
  const r = await fill({ id: 'c1' });
  assert.deepEqual(r, { confirm: 'mismatch', host: 'other.example', tabId: 1, origin: 'https://other.example' });
  assert.equal(injected.length, 0);
});

test('the tab moved to another site after the warning: nothing is filled, the user is asked again', async () => {
  const ok = { tabId: 1, origin: 'https://other.example' };
  tab = { id: 1, url: 'https://attacker.example/' };
  const r = await fill({ id: 'c1', confirmed: ok });
  assert.equal(r.confirm, 'mismatch');
  assert.equal(r.origin, 'https://attacker.example');
  assert.equal(injected.length, 0);
  tab = { id: 2, url: 'https://other.example/login' }; // same site, other tab
  assert.equal((await fill({ id: 'c1', confirmed: ok })).confirm, 'mismatch');
  assert.equal((await fill({ id: 'c1', confirmed: true })).confirm, 'mismatch', 'a bare true (older popup) is not a confirmation');
  assert.equal(injected.length, 0);
});

test('confirmed for this tab and origin: fills there, with that origin re-checked in the page', async () => {
  tab = { id: 1, url: 'https://other.example/login' };
  const r = await fill({ id: 'c1', confirmed: { tabId: 1, origin: 'https://other.example' } });
  assert.equal(r.ok, true);
  assert.deepEqual(injected, ['https://other.example']);
});
