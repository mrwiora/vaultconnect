// SPDX-License-Identifier: AGPL-3.0-or-later
// Logging in (master password + two-factor) happens here in the popup UI, like unlocking. Server URL and
// email come from the settings page ("pendingLogin" in the background); the settings page never sees the
// master password. The security-key step of a login runs in a small window: the server's own security-key page
// (framed below) gets no answer from the key inside the toolbar popup. The background keeps the half-finished
// login in memory, so the window only asks for the key.
import { openWindow, closeSelf } from '../ui/windows.js';
import { t } from '../ui/i18n.js';
import { send } from '../ui/msg.js';
import { bindForm, takePassword } from '../ui/form.js';

const $ = (id) => document.getElementById(id);

// Provider ids as used by the server: 0 = authenticator app (TOTP), 7 = security key (WebAuthn).
const TFA_TOTP = 0, TFA_KEY = 7;
let pending = null; // { server, email }
let tfaState = null; // { providers, webauthn, active, frame, origin, ready, readyTimer }
let acceptKdfChange = false;
let onDone = () => {};
let opts = { inWindow: false };
const where = () => (opts.inWindow ? 'window' : 'popup');
/** Record a security-key step in the debug log (event names and error texts only, never the key's answer). */
const note = (message) => send('pageLog', { area: 'login', message: `security key (${where()}): ${message}` }).catch(() => {});

/** Base64 of UTF-8 text (what the connector page expects in `data`). */
function b64utf8(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * Security key: WebAuthn is bound to the server's domain, which an extension page cannot sign for.
 * Vaultwarden's web vault serves webauthn-connector.html for exactly this (Bitwarden's extension uses it
 * too): framed here, it asks the key and posts the signed answer back to this page.
 */
function showSecurityKey() {
  const { webauthn } = tfaState;
  // The server's page asks the key as soon as it loads, and Firefox refuses that unless this window has
  // focus ("CredentialsContainer request is not allowed"). Window managers and sandboxes (firejail) may
  // leave a new window unfocused: then wait for the user to bring it to the front.
  if (!document.hasFocus()) {
    note('window has no focus: waiting before asking the key');
    const go = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: t('securityKeyUse') });
    go.onclick = () => { if (tfaState?.active === TFA_KEY) showSecurityKey(); };
    $('tfa-key-err').textContent = '';
    $('webauthn-slot').replaceChildren(go);
    Object.assign(tfaState, { frame: null, waitingForFocus: true });
    return;
  }
  tfaState.waitingForFocus = false;
  const origin = new URL(pending.server).origin;
  const params = new URLSearchParams({
    data: b64utf8(JSON.stringify(webauthn)),
    parent: encodeURIComponent(location.href),
    btnText: encodeURIComponent(t('securityKeyUse')),
    btnAwaitingInteractionText: encodeURIComponent(t('securityKeyWaiting')),
    v: '1',
  });
  const frame = document.createElement('iframe');
  frame.id = 'webauthn-frame';
  frame.title = t('securityKey');
  frame.allow = `publickey-credentials-get ${origin}`;
  frame.referrerPolicy = 'no-referrer';
  frame.src = `${pending.server}/webauthn-connector.html?${params}`;
  $('tfa-key-err').textContent = '';
  $('webauthn-slot').replaceChildren(frame);
  Object.assign(tfaState, { frame, origin, ready: false });
  note(`server page framed, focused=${document.hasFocus()}`);
  clearTimeout(tfaState.readyTimer);
  tfaState.readyTimer = setTimeout(() => {
    if (tfaState?.frame === frame && !tfaState.ready) { note('no answer from the server page within 10 s'); $('tfa-key-err').textContent = t('securityKeyNoConnector'); $('lg-btn').hidden = false; }
  }, 10_000);
}

function closeSecurityKey() {
  if (!tfaState) return;
  clearTimeout(tfaState.readyTimer);
  tfaState.frame = null;
  tfaState.waitingForFocus = false;
  $('webauthn-slot').replaceChildren();
}

// Brought to the front: continue the key step that waited for focus.
window.addEventListener('focus', () => {
  if (tfaState?.waitingForFocus && tfaState.active === TFA_KEY) showSecurityKey();
});

window.addEventListener('message', (ev) => {
  const st = tfaState;
  // Only the connector frame we created, served by the configured server, may answer.
  if (!st?.frame || ev.source !== st.frame.contentWindow || ev.origin !== st.origin || typeof ev.data !== 'string') return;
  const bar = ev.data.indexOf('|');
  const kind = ev.data.slice(0, bar), payload = ev.data.slice(bar + 1);
  if (kind === 'info') { if (payload === 'ready') st.ready = true; note(`server page: ${payload.slice(0, 60)}`); return; }
  if (kind === 'error') {
    st.ready = true;
    note(`error from the server page: ${payload.slice(0, 160)}`);
    // NotAllowedError: refused by the browser (window not in front, timed out, cancelled). The server's
    // page shows its button again; a click there asks the key with the user's gesture and focus.
    $('tfa-key-err').textContent = payload.includes('NotAllowedError') ? t('securityKeyRetry') : t('securityKeyFailed', payload.slice(0, 200));
    $('lg-btn').hidden = false;
    return;
  }
  if (kind === 'success') {
    note('answer received, sending it to the server');
    closeSecurityKey();
    doSecondFactor({ provider: TFA_KEY, token: payload });
  }
});

