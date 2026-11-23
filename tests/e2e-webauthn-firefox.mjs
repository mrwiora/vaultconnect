// End-to-end test: security-key (WebAuthn) two-factor login in headless Firefox with Firefox's virtual
// authenticator (added over Marionette, see lib/firefox.mjs). Registers a temporary security key on the test
// account, logs in (the server's webauthn-connector.html framed in VaultConnect's login window), and removes the key
// again. Refuses to run if the account already has security keys (it would not touch them).
// Credentials from env: VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL,
// VAULTCONNECT_PASSWORD. Usage: node tests/e2e-webauthn-firefox.mjs [path-to-firefox]
import { retryLogin, retryUiLogin } from './lib/ratelimit.mjs';
import { credentials, reporter, sleep, extensionCopy, secondClient } from './lib/common.mjs';
import { launchFirefox } from './lib/firefox.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();
const base = server.replace(/\/+$/, '');

// ---- direct API session (like the web vault) to manage the account's security keys ----
const { api, serverHash } = await secondClient({ server, email, password }, 'vaultconnect-e2e-webauthn-ff')();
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

// ---- Firefox with a test copy of the extension and one virtual key for the whole browser ----
const { work, ext, manifest, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-waf-' });
const browser = await launchFirefox({ ext, work, geckoId: manifest.browser_specific_settings.gecko.id, virtualKey: true });
const { bidi, evalIn, waitFor, contexts, newTab } = browser;
const findContext = async (part, ms = 10000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const c = (await contexts()).find((x) => x.url.includes(part));
    if (c) return c;
  }
  return null;
};
const gone = async (context, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (!(await contexts()).some((x) => x.context === context)) return true;
  return false;
};

