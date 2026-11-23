// End-to-end test: "Ask to unlock when the browser starts" in headless Chromium. Logs in, enables the option,
// restarts the browser with the same profile and checks that the unlock prompt appears (and closes after
// unlocking when it is a separate window). Credentials from env: VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL, VAULTCONNECT_PASSWORD.
// Usage: node tests/e2e-startup.mjs [path-to-chromium]
import { retryUiLogin } from './lib/ratelimit.mjs';
import { credentials, reporter, sleep, extensionCopy } from './lib/common.mjs';
import { launchChromium, profileIn } from './lib/chromium.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();
const { work, ext, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-st-' });
/** Start Chromium on the shared profile (twice: before and after the "restart"). */
const launch = () => launchChromium({ ext, profile: profileIn(work) });

try {
  // First run: log in and enable the option.
  let b = await launch();
  const { targetId } = await b.cdp('Target.createTarget', { url: `chrome-extension://${b.extId}/src/options/options.html` });
  let opts = await b.attach(targetId);
  await sleep(800);
  const msg = (type, payload = {}) => b.evalIn(opts, `chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`);
  // Log in through the UI: server + email in the settings, master password in the login window.
  await b.evalIn(opts, `(() => {
    const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input')); };
    set('server', ${JSON.stringify(server)}); set('email', ${JSON.stringify(email)});
    document.getElementById('login').requestSubmit(); return true;
  })()`);
  let lw = null;
  for (let i = 0; i < 40 && !lw; i++) {
    lw = (await b.cdp('Target.getTargets')).targetInfos.find((x) => x.url.includes('/src/popup/popup.html')); // popup (or fallback window)
    if (!lw) await sleep(250);
  }
  check('settings: Log in opens the popup for the master password', !!lw, lw?.url.replace(/^chrome-extension:\/\/[^/]+/, ''));
  const lws = await b.attach(lw.targetId);
  await sleep(800);
  const submitPw = () => b.evalIn(lws, `(document.getElementById('lg-password').value = ${JSON.stringify(password)}, document.getElementById('v-login').requestSubmit(), true)`);
  await submitPw();
  await retryUiLogin({
    readError: () => b.evalIn(lws, `document.getElementById('lg-err')?.textContent ?? ''`),
    isDone: async () => (await msg('status'))?.data?.unlocked,
    resubmit: submitPw,
  });
  const st0 = await msg('status');
  check('logged in with the master password in the popup', st0?.data?.configured && st0.data.unlocked);
  if (lw.url.includes('login=1')) {
    let lwClosed = false;
    for (let i = 0; i < 20 && !lwClosed; i++) {
      lwClosed = !(await b.cdp('Target.getTargets')).targetInfos.some((x) => x.targetId === lw.targetId);
      if (!lwClosed) await sleep(250);
    }
    check('fallback login window closed after logging in', lwClosed);
  } else {
    let listed = false;
    for (let i = 0; i < 20 && !listed; i++) { listed = await b.evalIn(lws, `!document.getElementById('v-list').hidden`).catch(() => false); if (!listed) await sleep(250); }
    check('popup shows the vault after logging in', listed);
    await b.cdp('Target.closeTarget', { targetId: lw.targetId }).catch(() => {});
  }
  const st = await msg('setSettings', { settings: { unlockOnStartup: true } });
  check('option enabled', st.ok && st.data.unlockOnStartup === true);
  check('settings page shows the option', await b.evalIn(opts, `(location.reload(), new Promise((r) => setTimeout(() => r(document.getElementById('unlock-startup').checked), 800)))`).catch(async () => {
    await sleep(800); opts = await b.attach(targetId); return b.evalIn(opts, `document.getElementById('unlock-startup').checked`);
  }));
  await b.close();

  // Second run: the browser starts locked and VaultConnect asks to unlock.
  b = await launch();
  let prompt = null;
  for (let i = 0; i < 40 && !prompt; i++) {
    prompt = (await b.cdp('Target.getTargets')).targetInfos.find((t) => t.url.includes('/src/popup/popup.html'));
    if (!prompt) await sleep(250);
  }
  check('after restart: unlock prompt opened', !!prompt, prompt?.url.replace(/^chrome-extension:\/\/[^/]+/, '') ?? 'none');
  if (prompt) {
    const p = await b.attach(prompt.targetId);
    await sleep(800);
    check('prompt shows the locked view', await b.evalIn(p, `!document.getElementById('v-locked').hidden`));
    const isWindow = prompt.url.includes('startup=1');
    await b.evalIn(p, `(document.getElementById('unlock-pw').value = ${JSON.stringify(password)}, document.getElementById('v-locked').requestSubmit(), true)`).catch(() => {});
    let gone = false;
    for (let i = 0; i < 40 && !gone; i++) {
      gone = !(await b.cdp('Target.getTargets')).targetInfos.some((t) => t.targetId === prompt.targetId);
      if (!gone) await sleep(250);
    }
    if (isWindow) check('startup window closes after unlocking', gone);
    const { targetId: t2 } = await b.cdp('Target.createTarget', { url: `chrome-extension://${b.extId}/src/options/options.html` });
    const o2 = await b.attach(t2);
    await sleep(800);
    const s2 = await b.evalIn(o2, `chrome.runtime.sendMessage({ type: 'status' })`);
    check('vault unlocked', s2.data.unlocked);
    // Fallback used when the browser does not let VaultConnect open its popup: a small window that closes after unlocking.
    await b.evalIn(o2, `chrome.runtime.sendMessage({ type: 'lock' })`);
    const { targetId: tw } = await b.cdp('Target.createTarget', { url: `chrome-extension://${b.extId}/src/popup/popup.html?window=1&startup=1` });
    const w = await b.attach(tw);
    await sleep(1000);
    check('fallback window shows the locked view', await b.evalIn(w, `!document.getElementById('v-locked').hidden`));
    await b.evalIn(w, `(document.getElementById('unlock-pw').value = ${JSON.stringify(password)}, document.getElementById('v-locked').requestSubmit(), true)`).catch(() => {});
    let closed = false;
    for (let i = 0; i < 40 && !closed; i++) {
      closed = !(await b.cdp('Target.getTargets')).targetInfos.some((t) => t.targetId === tw);
      if (!closed) await sleep(250);
    }
    check('fallback window closes after unlocking', closed);
    check('vault unlocked again', (await b.evalIn(o2, `chrome.runtime.sendMessage({ type: 'status' })`)).data.unlocked);

    // Locked and the password is not at hand: log out from the locked view (first click asks).
    await b.evalIn(o2, `chrome.runtime.sendMessage({ type: 'lock' })`);
    const { targetId: tl } = await b.cdp('Target.createTarget', { url: `chrome-extension://${b.extId}/src/popup/popup.html?window=1` });
    const lw = await b.attach(tl);
    await sleep(1000);
    check('locked view offers "Log out"', await b.evalIn(lw, `!document.getElementById('v-locked').hidden && !document.getElementById('locked-logout').hidden`));
    await b.evalIn(lw, `(document.getElementById('locked-logout').click(), true)`);
    await sleep(300);
    const asked = await b.evalIn(lw, `document.getElementById('locked-logout').textContent`);
    check('first click only asks', /Click again/.test(asked) && (await b.evalIn(o2, `chrome.runtime.sendMessage({ type: 'status' })`)).data.configured, asked);
    await b.evalIn(lw, `(document.getElementById('locked-logout').click(), true)`);
    check('second click logs out: the popup offers the settings to log in again', !!(await b.waitFor(lw, `!document.getElementById('v-setup').hidden`, 5000)));
    const left = await b.evalIn(o2, `chrome.storage.local.get(null).then((l) => Object.keys(l).sort().join())`);
    check('local copy removed (account, vault, tokens, keys)', !/account|vault|tokens|keyUnlock/.test(left), left);
    check('status: logged out', !(await b.evalIn(o2, `chrome.runtime.sendMessage({ type: 'status' })`)).data.configured);
  }
  await b.close();
} catch (e) {
  check('no exception', false, e.stack);
} finally {
  await cleanup();
}
finish();
