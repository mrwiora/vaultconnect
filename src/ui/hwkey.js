// SPDX-License-Identifier: AGPL-3.0-or-later
// WebAuthn ceremonies for "unlock with security key", run in extension pages (the background has no
// navigator.credentials). The credential belongs to VaultConnect itself (rpId = the extension's id).
import { b64u, fromB64u, Flags } from '../core/fido2.js';
import { send } from './msg.js';
import { t } from './i18n.js';

const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const uvSet = (authData) => !!(new Uint8Array(authData)[32] & Flags.UV);

export class KeyUnlockError extends Error {}

const log = (message) => send('pageLog', { area: 'unlock', message: `security key (${location.pathname.split('/').pop()}): ${message}` }).catch(() => {});
let running = false;

/**
 * One key request at a time, asked only while this window has focus, with the steps in the debug log.
 * Firefox refuses a request from a window without focus (NotAllowedError) and rejects a second request
 * while one is still waiting (SecurityError "The operation is insecure"); window managers and sandboxes
 * may leave a new window unfocused. `status(text)` shows the user what to do (empty text: done).
 */
async function ceremony(what, status, run) {
  if (running) throw new KeyUnlockError('busy');
  running = true;
  try {
    if (!document.hasFocus()) {
      log(`${what}: waiting for the window to get focus`);
      status?.(t('keyNeedFocus'));
      await new Promise((res) => addEventListener('focus', res, { once: true }));
    }
    status?.(t('keyTouchNow'));
    log(`${what}: asking the key`);
    const r = await run();
    log(`${what}: answered`);
    return r;
  } catch (e) {
    log(`${what}: ${e?.name ?? 'Error'}: ${String(e?.message ?? e).slice(0, 120)}`);
    throw e;
  } finally {
    running = false;
    status?.('');
  }
}

/**
 * One assertion with PRF; returns { credentialId, prf } (both base64url). Keys registered without PIN (`noPin`) are
 * asked with userVerification "discouraged" (a tap); the others with "required" (PIN). The key gives a different
 * secret in each mode, so one request covers keys of one mode only.
 */
async function prfAssertion(entries, status, what) {
  const rpId = entries[0]?.rpId ?? null; // keys of one browser share it (null: the extension itself)
  entries = entries.filter((e) => (e.rpId ?? null) === rpId);
  const noPin = !!entries[0]?.noPin;
  entries = entries.filter((e) => !!e.noPin === noPin);
  const a = await ceremony(what, status, () => navigator.credentials.get({ publicKey: {
    ...(rpId ? { rpId } : {}),
    challenge: random(32), timeout: 120_000, userVerification: noPin ? 'discouraged' : 'required',
    allowCredentials: entries.map((e) => ({ type: 'public-key', id: fromB64u(e.id) })),
    extensions: { prf: { evalByCredential: Object.fromEntries(entries.map((e) => [e.id, { first: fromB64u(e.salt) }])) } },
  } }));
  const out = a.getClientExtensionResults().prf?.results?.first;
  if (!out) throw new KeyUnlockError('noPrf');
  const uv = uvSet(a.response.authenticatorData);
  if (!noPin && !uv) throw new KeyUnlockError('noUv'); // the key did not check its PIN
  return { credentialId: b64u(a.rawId), prf: b64u(out), uv };
}

/**
 * Register a security key for unlocking (vault unlocked). Asks the key for its PRF secret already while
 * registering, so keys that support it need a single PIN entry: returns { done: true }. Otherwise returns
 * { done: false, pending } and activateKey(pending) reads the secret in a second, separate confirmation.
 */
export async function enrollKey(name, status, { noPin = false } = {}) {
  const o = await send('keyEnrollBegin');
  const cred = await ceremony('register', status, () => navigator.credentials.create({ publicKey: {
    rp: { name: 'VaultConnect', ...(o.rpId ? { id: o.rpId } : {}) }, // Firefox: the server's host (see keyRpId)
    user: { id: fromB64u(o.userId), name: o.email, displayName: `VaultConnect unlock (${o.email})` },
    challenge: random(32), timeout: 120_000,
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { userVerification: noPin ? 'discouraged' : 'required', residentKey: 'discouraged' },
    excludeCredentials: o.exclude.map((id) => ({ type: 'public-key', id: fromB64u(id) })),
    extensions: { prf: { eval: { first: fromB64u(o.salt) } } },
  } }));
  const prf = cred.getClientExtensionResults().prf;
  if (!prf?.enabled) throw new KeyUnlockError('noPrf');
  const id = b64u(cred.rawId);
  const first = prf.results?.first;
  // Without PIN the secret is always read in the second step: a key may check its PIN while registering anyway,
  // and the secret it gives then is the PIN one, not the one a tap gives later.
  if (first && !noPin) {
    // Secret delivered with the registration (key checked its PIN: UV flag), same value unlocking will get.
    const authData = cred.response.getAuthenticatorData?.();
    if (!authData || !uvSet(authData)) throw new KeyUnlockError('noUv');
    await send('keyEnrollFinish', { credentialId: id, salt: o.salt, prf: b64u(first), name });
    return { done: true };
  }
  return { done: false, pending: { id, salt: o.salt, name, rpId: o.rpId, noPin } };
}

/** Second step: keys that give the secret only when signing in, and every key registered without PIN. */
export async function activateKey({ id, salt, name, rpId, noPin = false }, status) {
  let r;
  try {
    r = await prfAssertion([{ id, salt, rpId, noPin }], status, 'activate');
  } catch (e) {
    // Browsers may refuse the PRF secret without user verification (Chromium's virtual authenticator does).
    if (noPin && e?.name === 'NotAllowedError') throw new KeyUnlockError('noPinRefused');
    throw e;
  }
  // Tap-only keys must give the tap secret: if the key or browser checked the PIN anyway, the secret is the PIN one,
  // which a later unlock with a tap could never reproduce. Then this key cannot be used without PIN here.
  if (noPin && r.uv) throw new KeyUnlockError('noPinRefused');
  if (r.credentialId !== id) throw new KeyUnlockError('wrongKey');
  return send('keyEnrollFinish', { credentialId: id, salt, prf: r.prf, name, noPin });
}

/** A registered key's answer ({ credentialId, prf }, after its PIN): to unlock, or to confirm it is the user. */
export async function keyAnswer(status, what = 'unlock') {
  const entries = await send('keyUnlockOptions');
  if (!entries.length) throw new KeyUnlockError('none');
  // Keys without PIN first (a tap); if that is not the key at hand, the ones with PIN.
  const tap = entries.filter((e) => e.noPin), pin = entries.filter((e) => !e.noPin);
  if (tap.length && pin.length) {
    try { return await prfAssertion(tap, status, what); } catch { return prfAssertion(pin, status, what); }
  }
  return prfAssertion(tap.length ? tap : pin, status, what);
}

/** Unlock the vault with one of the registered keys. */
export async function unlockWithKey(status) {
  const { credentialId, prf } = await keyAnswer(status, 'unlock');
  return send('unlockWithKey', { credentialId, prf });
}

/** User-facing text for a failed ceremony (browser errors and VaultConnect's own checks). */
export function keyErrorText(e) {
  if (e instanceof KeyUnlockError) return t(`keyErr_${e.message}`);
  if (e?.name === 'NotAllowedError') return t('keyErr_cancelled');
  if (e?.name === 'SecurityError') return t('keyErr_refused');
  if (e?.name === 'InvalidStateError') return t('keyErr_known');
  return e?.message ?? String(e);
}
