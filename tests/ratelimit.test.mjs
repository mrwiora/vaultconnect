import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryLogin } from './lib/ratelimit.mjs';

const quiet = [0, 0, 0];

test('retries a login that hits the rate limit, then returns the success', async () => {
  let n = 0;
  const r = await retryLogin(async () => { n++; if (n < 3) throw new Error('Too many login requests'); return 'token'; }, 'x', quiet);
  assert.equal(r, 'token');
  assert.equal(n, 3);
});

test('extension answers { ok: false, error } are retried too', async () => {
  let n = 0;
  const r = await retryLogin(async () => (++n === 1 ? { ok: false, error: 'Too many login requests' } : { ok: true }), 'x', quiet);
  assert.deepEqual(r, { ok: true });
});

test('other errors are not retried; the limit gives up after the last wait', async () => {
  let n = 0;
  await assert.rejects(retryLogin(async () => { n++; throw new Error('Wrong password'); }, 'x', quiet), /Wrong password/);
  assert.equal(n, 1);
  n = 0;
  await assert.rejects(retryLogin(async () => { n++; throw new Error('Too many login requests'); }, 'x', quiet), /Too many/);
  assert.equal(n, quiet.length + 1);
});
