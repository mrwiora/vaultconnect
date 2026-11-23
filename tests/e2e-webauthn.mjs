// End-to-end test: security-key (WebAuthn) two-factor login in headless Chromium with a virtual authenticator.
// Registers a temporary security key on the test account, logs in through the settings page (the server's
// webauthn-connector.html framed there), and removes the key again. Refuses to run if the account already
// has security keys (it would not touch them).
// Credentials from env: VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL, VAULTCONNECT_PASSWORD.
// Usage: node tests/e2e-webauthn.mjs [path-to-chromium]
import { retryLogin, retryUiLogin } from './lib/ratelimit.mjs';
import { credentials, reporter, sleep, extensionCopy, secondClient } from './lib/common.mjs';
import { launchChromium, profileIn } from './lib/chromium.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();
const base = server.replace(/\/+$/, '');

// ---- direct API session (like the web vault) to manage the account's security keys ----
const { api, serverHash } = await secondClient({ server, email, password }, 'vaultconnect-e2e-webauthn')();
const call = async (method, path, body) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${await api.accessToken()}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
};
const providers = async () => (await call('GET', '/two-factor')).data ?? (await call('GET', '/two-factor')).Data;
const keyEnabled = async () => (await providers()).some((p) => (p.type ?? p.Type) === 7 && (p.enabled ?? p.Enabled));

if (await keyEnabled()) {
  console.error('The test account already has security keys; this test only runs on an account without them.');
  process.exit(2);
}

// Pre-check: never register a key the test could not remove again (route must exist: 401 without login).
const del = await fetch(`${base}/api/two-factor/webauthn`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{}' });
if (del.status !== 401) { console.error(`Key removal route not available (HTTP ${del.status}); not touching the account.`); process.exit(2); }

// ---- Chromium with a test copy of the extension ----
const { work, ext, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-wa-' });
const browser = await launchChromium({ ext, profile: profileIn(work) });
const { cdp, open, evalIn, waitFor, extId } = browser;
const virtualKey = async (s) => {
  // Headless pages have no focus, which WebAuthn requires.
  await cdp('Target.activateTarget', { targetId: s.targetId });
  await cdp('Page.bringToFront', {}, s.sessionId);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }, s.sessionId);
  await cdp('WebAuthn.enable', { enableUI: false }, s.sessionId);
  const { authenticatorId } = await cdp('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'usb', hasResidentKey: true, hasUserVerification: true, isUserVerified: true,
    automaticPresenceSimulation: true,
  } }, s.sessionId);
  return authenticatorId;
};

