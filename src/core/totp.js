// SPDX-License-Identifier: AGPL-3.0-or-later
// RFC 6238 TOTP via WebCrypto. Accepts a base32 secret or an otpauth:// URI.

function base32Decode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  const out = [];
  let bits = 0, value = 0;
  for (const ch of clean) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error('Invalid TOTP secret');
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return new Uint8Array(out);
}

export function parseTotp(secret) {
  let key = secret.trim(), digits = 6, period = 30, hash = 'SHA-1';
  if (/^otpauth:\/\//i.test(key)) {
    const p = new URL(key).searchParams;
    key = p.get('secret') ?? '';
    digits = Number(p.get('digits')) || 6;
    period = Number(p.get('period')) || 30;
    const a = (p.get('algorithm') ?? 'SHA1').toUpperCase();
    hash = a === 'SHA256' ? 'SHA-256' : a === 'SHA512' ? 'SHA-512' : 'SHA-1';
  } else if (/^steam:\/\//i.test(key)) {
    throw new Error('Steam TOTP is not supported yet');
  }
  return { key: base32Decode(key), digits, period, hash };
}

export async function totpCode(secret, now = Date.now()) {
  const { key, digits, period, hash } = parseTotp(secret);
  const counter = Math.floor(now / 1000 / period);
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter));
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash }, false, ['sign']);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', k, msg));
  const o = h[h.length - 1] & 0x0f;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return {
    code: String(bin % 10 ** digits).padStart(digits, '0'),
    remaining: period - (Math.floor(now / 1000) % period),
  };
}
