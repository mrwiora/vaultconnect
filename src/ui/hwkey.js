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

/** One assertion with PRF; returns { credentialId, prf } (both base64url). */
async function prfAssertion(entries, status, what) {
  const rpId = entries[0]?.rpId ?? null; // keys of one browser share it (null: the extension itself)
  entries = entries.filter((e) => (e.rpId ?? null) === rpId);
  const a = await ceremony(what, status, () => navigator.credentials.get({ publicKey: {
    ...(rpId ? { rpId } : {}),
    challenge: random(32), timeout: 120_000, userVerification: 'required',
    allowCredentials: entries.map((e) => ({ type: 'public-key', id: fromB64u(e.id) })),
    extensions: { prf: { evalByCredential: Object.fromEntries(entries.map((e) => [e.id, { first: fromB64u(e.salt) }])) } },
  } }));
  const out = a.getClientExtensionResults().prf?.results?.first;
  if (!out) throw new KeyUnlockError('noPrf');
  if (!uvSet(a.response.authenticatorData)) throw new KeyUnlockError('noUv'); // the key did not check its PIN
  return { credentialId: b64u(a.rawId), prf: b64u(out) };
}

/**
 * Register a security key for unlocking (vault unlocked). Asks the key for its PRF secret already while
 * registering, so keys that support it need a single PIN entry: returns { done: true }. Otherwise returns
 * { done: false, pending } and activateKey(pending) reads the secret in a second, separate confirmation.
 */
export async function enrollKey(name, status) {
  const o = await send('keyEnrollBegin');
  const cred = await ceremony('register', status, () => navigator.credentials.create({ publicKey: {
    rp: { name: 'VaultConnect', ...(o.rpId ? { id: o.rpId } : {}) }, // Firefox: the server's host (see keyRpId)
    user: { id: fromB64u(o.userId), name: o.email, displayName: `VaultConnect unlock (${o.email})` },
    challenge: random(32), timeout: 120_000,
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { userVerification: 'required', residentKey: 'discouraged' },
    excludeCredentials: o.exclude.map((id) => ({ type: 'public-key', id: fromB64u(id) })),
    extensions: { prf: { eval: { first: fromB64u(o.salt) } } },
  } }));
  const prf = cred.getClientExtensionResults().prf;
  if (!prf?.enabled) throw new KeyUnlockError('noPrf');
  const id = b64u(cred.rawId);
  const first = prf.results?.first;
  if (first) {
    // Secret delivered with the registration (key checked its PIN: UV flag), same value unlocking will get.
    const authData = cred.response.getAuthenticatorData?.();
    if (!authData || !uvSet(authData)) throw new KeyUnlockError('noUv');
    await send('keyEnrollFinish', { credentialId: id, salt: o.salt, prf: b64u(first), name });
    return { done: true };
  }
  return { done: false, pending: { id, salt: o.salt, name, rpId: o.rpId } };
}

/** Second step for keys that give the secret only when signing in: one more PIN + touch. */
export async function activateKey({ id, salt, name, rpId }, status) {
  const r = await prfAssertion([{ id, salt, rpId }], status, 'activate');
  if (r.credentialId !== id) throw new KeyUnlockError('wrongKey');
  return send('keyEnrollFinish', { credentialId: id, salt, prf: r.prf, name });
}

/** A registered key's answer ({ credentialId, prf }, after its PIN): to unlock, or to confirm it is the user. */
export async function keyAnswer(status, what = 'unlock') {
  const entries = await send('keyUnlockOptions');
  if (!entries.length) throw new KeyUnlockError('none');
  return prfAssertion(entries, status, what);
}

/** Unlock the vault with one of the registered keys. */
export async function unlockWithKey(status) {
  return send('unlockWithKey', await keyAnswer(status, 'unlock'));
}

/** User-facing text for a failed ceremony (browser errors and VaultConnect's own checks). */
export function keyErrorText(e) {
  if (e instanceof KeyUnlockError) return t(`keyErr_${e.message}`);
  if (e?.name === 'NotAllowedError') return t('keyErr_cancelled');
  if (e?.name === 'SecurityError') return t('keyErr_refused');
  if (e?.name === 'InvalidStateError') return t('keyErr_known');
  return e?.message ?? String(e);
}
