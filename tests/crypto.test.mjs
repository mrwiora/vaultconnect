import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SymmetricKey, encrypt, decryptString, randomBytes, parseEncString, UnsupportedEncryptionError, makeMasterKey, stretchMasterKey, b64encode } from '../src/core/crypto.js';

test('encrypt/decrypt round trip', async () => {
  const k = SymmetricKey.fromBytes(randomBytes(64));
  const s = await encrypt('pässwörd ✓', k);
  assert.match(s, /^2\./);
  assert.equal(await decryptString(s, k), 'pässwörd ✓');
});

test('tampered ciphertext is rejected', async () => {
  const k = SymmetricKey.fromBytes(randomBytes(64));
  const [iv, ct, mac] = (await encrypt('secret', k)).slice(2).split('|');
  const bad = Buffer.from(ct, 'base64'); bad[0] ^= 1;
  await assert.rejects(decryptString(`2.${iv}|${bad.toString('base64')}|${mac}`, k), /MAC mismatch/);
});

test('wrong key is rejected', async () => {
  const s = await encrypt('secret', SymmetricKey.fromBytes(randomBytes(64)));
  await assert.rejects(decryptString(s, SymmetricKey.fromBytes(randomBytes(64))), /MAC mismatch/);
});

test('type 0 (no MAC) and type 7 (COSE) are refused', async () => {
  const k = SymmetricKey.fromBytes(randomBytes(64));
  await assert.rejects(decryptString(`0.${b64encode(randomBytes(16))}|${b64encode(randomBytes(16))}`, k), UnsupportedEncryptionError);
  assert.throws(() => parseEncString('7.AAAA'), UnsupportedEncryptionError);
});

test('PBKDF2 master key is deterministic and 32 bytes', async () => {
  const kdf = { kdfType: 0, iterations: 100000 };
  const a = await makeMasterKey('pw', 'user@example.com', kdf);
  const b = await makeMasterKey('pw', 'user@example.com', kdf);
  assert.equal(a.length, 32);
  assert.deepEqual(a, b);
  await stretchMasterKey(a); // does not throw
});

test('purpose keys: deterministic per master key and purpose, different otherwise', async () => {
  const { purposeKey, encrypt, decryptString } = await import('../src/core/crypto.js');
  const mk = new Uint8Array(32).fill(7);
  const a = await purposeKey(mk, 'vaultconnect remember-device token v1');
  const b = await purposeKey(mk, 'vaultconnect remember-device token v1');
  assert.equal(a.toB64(), b.toB64());
  assert.notEqual((await purposeKey(mk, 'other')).toB64(), a.toB64());
  assert.notEqual((await purposeKey(new Uint8Array(32).fill(8), 'vaultconnect remember-device token v1')).toB64(), a.toB64());
  assert.equal(await decryptString(await encrypt('token-123', a), b), 'token-123');
});
