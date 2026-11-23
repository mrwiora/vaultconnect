// Background → pages announcements: sent only when a VaultConnect page is open (Firefox reports an undeliverable
// message during installation as an uncaught exception).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const sent = [];
let contexts = [];
const storage = { get: async () => ({}), set: async () => {}, remove: async () => {}, setAccessLevel: async () => {} };
globalThis.chrome = {
  storage: { local: storage, session: storage },
  runtime: {
    getURL: (p) => `chrome-extension://test/${p}`,
    getContexts: async ({ contextTypes }) => contexts.filter((c) => contextTypes.includes(c.contextType)),
    sendMessage: async (m) => { sent.push(m); },
  },
};
const { broadcast } = await import('../src/bg/status.js');

test('no VaultConnect page open: nothing is sent', async () => {
  contexts = [{ contextType: 'BACKGROUND' }];
  await broadcast({ type: 'vaultChanged' });
  assert.deepEqual(sent, []);
});

test('a settings tab or the popup is open: the announcement is sent', async () => {
  contexts = [{ contextType: 'BACKGROUND' }, { contextType: 'TAB' }];
  await broadcast({ type: 'vaultChanged' });
  contexts = [{ contextType: 'POPUP' }];
  await broadcast({ type: 'connectionChanged', status: 'connected' });
  assert.deepEqual(sent.map((m) => m.type), ['vaultChanged', 'connectionChanged']);
});

test('browser without runtime.getContexts: sent as before', async () => {
  const keep = chrome.runtime.getContexts;
  delete chrome.runtime.getContexts;
  sent.length = 0;
  await broadcast({ type: 'vaultChanged' });
  chrome.runtime.getContexts = keep;
  assert.equal(sent.length, 1);
});
