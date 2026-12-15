// SPDX-License-Identifier: AGPL-3.0-or-later
// New logins and managed settings: an ordinary install is never locked out by a managed-storage read that gives
// no answer; an install that had a policy fails closed until the policy can be read again.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';

const mem = (m = {}) => ({
  data: m,
  get: async (k) => (k in m ? { [k]: m[k] } : {}),
  set: async (o) => { Object.assign(m, o); },
  remove: async (k) => { delete m[k]; },
});
const ev = { addListener() {} };
const local = mem();
let managedAnswer = new Error('managed storage read failed');
globalThis.chrome = {
  storage: {
    local, session: { ...mem(), setAccessLevel: async () => {} }, onChanged: ev,
    managed: { get: async () => { if (managedAnswer instanceof Error) throw managedAnswer; return managedAnswer; } },
  },
  tabs: { onRemoved: ev, onUpdated: ev }, windows: { onRemoved: ev }, runtime: { id: 'test', onMessage: ev }, alarms: { onAlarm: ev },
};
after(() => { delete globalThis.chrome; });

const { assertManagedServer } = await import('../src/bg/auth.js');
const { refreshManaged, managedLoaded } = await import('../src/bg/managed.js');

test('no policy ever seen: a failing read does not block a login', async () => {
  await refreshManaged();
  assert.equal(managedLoaded(), false);
  await assertManagedServer('https://vault.example.org');
});

test('a policy was seen before: a failing read blocks new logins (fail closed)', async () => {
  local.data.managedSeen = true;
  await assert.rejects(assertManagedServer('https://vault.example.org'), /Managed settings are unavailable/);
  delete local.data.managedSeen;
});

test('a readable policy pins new logins to its server', async () => {
  managedAnswer = { server: 'https://vault.example.org' };
  await refreshManaged();
  assert.equal(managedLoaded(), true);
  assert.equal(local.data.managedSeen, true);
  await assertManagedServer('https://vault.example.org');
  await assert.rejects(assertManagedServer('https://other.example.org'), /managed by your organization/);
});
