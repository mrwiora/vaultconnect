import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = { settings: { debugLog: true } };
globalThis.chrome = { storage: {
  local: { get: async (k) => ({ [k]: mem[k] }) },
  session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
} };
console.debug = () => {};
const { dlog, getDebugLog, initDebug } = await import('../src/bg/debug.js');

test('debug log redacts sensitive fields and query strings', async () => {
  await initDebug();
  dlog('api', 'GET /notifications/hub?access_token=eyJsecret', { status: 200, password: 'pw', accessToken: 'eyJ', username: 'max', name: 'GitHub', nested: { totp: '123456', id: 'abc' } });
  const { entries } = await getDebugLog();
  const e = entries.at(-1);
  assert.equal(e.msg, 'GET /notifications/hub?…');
  assert.equal(e.d.status, 200);
  for (const k of ['password', 'accessToken', 'username', 'name']) assert.equal(e.d[k], '[redacted]', k);
  assert.equal(e.d.nested.totp, '[redacted]');
  assert.equal(e.d.nested.id, 'abc');
  assert.doesNotMatch(JSON.stringify(entries), /eyJ|"pw"|max|GitHub|123456/);
});

test('debug log is capped', async () => {
  for (let i = 0; i < 700; i++) dlog('sync', `e${i}`);
  const { entries } = await getDebugLog();
  assert.equal(entries.length, 500);
  assert.equal(entries.at(-1).msg, 'e699');
});