function showTfa({ providers, webauthn }, prefer) {
  const canKey = providers.includes(TFA_KEY) && webauthn && 'credentials' in navigator;
  const avail = [canKey && TFA_KEY, providers.includes(TFA_TOTP) && TFA_TOTP].filter((p) => p !== false);
  closeSecurityKey();
  tfaState = { providers: avail, webauthn, active: avail.includes(prefer) ? prefer : avail[0] };
  $('tfa').hidden = false;
  $('tfa-switch').hidden = avail.length < 2;
  renderTfa();
}

function renderTfa() {
  const key = tfaState.active === TFA_KEY;
  $('tfa-key').hidden = !key;
  $('tfa-totp').hidden = key;
  $('totp').required = !key;
  $('tfa-other').textContent = t(key ? 'useAuthenticatorInstead' : 'useSecurityKeyInstead');
  $('lg-btn').hidden = key; // the connector frame has its own button
  $('tfa-window').hidden = true;
  if (key && !opts.inWindow) {
    // The key cannot be asked in the toolbar popup for a login: continue in the small window.
    closeSecurityKey();
    $('tfa-window').hidden = false;
    $('tfa-window-btn').focus();
    return;
  }
  if (key) showSecurityKey();
  else { closeSecurityKey(); $('totp').focus(); }
}

function resetTfa() {
  closeSecurityKey();
  tfaState = null;
  $('tfa').hidden = true;
  $('totp').value = '';
  $('totp').required = false;
  $('lg-btn').hidden = false;
}

async function busy(fn) {
  const btn = $('lg-btn');
  btn.disabled = true;
  btn.textContent = t('loggingIn');
  $('lg-err').textContent = '';
  let label = 'logIn';
  try {
    label = (await fn()) ?? 'logIn';
  } catch (e) {
    $('lg-err').textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = t(label);
  }
}

// Kept only for "Log in anyway" after a KDF warning (the field is emptied right away, see takePassword).
let typedPassword = '';

/** First step: master password. */
function doLogin() {
  const password = takePassword($('lg-password')) || typedPassword;
  typedPassword = '';
  return busy(async () => {
    if (!password) { $('lg-password').focus(); throw new Error(t('enterMasterPassword')); }
    const r = await send('login', {
      server: pending.server, email: pending.email, password,
      remember: $('remember').checked, acceptKdfChange,
    });
    if (r.kdfWeaker) {
      $('lg-err').textContent = t('kdfWeaker', r.kdfWeaker.from, r.kdfWeaker.to);
      acceptKdfChange = true;
      typedPassword = password;
      return 'logInAnyway';
    }
    return handle(r);
  });
}

/** Second step: authenticator code or the security key's answer (the background holds the first step). */
function doSecondFactor(tfa) {
  return busy(async () => {
    try {
      return await handle(await send('loginSecondFactor', { tfa, remember: $('remember').checked }));
    } catch (e) {
      // A rejected security-key answer needs a fresh challenge: offer the key again.
      if (tfa?.provider === TFA_KEY) $('lg-btn').hidden = false;
      throw e;
    }
  });
}

async function handle(r) {
  if (r.twoFactor) {
    if (!r.twoFactor.providers.length) { $('lg-err').textContent = t('twoFactorUnsupported'); return undefined; }
    $('lg-password-wrap').hidden = true; // the first step is done
    showTfa(r.twoFactor, tfaState?.active);
    return 'continue';
  }
  acceptKdfChange = false;
  resetTfa();
  await onDone(r);
  return undefined;
}

function submit() {
  if (tfaState?.active === TFA_TOTP) return doSecondFactor({ provider: TFA_TOTP, token: $('totp').value });
  if (tfaState?.active === TFA_KEY && opts.inWindow) { showSecurityKey(); return undefined; } // try the key again
  return doLogin();
}

/** Show the login view for the server and email chosen in the settings page. */
export function showLogin(p, done, options = {}) {
  pending = p;
  onDone = done;
  opts = { ...opts, ...options };
  $('lg-password-wrap').hidden = false;
  acceptKdfChange = false;
  resetTfa();
  $('lg-who').replaceChildren(document.createTextNode(p.email), document.createElement('br'), document.createTextNode(new URL(p.server).host));
  $('lg-err').textContent = '';
  $('lg-password').focus();
}

export function initLogin() {
  bindForm($('v-login'), submit);
  $('tfa-window-btn').onclick = async () => {
    await openWindow('loginKey');
    closeSelf();
  };
  $('tfa-other').onclick = () => {
    tfaState.active = tfaState.active === TFA_KEY ? TFA_TOTP : TFA_KEY;
    renderTfa();
  };
}

/** Security-key window: continue a login whose master password was entered in the popup. */
export function showSecondFactor(info, done) {
  pending = { server: info.server, email: info.email };
  onDone = done;
  opts = { ...opts, inWindow: true };
  $('lg-who').replaceChildren(document.createTextNode(info.email), document.createElement('br'), document.createTextNode(new URL(info.server).host));
  $('lg-password-wrap').hidden = true;
  $('lg-err').textContent = '';
  showTfa(info, TFA_KEY);
  // Keep the background awake while the user finds the key (it holds the first step of the login in memory).
  setInterval(() => send('pendingSecondFactor').catch(() => {}), 15_000);
}
