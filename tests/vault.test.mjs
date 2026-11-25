import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SymmetricKey, encrypt, decrypt, decryptString, randomBytes } from '../src/core/crypto.js';
import { encryptForShare, encryptPasskey, encryptLoginUpdate, passkeyInfo } from '../src/core/vault.js';

const key = () => SymmetricKey.fromBytes(randomBytes(64));

test('moving to an organisation re-encrypts every field with a new item key wrapped by the org key', async () => {
  const userKey = key(), orgKey = key();
  const request = {
    type: 1, encryptedFor: 'u1', folderId: null, favorite: false, lastKnownRevisionDate: 'r',
    name: await encrypt('Bank', userKey), notes: null,
    login: {
      username: await encrypt('alice', userKey), password: await encrypt('pw', userKey), totp: null,
      uris: [{ uri: await encrypt('https://bank.com', userKey), match: null }],
      fido2Credentials: [await encryptPasskey({ credentialId: 'abc', rpId: 'bank.com', counter: 1 }, userKey)],
    },
    fields: [{ type: 0, name: await encrypt('pin', userKey), value: await encrypt('1234', userKey) }],
    passwordHistory: [{ password: await encrypt('old', userKey), lastUsedDate: 'd' }],
    futureField: { x: await encrypt('kept', userKey) }, // fields VaultConnect does not know are kept too
  };
  const out = await encryptForShare(request, userKey, orgKey, 'org1');
  assert.equal(out.organizationId, 'org1');
  const itemKey = SymmetricKey.fromBytes(await decrypt(out.key, orgKey));
  assert.equal(await decryptString(out.name, itemKey), 'Bank');
  assert.equal(await decryptString(out.login.password, itemKey), 'pw');
  assert.equal(await decryptString(out.login.uris[0].uri, itemKey), 'https://bank.com');
  assert.equal(await decryptString(out.login.fido2Credentials[0].rpId, itemKey), 'bank.com');
  assert.equal(await decryptString(out.fields[0].value, itemKey), '1234');
  assert.equal(await decryptString(out.passwordHistory[0].password, itemKey), 'old');
  assert.equal(await decryptString(out.futureField.x, itemKey), 'kept');
  await assert.rejects(decryptString(out.name, userKey), /MAC mismatch/, 'nothing left under the user key');
});

test('passkey details leave out the private key; removing one keeps the others and every other field', async () => {
  const k = key();
  const ring = { cipherKey: async () => k };
  const pk = (credentialId, userName, extra = {}) => encryptPasskey({ credentialId, rpId: 'bank.com', rpName: 'Bank', userName,
    keyType: 'public-key', keyAlgorithm: 'ECDSA', keyCurve: 'P-256', keyValue: 'PRIVATE', counter: 3, discoverable: 'true',
    creationDate: '2026-03-03T14:05:00.000Z', ...extra }, k);
  const cipher = {
    id: 'c1', type: 1, revisionDate: 'r1', edit: true, viewPassword: true, name: await encrypt('Bank', k), notes: null,
    login: { username: await encrypt('alice', k), password: await encrypt('pw', k), totp: null, uris: [],
      fido2Credentials: [await pk('id-1', 'alice'), await pk('id-2', 'alice.work')] },
    fields: [{ type: 0, name: await encrypt('pin', k), value: await encrypt('1234', k) }],
  };

  const info = await passkeyInfo(cipher, ring);
  assert.deepEqual(info.map((p) => [p.credentialId, p.userName, p.counter, p.discoverable, p.creationDate]),
    [['id-1', 'alice', 3, true, '2026-03-03T14:05:00.000Z'], ['id-2', 'alice.work', 3, true, '2026-03-03T14:05:00.000Z']]);
  assert.ok(info.every((p) => !('keyValue' in p)), 'no private key in the details');

  const item = { name: 'Bank', username: 'alice', password: 'pw', totp: null, notes: null, uris: [], favorite: false };
  const one = await encryptLoginUpdate(cipher, { ...item, removePasskeys: ['id-1'] }, ring, { userId: 'u1' });
  assert.equal(one.login.fido2Credentials.length, 1);
  assert.equal(one.login.fido2Credentials[0], cipher.login.fido2Credentials[1], 'the other passkey is passed through unchanged');
  assert.equal(one.fields, cipher.fields, 'custom fields unchanged');
  assert.equal(one.lastKnownRevisionDate, 'r1');

  const none = await encryptLoginUpdate(cipher, { ...item, removePasskeys: ['id-1', 'id-2'] }, ring, { userId: 'u1' });
  assert.equal(none.login.fido2Credentials, null, 'none left: null, as Bitwarden clients send');

  const kept = await encryptLoginUpdate(cipher, item, ring, { userId: 'u1' });
  assert.equal(kept.login.fido2Credentials, cipher.login.fido2Credentials, 'nothing marked: unchanged');

  await assert.rejects(encryptLoginUpdate(cipher, { ...item, removePasskeys: ['gone'] }, ring, { userId: 'u1' }), /no longer stored/);
});
