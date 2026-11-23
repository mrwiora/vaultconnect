import { test } from 'node:test';
import assert from 'node:assert/strict';

// Minimal chrome.* stub so store.js can be imported in Node.
const mem = {};
globalThis.chrome = {
  storage: {
    local: {
      get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).map((x) => [x, mem[x]])),
      set: async (o) => Object.assign(mem, o),
      remove: async (k) => { for (const x of [k].flat()) delete mem[x]; },
    },
    // an active user: the auto-lock deadline (store.js lockDue) is not due
    session: { get: async () => ({ lastActivity: Date.now() }), set: async () => {}, remove: async () => {}, setAccessLevel: async () => {} },
  },
};
mem.account = { server: 'https://vault.test', device: { type: 2, identifier: 'x', name: 'x' } };
const { doSync, state, saveTokens } = await import('../src/bg/store.js');
const { KeyRing } = await import('../src/core/account.js');
const { SymmetricKey } = await import('../src/core/crypto.js');
state.ring = new KeyRing(SymmetricKey.fromBytes(crypto.getRandomValues(new Uint8Array(64)))); // unlocked
await saveTokens({ accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 1e6 }); // encrypted, as stored

test('a sync requested while one is running triggers a fresh follow-up request', async () => {
  let calls = 0;
  const release = [];
  globalThis.fetch = async () => {
    const n = ++calls;
    await new Promise((r) => release.push(r));
    return new Response(JSON.stringify({ ciphers: [{ n }], folders: [], collections: [], profile: { id: 'u' } }), { status: 200 });
  };
  const until = async (cond) => { for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5)); };
  state.api = null;
  const first = doSync();
  await until(() => release.length === 1); // first request is out
  const second = doSync(); // e.g. a save right after a live notification
  const third = doSync(); // shares the queued follow-up
  release.shift()();
  assert.equal((await first).ciphers[0].n, 1);
  await until(() => release.length === 1); // the queued follow-up request is out
  release.shift()();
  assert.equal((await second).ciphers[0].n, 2, 'second caller must see data fetched after its request');
  assert.equal(await third, await second);
  assert.equal(calls, 2);
});

