import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wrapKeyFromPrf, wrapUserKey, unwrapUserKey } from '../src/core/keyunlock.js';
import { SymmetricKey } from '../src/core/crypto.js';

const bytes = (n, v) => new Uint8Array(n).fill(v);

test('security-key unlock: wrap and unwrap the user key', async () => {
  const userKey = SymmetricKey.fromBytes(crypto.getRandomValues(new Uint8Array(64)));
  const prf = crypto.getRandomValues(new Uint8Array(32));
  const id = bytes(16, 3);
  const wrapped = await wrapUserKey(userKey, await wrapKeyFromPrf(prf, id));
  assert.match(wrapped, /^2\./);
  const back = await unwrapUserKey(wrapped, await wrapKeyFromPrf(prf, id));
  assert.equal(back.toB64(), userKey.toB64());
});

test('security-key unlock: wrong PRF output or other credential id fails', async () => {
  const userKey = SymmetricKey.fromBytes(crypto.getRandomValues(new Uint8Array(64)));
  const prf = bytes(32, 1);
  const wrapped = await wrapUserKey(userKey, await wrapKeyFromPrf(prf, bytes(16, 3)));
  await assert.rejects(unwrapUserKey(wrapped, await wrapKeyFromPrf(bytes(32, 2), bytes(16, 3))), /MAC/);
  await assert.rejects(unwrapUserKey(wrapped, await wrapKeyFromPrf(prf, bytes(16, 4))), /MAC/);
  await assert.rejects(wrapKeyFromPrf(bytes(16, 1), bytes(16, 3)), /PRF/);
});
