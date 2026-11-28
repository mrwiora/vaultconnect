// Registering the on-page and passkey scripts: overlapping syncs (settings change, permissions.onAdded, start-up)
// must not register the same id twice. The fake chrome.scripting rejects duplicate ids, as the browser does, and
// answers asynchronously, so unserialised calls interleave between "check" and "register".
import { test } from 'node:test';
import assert from 'node:assert/strict';

const local = {}, sess = {};
const store = (mem) => ({
  get: async (k) => Object.fromEntries([k].flat().map((x) => [x, mem[x]])),
  set: async (o) => { Object.assign(mem, o); },
  remove: async (k) => { for (const x of [k].flat()) delete mem[x]; },
});
const tick = () => new Promise((r) => setTimeout(r, 1));
const registered = new Map();
let granted = true;
globalThis.chrome = {
  storage: { local: store(local), session: { ...store(sess), setAccessLevel: async () => {} } },
  permissions: { contains: async () => { await tick(); return granted; } },
  scripting: {
    getRegisteredContentScripts: async ({ ids }) => { await tick(); return ids.filter((id) => registered.has(id)).map((id) => registered.get(id)); },
    registerContentScripts: async (scripts) => {
      await tick();
      for (const s of scripts) if (registered.has(s.id)) throw new Error(`Duplicate script ID '${s.id}'`);
      for (const s of scripts) registered.set(s.id, s);
    },
    unregisterContentScripts: async ({ ids }) => {
      await tick();
      for (const id of ids) if (!registered.has(id)) throw new Error(`Nonexistent script ID '${id}'`);
      for (const id of ids) registered.delete(id);
    },
  },
};

const { syncContentScript } = await import('../src/bg/onpage.js');
const ALL = ['vaultconnect-page', 'vaultconnect-pk-page', 'vaultconnect-pk-bridge'];

test('overlapping syncs register each script once', async () => {
  local.settings = { keyInFields: true, passkeys: true };
  const results = await Promise.all(Array.from({ length: 5 }, () => syncContentScript()));
  for (const r of results) assert.deepEqual(r, { active: true, granted: true, passkeys: true });
  assert.deepEqual([...registered.keys()].sort(), [...ALL].sort());
});

test('overlapping syncs after switching off remove the scripts without errors', async () => {
  local.settings = { keyInFields: false, savePrompt: false, passkeys: false };
  await Promise.all(Array.from({ length: 5 }, () => syncContentScript()));
  assert.equal(registered.size, 0);
});

test('a later sync sees the settings saved after an earlier one started', async () => {
  local.settings = {};
  const first = syncContentScript(); // e.g. permissions.onAdded, before the setting is saved
  local.settings = { savePrompt: true };
  const second = syncContentScript(); // the settings change itself
  await first;
  assert.equal((await second).active, true);
  assert.ok(registered.has('vaultconnect-page'));
});

test('a failed sync does not block the following ones', async () => {
  const orig = chrome.permissions.contains;
  chrome.permissions.contains = async () => { throw new Error('boom'); };
  await assert.rejects(syncContentScript(), /boom/);
  chrome.permissions.contains = orig;
  granted = false;
  assert.equal((await syncContentScript()).active, false);
  assert.equal(registered.size, 0);
});