let registered = false;
try {
  check('extension loaded', !!extId, extId);

  // 1. Register a key on the server's origin (as the web vault would), with a virtual authenticator.
  const vault = await open(`${base}/webauthn-connector.html`);
  const regAuth = await virtualKey(vault);
  // Vaultwarden ≥ 1.37: verify the password once, then use the returned userVerificationToken.
  const { userVerificationToken } = await call('POST', '/two-factor/get-webauthn', { masterPasswordHash: serverHash });
  const ch = await call('POST', '/two-factor/get-webauthn-challenge', { masterPasswordHash: serverHash, userVerificationToken });
  const creation = ch.options?.publicKey ?? ch.options ?? ch;
  console.log('creation options:', Object.keys(creation).join(','));
  const deviceResponse = await evalIn(vault, `(async () => {
    const o = ${JSON.stringify(creation)};
    const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    const pk = { ...o, challenge: bytes(o.challenge), user: { ...o.user, id: bytes(o.user.id) },
      excludeCredentials: (o.excludeCredentials ?? []).map((c) => ({ ...c, id: bytes(c.id) })) };
    delete pk.status; delete pk.errorMessage;
    const c = await navigator.credentials.create({ publicKey: pk });
    return { id: c.id, rawId: b64u(c.rawId), type: c.type,
      response: { attestationObject: b64u(c.response.attestationObject), clientDataJson: b64u(c.response.clientDataJSON) } };
  })()`);
  await call('PUT', '/two-factor/webauthn', { id: 1, name: 'vaultconnect-e2e', masterPasswordHash: serverHash, userVerificationToken, deviceResponse });
  registered = true;
  check('temporary security key registered on the account', await keyEnabled());
  const { credentials } = await cdp('WebAuthn.getCredentials', { authenticatorId: regAuth }, vault.sessionId);
  await cdp('Target.closeTarget', { targetId: vault.targetId });

  // 2. Log in: server + email in the settings page, master password and security key in the login window.
  const opts = await open(`chrome-extension://${extId}/src/options/options.html`);
  await evalIn(opts, `chrome.runtime.sendMessage({ type: 'setSettings', settings: { debugLog: true } })`);
  check('settings page has no master-password field', await evalIn(opts, `!document.getElementById('password') && !document.querySelector('#account-section input[type=password]')`));
  await evalIn(opts, `(() => {
    const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input')); };
    set('server', ${JSON.stringify(server)}); set('email', ${JSON.stringify(email)});
    document.getElementById('login').requestSubmit();
  })()`);
  let winT = null;
  for (let i = 0; i < 40 && !winT; i++) {
    winT = (await cdp('Target.getTargets')).targetInfos.find((x) => x.url.includes('/src/popup/popup.html')); // popup (or fallback window)
    if (!winT) await sleep(250);
  }
  check('Log in opens the popup for the master password', !!winT, winT?.url.replace(/^chrome-extension:\/\/[^/]+/, ''));
  if (winT?.url.includes('login=1')) { const type = await evalIn(opts, `chrome.windows.getAll({ populate: true }).then((ws) => ws.find((w) => w.tabs.some((t) => (t.url ?? '').includes('login=1')))?.type ?? null)`); check('login window is a normal browser window (the browser shows its PIN prompt as usual)', type === 'normal', String(type)); }
  const win = { targetId: winT.targetId, sessionId: (await cdp('Target.attachToTarget', { targetId: winT.targetId, flatten: true })).sessionId };
  await sleep(800);
  // The same key (credential) sits in a virtual authenticator in the login window.
  const loginAuth = await virtualKey(win);
  for (const c of credentials) await cdp('WebAuthn.addCredential', { authenticatorId: loginAuth, credential: c }, win.sessionId);
  const who = await evalIn(win, `!document.getElementById('v-login').hidden && document.getElementById('lg-who').textContent`);
  check('popup shows email and server', who && who.includes(email) && who.includes(new URL(server).host), who);
  const submitPw = () => evalIn(win, `(document.getElementById('remember').checked = true, document.getElementById('lg-password').value = ${JSON.stringify(password)}, document.getElementById('v-login').requestSubmit(), true)`);
  await submitPw();
  // Done when the second step shows (or the login already finished); retried on the server's rate limit.
  await retryUiLogin({
    readError: () => evalIn(win, `document.getElementById('lg-err')?.textContent ?? ''`),
    isDone: () => evalIn(win, `!document.getElementById('tfa').hidden`).catch(() => true),
    resubmit: submitPw,
  });
  let keyWin = win, keyWinT = winT;
  if (!winT.url.includes('login=1')) {
    // Popup: the key step continues in a small window (no second password prompt).
    const offered = await waitFor(win, `!document.getElementById('tfa-window').hidden`);
    check('popup: key step offers "Use security key" (window)', offered, offered ? '' : await evalIn(win, `document.getElementById('lg-err').textContent`).catch((e) => e.message));
    await evalIn(win, `(document.getElementById('tfa-window-btn').click(), true)`).catch(() => {});
    keyWinT = null;
    for (let i = 0; i < 40 && !keyWinT; i++) {
      keyWinT = (await cdp('Target.getTargets')).targetInfos.find((x) => x.url.includes('popup.html?window=1&tfa=1'));
      if (!keyWinT) await sleep(250);
    }
    check('security-key window opens', !!keyWinT);
    keyWin = { targetId: keyWinT.targetId, sessionId: (await cdp('Target.attachToTarget', { targetId: keyWinT.targetId, flatten: true })).sessionId };
    const auth2 = await virtualKey(keyWin);
    for (const c of credentials) await cdp('WebAuthn.addCredential', { authenticatorId: auth2, credential: c }, keyWin.sessionId);
    await sleep(300);
    // The window asked before the fake key existed: start the key request again (the window's retry path).
    await evalIn(keyWin, `(document.getElementById('remember').checked = true, document.getElementById('v-login').requestSubmit(), true)`).catch(() => {});
    await sleep(600);
    check('security-key window does not ask for the password again', await evalIn(keyWin, `document.getElementById('lg-password-wrap').hidden`).catch(() => true)); // may already have logged in and closed
  }
  // The fake key answers at once: the window may already have logged in and closed when we look.
  const framed = await waitFor(keyWin, `!document.getElementById('tfa-key').hidden && !!document.getElementById('webauthn-frame')`, 5000);
  const src = framed ? await evalIn(keyWin, `document.getElementById('webauthn-frame')?.src ?? ''`).catch(() => '') : '';
  // The key step also asks the server's login endpoint: on its rate limit, confirm the key again after waiting.
  const loggedIn = await retryUiLogin({
    label: 'security-key step',
    readError: () => evalIn(keyWin, `document.getElementById('lg-err').textContent || document.getElementById('tfa-key-err').textContent`),
    isDone: () => evalIn(opts, `chrome.runtime.sendMessage({ type: 'status' }).then((r) => r.data.configured && r.data.unlocked)`),
    resubmit: () => evalIn(keyWin, `(document.getElementById('lg-err').textContent = '', document.getElementById('v-login').requestSubmit(), true)`),
    timeoutMs: 30000,
  });
  const keyErr = loggedIn ? '' : await evalIn(keyWin, `document.getElementById('tfa-key-err').textContent || document.getElementById('lg-err').textContent`).catch((e) => e.message);
  check('logged in with the security key', loggedIn, keyErr);
  let closed = false;
  for (let i = 0; i < 20 && !closed; i++) {
    closed = !(await cdp('Target.getTargets')).targetInfos.some((x) => x.targetId === keyWinT.targetId);
    if (!closed) await sleep(250);
  }
  check('window closes after logging in', closed);
  const items = await evalIn(opts, `chrome.runtime.sendMessage({ type: 'list', query: '' }).then((r) => r.data?.items?.length ?? r.data?.length ?? -1)`);
  check('vault synced', items > 0, `${items} items`);

  // "Remember this device": stored encrypted, kept across logout, and the next login needs only the password.
  const rem = await evalIn(opts, `chrome.storage.local.get(null).then((l) => ({ r: l.rememberToken, acc: !!l.account?.rememberToken }))`);
  check('remember-device token stored encrypted (own entry)', rem.r && /^2\./.test(rem.r.enc) && rem.r.email === email.toLowerCase() && !rem.acc, JSON.stringify({ ...rem.r, enc: rem.r?.enc?.slice(0, 6) }));
  await evalIn(opts, `chrome.runtime.sendMessage({ type: 'logout' })`);
  check('remember-device token kept after logout', !!(await evalIn(opts, `chrome.storage.local.get('rememberToken').then((l) => l.rememberToken?.enc)`)));
  await sleep(1500);
  const again = await retryLogin(() => evalIn(opts, `chrome.runtime.sendMessage(${JSON.stringify({ type: 'login', server, email, password })})`), 'second login');
  check('next login on this device needs no second factor', again.ok && again.data.ok && !again.data.twoFactor, JSON.stringify(again.data ?? again.error).slice(0, 120));

  // 3. Debug log mentions the provider but carries no challenge, signature or token.
  const log = JSON.stringify(await evalIn(opts, `chrome.runtime.sendMessage({ type: 'debugLog' }).then((r) => r.data)`));
  check('window asked the key via the server\'s own page', log.includes('security key (window): server page framed') && (!src || src.startsWith(`${base}/webauthn-connector.html?`)), src.split('?')[0]);
  const sig = src ? JSON.parse(atob(decodeURIComponent(src.split('data=')[1].split('&')[0]))).challenge : 'no-challenge-captured';
  check('debug log records the second factor', log.includes('sending second factor'));
  check('debug log records the security-key steps of the login', log.includes('security key (window): server page: ready') && log.includes('answer received'));
  check('debug log has no challenge or token', !log.includes(sig) && !/eyJ[\w-]{20,}/.test(log) && !log.includes('clientDataJson'));
  await evalIn(opts, `chrome.runtime.sendMessage({ type: 'logout' })`);
} catch (e) {
  check('no exception', false, e.stack);
} finally {
  if (registered) {
    // Vaultwarden ≥ 1.37: DELETE with a fresh userVerificationToken; removing the last key turns the provider off.
    let off = false;
    for (let i = 0; i < 3 && !off; i++) {
      try {
        const { userVerificationToken: uvt } = await call('POST', '/two-factor/get-webauthn', { masterPasswordHash: serverHash });
        await call('DELETE', '/two-factor/webauthn', { id: 1, userVerificationToken: uvt });
        off = !(await keyEnabled());
      } catch (e) { console.error(e.message); await sleep(2000); }
    }
    check('temporary security key removed from the account', off);
    if (!off) console.error('!!! Remove the security key "vaultconnect-e2e" from the test account in the web vault (Two-step login).');
  }
  await browser.close();
  await cleanup();
}
finish();
