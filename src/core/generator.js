// SPDX-License-Identifier: AGPL-3.0-or-later
// Password generator using crypto.getRandomValues with rejection sampling (no modulo bias).

const SETS = {
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  lower: 'abcdefghijkmnopqrstuvwxyz',
  digits: '23456789',
  special: '!@#$%^&*-_=+?',
};
const AMBIGUOUS = { upper: 'IO', lower: 'l', digits: '01' };

function randomIndex(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % n;
}

export const DEFAULT_GENERATOR = { length: 20, upper: true, lower: true, digits: true, special: true, ambiguous: false };

export function generatePassword(opts = {}) {
  const o = { ...DEFAULT_GENERATOR, ...opts };
  const sets = Object.keys(SETS).filter((k) => o[k]).map((k) => SETS[k] + (o.ambiguous ? AMBIGUOUS[k] ?? '' : ''));
  if (!sets.length) throw new Error('Select at least one character set');
  const length = Math.max(o.length, sets.length, 4);
  // One character from each selected set, the rest from all, then shuffle (Fisher–Yates).
  const all = sets.join('');
  const chars = sets.map((s) => s[randomIndex(s.length)]);
  while (chars.length < length) chars.push(all[randomIndex(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export const LENGTH_MIN = 8, LENGTH_MAX = 128;

/** Settings → valid generator options (unknown or invalid values fall back to the defaults). */
export function normalizeGenerator(o = {}) {
  const out = { ...DEFAULT_GENERATOR };
  if (Number.isInteger(o.length)) out.length = Math.min(LENGTH_MAX, Math.max(LENGTH_MIN, o.length));
  for (const k of ['upper', 'lower', 'digits', 'special', 'ambiguous']) if (typeof o[k] === 'boolean') out[k] = o[k];
  if (!out.upper && !out.lower && !out.digits && !out.special) out.lower = true;
  return out;
}

/** Strength estimate in bits (length × log2 of the alphabet size). */
export function entropyBits(opts = {}) {
  const o = { ...DEFAULT_GENERATOR, ...opts };
  const size = Object.keys(SETS).filter((k) => o[k]).reduce((n, k) => n + SETS[k].length + (o.ambiguous ? (AMBIGUOUS[k] ?? '').length : 0), 0);
  return size ? Math.floor(o.length * Math.log2(size)) : 0;
}
