// SPDX-License-Identifier: AGPL-3.0-or-later
// Unlock with a security key: the key's WebAuthn PRF output (hmac-secret, only released after the FIDO2 PIN)
// becomes, via HKDF, the key that wraps the vault's user key. Stored: credential id, salt, wrapped key.

import { SymmetricKey, encrypt, decrypt, b64decode, utf8 } from './crypto.js';

const INFO = 'vaultconnect key unlock v1';

/** 64-byte wrapping key (AES-256 + HMAC-SHA256) from a 32-byte PRF output, bound to the credential id. */
export async function wrapKeyFromPrf(prf, credentialId) {
  if (!(prf instanceof Uint8Array) || prf.length !== 32) throw new Error('Unexpected PRF output');
  const base = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: utf8(INFO), info: credentialId }, base, 512);
  return SymmetricKey.fromBytes(new Uint8Array(bits));
}

/** @returns {Promise<string>} EncString of the raw user key */
export async function wrapUserKey(userKey, wrapKey) {
  return encrypt(b64decode(userKey.toB64()), wrapKey);
}

/** Throws (MAC mismatch) if the PRF output or the stored data does not match. */
export async function unwrapUserKey(wrapped, wrapKey) {
  return SymmetricKey.fromBytes(await decrypt(wrapped, wrapKey));
}
