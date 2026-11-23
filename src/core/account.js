// SPDX-License-Identifier: AGPL-3.0-or-later
// Key hierarchy: master key -> user key -> private key -> organisation keys -> per-cipher keys.

import {
  makeMasterKey, hashMasterPassword, stretchMasterKey, SymmetricKey,
  decrypt, decryptString, rsaDecrypt, importRsaPrivateKey, encStringType, EncType,
  UnsupportedEncryptionError,
} from './crypto.js';

/** Pick the unlock parameters (salt + KDF + wrapped user key) from a token or sync response. */
export function masterPasswordUnlockData(resp, email) {
  const mpu = resp?.userDecryptionOptions?.masterPasswordUnlock ?? resp?.userDecryption?.masterPasswordUnlock;
  if (mpu?.kdf && mpu?.masterKeyEncryptedUserKey) {
    return {
      salt: mpu.salt ?? email.trim().toLowerCase(),
      kdf: { kdfType: mpu.kdf.kdfType, iterations: mpu.kdf.iterations, memory: mpu.kdf.memory, parallelism: mpu.kdf.parallelism },
      wrappedUserKey: mpu.masterKeyEncryptedUserKey,
    };
  }
  return null;
}

/**
 * The login hash is sent to the server, so the server must not choose its salt: an empty or shared salt
 * would let it attack all its users' hashes at once. Bitwarden accounts are salted with the email address.
 */
export function loginSalt(email, prelogin) {
  const expected = email.trim().toLowerCase();
  if (prelogin.salt == null) return expected;
  if (typeof prelogin.salt !== 'string' || prelogin.salt.trim().toLowerCase() !== expected) {
    throw new Error('The server asked for an unexpected password salt. Login stopped to protect your master password.');
  }
  return expected;
}

export async function deriveLogin(email, password, prelogin) {
  const salt = loginSalt(email, prelogin);
  const masterKey = await makeMasterKey(password, salt, prelogin.kdf);
  return { masterKey, serverHash: await hashMasterPassword(masterKey, password) };
}

/** Unwrap the user key with the master key. */
export async function unwrapUserKey(masterKey, wrappedUserKey) {
  const t = encStringType(wrappedUserKey);
  if (t === EncType.CoseEncrypt0) throw new UnsupportedEncryptionError('This account uses V2 (COSE) encryption, not supported yet');
  if (t === EncType.AesCbc256_B64) {
    // Very old accounts: the user key is wrapped directly with the 32-byte master key (no HMAC). Refuse.
    throw new UnsupportedEncryptionError('Legacy account key format (type 0); run a key rotation in the web vault');
  }
  return SymmetricKey.fromBytes(await decrypt(wrappedUserKey, await stretchMasterKey(masterKey)));
}

/**
 * Unlocked key ring for one account. Holds only CryptoKeys and the user key; nothing here is persisted
 * except `userKey.toB64()` into storage.session by the caller.
 */
export class KeyRing {
  constructor(userKey) {
    this.userKey = userKey;
    this.privateKeys = null; // { sha1: Promise<CryptoKey>, sha256: Promise<CryptoKey> }
    this.orgKeys = new Map(); // orgId -> SymmetricKey
    this.v2 = false;
  }

  /** Load the RSA private key and organisation keys from a /api/sync response. */
  async loadFromSync(sync) {
    const profile = sync.profile;
    const ak = profile.accountKeys;
    this.v2 = !!(ak?.signatureKeyPair && ak?.securityState);
    const wrappedPrivate = ak?.publicKeyEncryptionKeyPair?.wrappedPrivateKey ?? profile.privateKey;
    if (wrappedPrivate) {
      const pkcs8 = await decrypt(wrappedPrivate, this.userKey);
      this.privateKeys = { sha1: importRsaPrivateKey(pkcs8, 'SHA-1'), sha256: importRsaPrivateKey(pkcs8, 'SHA-256') };
    }
    const failures = [];
    for (const org of profile.organizations ?? []) {
      if (!org.key) continue;
      try {
        this.orgKeys.set(org.id, SymmetricKey.fromBytes(await rsaDecrypt(org.key, this.privateKeys)));
      } catch (e) {
        failures.push({ orgId: org.id, name: org.name, error: e.message });
      }
    }
    return { failures };
  }

  /** Key used for a cipher's fields: per-cipher key if present, else org or user key. */
  async cipherKey(cipher) {
    const outer = cipher.organizationId ? this.orgKeys.get(cipher.organizationId) : this.userKey;
    if (!outer) throw new Error(`No key for organisation ${cipher.organizationId}`);
    return cipher.key ? SymmetricKey.fromBytes(await decrypt(cipher.key, outer)) : outer;
  }

  async folderName(folder) { return decryptString(folder.name, this.userKey); }
  async collectionName(c) { return decryptString(c.name, this.orgKeys.get(c.organizationId)); }
}