/** Real mouse click (trusted input) on the first element matching the selector. */
const click = async (context, selector) => {
  const r = await evalIn(context, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'center' });
    const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  await bidi('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', actions: [
    { type: 'pointerMove', x: r.x, y: r.y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
};

let registered = false;
try {
  check('Firefox: virtual security key added', !!browser.authenticatorId);
  const { opts } = await browser.install();
  check('Firefox: extension installed', !!opts);

  // 1. Register a key on the server's origin (as the web vault would).
  const vault = await newTab(`${base}/webauthn-connector.html`);
  await bidi('browsingContext.activate', { context: vault }); // WebAuthn needs the focused page
  const { userVerificationToken } = await call('POST', '/two-factor/get-webauthn', { masterPasswordHash: serverHash });
  const ch = await call('POST', '/two-factor/get-webauthn-challenge', { masterPasswordHash: serverHash, userVerificationToken });
  const creation = ch.options?.publicKey ?? ch.options ?? ch;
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
  await call('PUT', '/two-factor/webauthn', { id: 1, name: 'vaultconnect-e2e-ff', masterPasswordHash: serverHash, userVerificationToken, deviceResponse });
  registered = true;
  check('temporary security key registered on the account', await keyEnabled());
  await bidi('browsingContext.close', { context: vault });

  // 2. Log in: server + email in the settings page, master password and security key in VaultConnect's windows.
  await evalIn(opts, `chrome.runtime.sendMessage({ type: 'setSettings', settings: { debugLog: true } })`);
  await evalIn(opts, `(() => {
    const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input')); };
    set('server', ${JSON.stringify(server)}); set('email', ${JSON.stringify(email)});
    return true;
  })()`);
  // A real click: "Log in" asks for access to the server's site, which Firefox allows only in a user input handler.
  await click(opts, '#login-btn');
  const loginWin = await findContext('/src/popup/popup.html');
  check('Log in opens VaultConnect for the master password', !!loginWin, loginWin?.url.replace(/^moz-extension:\/\/[^/]+/, ''));
  const winType = await evalIn(opts, `chrome.windows.getAll({ populate: true }).then((ws) => ws.find((w) => w.tabs.some((t) => (t.url ?? '').includes('login=1')))?.type ?? null)`);
  check('login window is a normal browser window (Firefox shows its PIN prompt as usual)', winType === 'normal', String(winType));
  const win = loginWin.context;
  await waitFor(win, `!document.getElementById('v-login').hidden`);
  const who = await evalIn(win, `document.getElementById('lg-who').textContent`);
  check('login shows email and server', who && who.includes(email) && who.includes(new URL(server).host), who);
  // Reproduce the user's setup (window manager / firejail): the login window loses focus to another window.
  const thief = (await bidi('browsingContext.create', { type: 'window' })).context;
  await bidi('browsingContext.activate', { context: thief }).catch(() => {});
  await sleep(500);
  check('login window has no focus now', !(await evalIn(win, 'document.hasFocus()')));
  const submitPw = () => evalIn(win, `(document.getElementById('remember').checked = true, document.getElementById('lg-password').value = ${JSON.stringify(password)}, document.getElementById('v-login').requestSubmit(), true)`);
  await submitPw();
  await retryUiLogin({
    readError: () => evalIn(win, `document.getElementById('lg-err')?.textContent ?? ''`),
    isDone: () => evalIn(win, `!document.getElementById('tfa').hidden`).catch(() => true),
    resubmit: submitPw,
  });

  let keyWin = win;
  if (!loginWin.url.includes('login=1')) {
    // Opened as the popup page: the key step continues in its own window (no second password prompt).
    check('key step offers "Use security key" (window)', await waitFor(win, `!document.getElementById('tfa-window').hidden`));
    await evalIn(win, `(document.getElementById('tfa-window-btn').click(), true)`).catch(() => {});
    keyWin = (await findContext('popup.html?window=1&tfa=1'))?.context ?? null;
    check('security-key window opens', !!keyWin);
  }
  // Without focus the window waits (Firefox refuses the key otherwise): first check that, then bring it up.
  const waiting = await waitFor(keyWin, `!!document.querySelector('#webauthn-slot button') || !!document.getElementById('webauthn-frame')`, 5000);
  const waitedForFocus = await evalIn(keyWin, `!!document.querySelector('#webauthn-slot button')`).catch(() => false);
  console.log(`  (key window ${waitedForFocus ? 'had no focus: waiting with a button' : 'had focus: server page framed at once'})`);
  check('key step shown (server page, or a button while the window has no focus)', !!waiting);
  check('without focus: VaultConnect waits with a button instead of letting Firefox refuse the key', waitedForFocus);
  // Focus comes back (the other window closes): the key step continues by itself.
  await bidi('browsingContext.close', { context: thief });
  if (waitedForFocus) {
    const framedAfterFocus = await waitFor(keyWin, `!!document.getElementById('webauthn-frame')`, 5000).catch(() => true);
    check('brought to the front: the server page is framed', !!framedAfterFocus);
  }
  const src = await evalIn(keyWin, `document.getElementById('webauthn-frame')?.src ?? ''`).catch(() => '');
  const loggedIn = await retryUiLogin({
    label: 'security-key step',
    readError: () => evalIn(keyWin, `document.getElementById('lg-err').textContent || document.getElementById('tfa-key-err').textContent`),
    isDone: () => evalIn(opts, `chrome.runtime.sendMessage({ type: 'status' }).then((r) => r.data.configured && r.data.unlocked)`),
    resubmit: () => evalIn(keyWin, `(document.getElementById('lg-err').textContent = '', document.getElementById('v-login').requestSubmit(), true)`),
    timeoutMs: 30000,
  });
  const keyErr = loggedIn ? '' : await evalIn(keyWin, `document.getElementById('tfa-key-err').textContent`).catch(() => '');
  check('logged in with the security key', loggedIn, keyErr);
  check('window closes after logging in', await gone(keyWin));
  const items = await evalIn(opts, `chrome.runtime.sendMessage({ type: 'list', query: '' }).then((r) => r.data?.items?.length ?? -1)`);
  check('vault synced', items > 0, `${items} items`);

  // "Remember this device": stored encrypted, kept across logout, the next login needs only the password.
  const rem = await evalIn(opts, `chrome.storage.local.get('rememberToken').then((l) => l.rememberToken ?? null)`);
  check('remember-device token stored encrypted', rem && /^2\./.test(rem.enc) && rem.email === email.toLowerCase());
  await evalIn(opts, `chrome.runtime.sendMessage({ type: 'logout' })`);
  await sleep(1500);
  const again = await retryLogin(() => evalIn(opts, `chrome.runtime.sendMessage(${JSON.stringify({ type: 'login', server, email, password })})`), 'second login');
  check('next login on this device needs no second factor', again.ok && again.data.ok && !again.data.twoFactor, JSON.stringify(again.data ?? again.error).slice(0, 120));

  // 3. Debug log: the steps, but no challenge, signature or token.
  const log = JSON.stringify(await evalIn(opts, `chrome.runtime.sendMessage({ type: 'debugLog' }).then((r) => r.data)`));
  check('window asked the key via the server\'s own page', log.includes('server page framed') && (!src || src.startsWith(`${base}/webauthn-connector.html?`)), src.split('?')[0]);
  check('debug log records the security-key steps', log.includes('server page: ready') && log.includes('answer received') && log.includes('sending second factor'));
  const challenge = src ? JSON.parse(atob(decodeURIComponent(src.split('data=')[1].split('&')[0]))).challenge : 'no-challenge-captured';
  check('debug log has no challenge or token', !log.includes(challenge) && !/eyJ[\w-]{20,}/.test(log) && !log.includes('clientDataJson'));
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
    if (!off) console.error('!!! Remove the security key "vaultconnect-e2e-ff" from the test account in the web vault (Two-step login).');
  }
  await browser.close();
  await cleanup();
}
finish();
