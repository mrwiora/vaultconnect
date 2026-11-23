// Items that ask for the master password again: every action needs its own confirmation (one-time grant).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const storage = { get: async () => ({}), set: async () => {}, remove: async () => {}, setAccessLevel: async () => {} };
globalThis.chrome = { storage: { local: storage, session: storage }, runtime: { getURL: (p) => p } };
const { state } = await import('../src/bg/store.js');
const { issueGrant, useGrant, clearGrants, needsReprompt } = await import('../src/bg/reprompt.js');
const { REPROMPT_REQUIRED } = await import('../src/core/vault.js');

state.index = [{ id: 'bank', reprompt: 1 }, { id: 'news', reprompt: 0 }];
const refused = (fn) => assert.throws(fn, (e) => e.message === REPROMPT_REQUIRED);

test('normal items need no confirmation', () => {
  assert.equal(needsReprompt('news'), false);
  useGrant('news', 'copy', undefined);
});

test('a re-prompt item is refused without a grant', () => {
  assert.equal(needsReprompt('bank'), true);
  refused(() => useGrant('bank', 'copy', undefined));
  refused(() => useGrant('bank', 'copy', 'made-up'));
});

test('a grant works once, for its item and action only', () => {
  const g = issueGrant('bank', 'copy');
  useGrant('bank', 'copy', g);
  refused(() => useGrant('bank', 'copy', g)); // used up
  const v = issueGrant('bank', 'view');
  refused(() => useGrant('bank', 'fill', v)); // other action (and used up by the attempt)
  refused(() => useGrant('bank', 'view', v));
  const other = issueGrant('news', 'copy');
  refused(() => useGrant('bank', 'copy', other)); // other item
});

test('a grant ends after one minute', () => {
  const g = issueGrant('bank', 'fill');
  const now = Date.now;
  Date.now = () => now() + 61_000;
  try { refused(() => useGrant('bank', 'fill', g)); } finally { Date.now = now; }
});

test('a lock clears all grants', () => {
  const g = issueGrant('bank', 'passkey');
  clearGrants();
  refused(() => useGrant('bank', 'passkey', g));
});

test('unknown actions get no grant', () => {
  assert.throws(() => issueGrant('bank', 'export'), /Unknown action/);
});
