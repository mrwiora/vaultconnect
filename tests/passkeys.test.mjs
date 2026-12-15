// User verification for passkeys: when a fresh master-password / security-key check is needed, and what the
// page is told by isUserVerifyingPlatformAuthenticatorAvailable() (pk:uvpaa).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const local = {};
const store = (mem) => ({
  get: async (k) => Object.fromEntries([k].flat().map((x) => [x, mem[x]])),
  set: async (o) => { Object.assign(mem, o); },
  remove: async (k) => { for (const x of [k].flat()) delete mem[x]; },
});
const ev = { addListener() {} };
globalThis.chrome = {
  storage: { local: store(local), session: { ...store({}), setAccessLevel: async () => {} } },
  windows: { onRemoved: ev }, tabs: { onRemoved: ev, onUpdated: ev }, runtime: { id: 'test', onMessage: ev },
};

const { needsUv, handlePasskeyMessage } = await import('../src/bg/passkeys.js');

test('needsUv: required always, preferred and missing follow the setting, discouraged never', () => {
  const on = { passkeyVerifyPreferred: true }, off = { passkeyVerifyPreferred: false };
  assert.equal(needsUv('required', on), true);
  assert.equal(needsUv('required', off), true);
  assert.equal(needsUv('preferred', on), true);
  assert.equal(needsUv('preferred', off), false);
  assert.equal(needsUv(undefined, on), true, 'a missing value means "preferred" in WebAuthn');
  assert.equal(needsUv(undefined, off), false);
  assert.equal(needsUv('discouraged', on), false);
  assert.equal(needsUv('discouraged', off), false);
  assert.equal(needsUv('preferred', {}), true, 'the setting is on by default');
});

const sender = { tab: { id: 1 }, frameId: 0, url: 'https://site.example/login', origin: 'https://site.example' };
const uvpaa = () => handlePasskeyMessage({ type: 'pk:uvpaa' }, sender);

test('pk:uvpaa claims a verifying authenticator only while preferred requests are verified', async () => {
  local.settings = { passkeys: true };
  assert.deepEqual(await uvpaa(), { result: 'uvpaa', available: true }, 'default: on');
  local.settings = { passkeys: true, passkeyVerifyPreferred: false };
  assert.deepEqual(await uvpaa(), { result: 'fallback' }, 'off: the browser answers');
});

test('pk:uvpaa leaves the answer to the browser where VaultConnect does not handle passkeys', async () => {
  local.settings = { passkeys: false };
  assert.deepEqual(await uvpaa(), { result: 'fallback' });
  local.settings = { passkeys: true, blockedHosts: ['site.example'] };
  assert.deepEqual(await uvpaa(), { result: 'fallback' });
  local.settings = { passkeys: true };
  assert.deepEqual(await handlePasskeyMessage({ type: 'pk:uvpaa' }, { ...sender, frameId: 3 }), { result: 'fallback' }, 'frames: browser');
});
