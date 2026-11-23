import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SymmetricKey, encrypt, decrypt, decryptString, randomBytes } from '../src/core/crypto.js';
import { encryptForShare, encryptPasskey } from '../src/core/vault.js';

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
