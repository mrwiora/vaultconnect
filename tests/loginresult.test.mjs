// Did a submitted login work? Sequences of looks at the tab, as the background takes them after a submit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startLooking, nextLook } from '../src/bg/loginresult.js';

const run = (looks) => {
  let st = startLooking(), verdict = null, n = 0;
  for (const l of looks) { n++; ({ st, verdict } = nextLook(st, l)); if (verdict) break; }
  return { verdict, n };
};
// original: still the document the login was typed in
const look = (password, original = false, ready = true) => ({ ready, original, password });

test('navigation to a page without a login field confirms the login', () => {
  assert.deepEqual(run([look(true, true), null, look(false, false, false), look(false), look(false)]), { verdict: 'confirmed', n: 5 });
});

test('a single-page app removing its login form confirms the login', () => {
  assert.deepEqual(run([look(true, true), look(true, true), look(false, true), look(false, true)]), { verdict: 'confirmed', n: 4 });
});

test('the login form in a new document (shown again) is a failed login', () => {
  assert.deepEqual(run([look(true, true), null, look(true), look(true)]), { verdict: 'failed', n: 4 });
});

test('a navigation faster than the first look is still recognised', () => {
  assert.deepEqual(run([look(true), look(true)]), { verdict: 'failed', n: 2 });
});

test('a form that stays in the original document gives no answer (the request may still run)', () => {
  assert.equal(run(Array.from({ length: 20 }, () => look(true, true))).verdict, null);
});

test('one look without the field (a re-render) is not a result', () => {
  assert.equal(run([look(true, true), look(false, true), look(true, true), look(false, true), look(true, true)]).verdict, null);
  assert.equal(run([look(true), look(false), look(true), look(false)]).verdict, null);
});

test('looks that could not be taken and documents still loading count for nothing', () => {
  assert.equal(run([null, look(false, false, false), null, look(false, false, false), look(false)]).verdict, null);
  assert.equal(run([look(true), null, look(true, false, false), look(true, false, false)]).verdict, null);
});
