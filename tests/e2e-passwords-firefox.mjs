// End-to-end test in Firefox: Firefox's password manager must not open its "save password" prompt for the master
// password typed into VaultConnect (login window, unlock). VaultConnect's password forms are never submitted (ui/form.js);
// Firefox may still keep a key icon in the address bar for any password field, which is accepted (decided
// 2026-11-23) and only reported. The password is typed with real key events and confirmed with Enter, as a user
// would; then every Firefox window is checked in the browser's privileged context over Marionette.
// Usage: node tests/run-e2e.mjs passwords-firefox  (or with VAULTCONNECT_SERVER / VAULTCONNECT_EMAIL / VAULTCONNECT_PASSWORD)
import { credentials, reporter, sleep, extensionCopy } from './lib/common.mjs';
import { launchFirefox } from './lib/firefox.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();
const { work, ext, manifest, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-pwf-' });
// virtualKey: the session runs over Marionette, which can also read the browser's own state
const browser = await launchFirefox({ ext, work, geckoId: manifest.browser_specific_settings.gecko.id, virtualKey: true,
  // the password manager as in a normal profile (remote-controlled Firefox turns it off by default)
  prefs: { 'signon.rememberSignons': true, 'signon.autofillForms': true, 'signon.formlessCapture.enabled': true } });
const { bidi, evalIn, waitFor, contexts, marionette } = browser;

/** "Save password" prompts (PopupNotifications id 'password') in any Firefox window. */
async function savePrompts() {
  await marionette('Marionette:SetContext', { value: 'chrome' });
  try {
    const r = await marionette('WebDriver:ExecuteScript', { args: [], script: `
      const out = [];
      for (const w of Services.wm.getEnumerator('navigator:browser')) {
        for (const b of w.gBrowser?.browsers ?? []) {
          const n = w.PopupNotifications?.getNotification('password', b);
          if (n) out.push({ url: b.currentURI?.spec ?? '?', opened: !n.dismissed });
        }
      }
      return out;` });
    return r.value;
  } finally {
    await marionette('Marionette:SetContext', { value: 'content' });
  }
}
/** Type text with real key events into the focused field of a context, then press Enter. */
async function typeAndEnter(context, text) {
  const keys = [...text].flatMap((ch) => [{ type: 'keyDown', value: ch }, { type: 'keyUp', value: ch }]);
  await bidi('input.performActions', { context, actions: [{ type: 'key', id: 'kbd', actions: [...keys, { type: 'keyDown', value: '' }, { type: 'keyUp', value: '' }] }] });
}
const findContext = async (part, ms = 10000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const c = (await contexts()).find((x) => x.url.includes(part));
    if (c) return c.context;
  }
  return null;
};

try {
  const { opts } = await browser.install();
  const msg = (type, payload = {}) => evalIn(opts, `chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`);
  check('no save prompt before anything was typed', (await savePrompts()).length === 0);

  // 1. Login window: server and email in the settings, master password typed in the login window
  await evalIn(opts, `(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input')); };
    set('server', ${JSON.stringify(server)}); set('email', ${JSON.stringify(email)}); return true; })()`);
  const r = await evalIn(opts, `(() => { const b = document.getElementById('login-btn').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  await bidi('input.performActions', { context: opts, actions: [{ type: 'pointer', id: 'mouse', actions: [
    { type: 'pointerMove', x: r.x, y: r.y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
  const win = await findContext('login=1');
  check('login window opens', !!win);
  await waitFor(win, `!document.getElementById('v-login').hidden`);
  await evalIn(win, `(document.getElementById('lg-password').focus(), true)`);
  await typeAndEnter(win, password);
  check('logged in', !!(await waitFor(opts, `chrome.runtime.sendMessage({ type: 'status' }).then((s) => s.data.unlocked)`, 20000)));
  await sleep(1500);
  let prompts = await savePrompts();
  check('login: Firefox does not open its "save password" prompt', !prompts.some((p) => p.opened), JSON.stringify(prompts));

  // 2. Unlock: the locked popup (here as a small window) hands over to the unlock window
  await msg('lock');
  await evalIn(opts, `browser.windows.create({ url: browser.runtime.getURL('src/popup/popup.html?window=1'), type: 'popup', width: 416, height: 600 }).then(() => true)`);
  const pop = await findContext('startup=1');
  check('locked popup opens the unlock window', !!pop);
  await waitFor(pop, `!document.getElementById('v-locked').hidden`);
  await evalIn(pop, `(document.getElementById('unlock-pw').focus(), true)`);
  await typeAndEnter(pop, password);
  check('unlocked', !!(await waitFor(opts, `chrome.runtime.sendMessage({ type: 'status' }).then((s) => s.data.unlocked)`, 20000)));
  await sleep(1500);
  prompts = await savePrompts();
  check('unlock: Firefox does not open its "save password" prompt', !prompts.some((p) => p.opened), JSON.stringify(prompts));
  await msg('logout');
} catch (e) {
  check('no exception', false, e.stack);
} finally {
  await browser.close();
  await cleanup();
}
finish();
