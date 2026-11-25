// End-to-end test: unlock with a security key (WebAuthn PRF) in headless Chromium with a virtual
// authenticator that supports PRF and user verification (stands in for a YubiKey with FIDO2 PIN).
// Credentials from env: VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL, VAULTCONNECT_PASSWORD.
// Usage: node tests/e2e-keyunlock.mjs [path-to-chromium]
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { retryLogin } from './lib/ratelimit.mjs';
import { credentials, reporter, sleep, extensionCopy } from './lib/common.mjs';
import { launchChromium, profileIn } from './lib/chromium.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();
const shot = async (s, name) => {
  if (!process.env.VAULTCONNECT_SHOTS) return;
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' }, s.sessionId);
  await writeFile(join(process.env.VAULTCONNECT_SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};

const { work, ext, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-ku-' });
const browser = await launchChromium({ ext, profile: profileIn(work) });
const { cdp, open, evalIn, waitFor, extId } = browser;

try {
  const page = await open(`chrome-extension://${extId}/src/options/options.html`);
  const msg = (type, payload = {}) => evalIn(page, `chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`);
  await msg('setSettings', { settings: { debugLog: true } });
  const login = await retryLogin(() => msg('login', { server, email, password }));
  check('logged in', login.ok && login.data.ok, login.error ?? '');

  // Virtual FIDO2 key with PRF (hmac-secret) and a PIN that is "entered" automatically.
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }, page.sessionId);
  await cdp('WebAuthn.enable', { enableUI: false }, page.sessionId);
  const { authenticatorId } = await cdp('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'usb', hasResidentKey: true, hasUserVerification: true,
    isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } }, page.sessionId);
  await evalIn(page, 'location.reload()').catch(() => {});
  await sleep(1000);
  check('settings: security-key section shown', await waitFor(page, `!document.getElementById('keys-section').hidden && !document.getElementById('keys-add').inert`));

  // "Add security key" opens its own window
  const nTargets = (await cdp('Target.getTargets')).targetInfos.filter((x) => x.url.includes('/src/keyadd/keyadd.html')).length;
  await evalIn(page, `(document.getElementById('key-add-btn').click(), true)`);
  let addWin = null;
  for (let i = 0; i < 20 && !addWin; i++) {
    const all = (await cdp('Target.getTargets')).targetInfos.filter((x) => x.url.includes('/src/keyadd/keyadd.html'));
    if (all.length > nTargets) addWin = all[all.length - 1];
    else await sleep(250);
  }
  check('settings: "Add security key" opens its window', !!addWin);
  if (addWin) await cdp('Target.closeTarget', { targetId: addWin.targetId });

  // Register (the add-key page in this tab, which holds the virtual key): one PIN entry if the key hands out
  // its secret while registering, otherwise the Activate step.
  const register = async (name) => {
    await evalIn(page, `(document.getElementById('key-name').value = ${JSON.stringify(name)}, document.getElementById('p-register').requestSubmit(), true)`);
    return waitFor(page, `(!document.getElementById('p-done').hidden && 'done') || (!document.getElementById('p-activate').hidden && 'activate') || (document.getElementById('err').textContent && 'error: ' + document.getElementById('err').textContent)`, 20000);
  };
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/keyadd/keyadd.html` }, page.sessionId);
  await waitFor(page, `!document.getElementById('p-register').hidden`);
  let outcome = await register('Test key');
  let steps = 1;
  if (outcome === 'activate') {
    steps = 2;
    await evalIn(page, `(document.getElementById('activate-btn').click(), true)`);
    outcome = await waitFor(page, `!document.getElementById('p-done').hidden && 'done'`, 20000);
  }
  const doneText = await evalIn(page, `document.getElementById('done-text').textContent`);
  check('register: done', outcome === 'done' && /Test key/.test(doneText), `${doneText} (${steps === 1 ? 'one PIN entry, activate step skipped' : 'two steps'})`);
  if (steps === 1) check('register: activate step shown as not needed', await evalIn(page, `document.getElementById('st-activate').classList.contains('skipped')`));
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/options/options.html` }, page.sessionId);
  await waitFor(page, `document.querySelectorAll('#keys li').length === 1`);
  await evalIn(page, `document.getElementById('keys-section').scrollIntoView()`);
  await shot(page, 'keys-settings');
  check('register: listed in settings', (await evalIn(page, `document.querySelectorAll('#keys li').length`)) === 1);
  const stored = await evalIn(page, `chrome.storage.local.get('keyUnlock').then((r) => r.keyUnlock)`);
  check('stored: id, salt, wrapped vault key only', stored.length === 1 && Object.keys(stored[0]).sort().join() === 'created,id,name,salt,wrapped' && /^2\./.test(stored[0].wrapped));
  const sessionKey = await evalIn(page, `chrome.storage.session.get('userKey').then((r) => r.userKey)`);
  const disk = await evalIn(page, `chrome.storage.local.get(null).then(JSON.stringify)`);
  check('vault key not on disk in plain form', sessionKey && !disk.includes(sessionKey));

  // Same key again → refused
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/keyadd/keyadd.html` }, page.sessionId);
  await waitFor(page, `!document.getElementById('p-register').hidden`);
  const dup = await register('Test key');
  check('register same key twice: refused', /already registered/.test(dup ?? ''), dup);
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/options/options.html` }, page.sessionId);
  await sleep(800);

  // Explicit button flows first (the preferred-key auto start is checked separately below).
  await msg('setSettings', { settings: { preferKeyUnlock: false } });
  // Lock, then unlock in the VaultConnect window (popup page in window mode)
  await msg('lock');
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/popup/popup.html?window=1` }, page.sessionId);
  await waitFor(page, `!document.getElementById('unlock-key').hidden`);
  await evalIn(page, `(document.getElementById('unlock-key').click(), true)`);
  const listed = await waitFor(page, `!document.getElementById('v-list').hidden`, 20000);
  const err = await evalIn(page, `document.getElementById('unlock-err')?.textContent ?? ''`).catch(() => '');
  check('unlock with security key: vault list shown', !!listed, err);
  let st = (await msg('status')).data;
  check('status: unlocked', st.unlocked && st.keyUnlock === 1);

  // Confirming it is the user with the security key (items that ask for the master password again)
  const viaKey = await evalIn(page, `(async () => {
    const m = await import(chrome.runtime.getURL('src/ui/hwkey.js'));
    const items = (await chrome.runtime.sendMessage({ type: 'list' })).data.items;
    const answer = await m.keyAnswer(null, 'confirm');
    return chrome.runtime.sendMessage({ type: 'repromptConfirm', id: items[0]?.id, action: 'copy', keyAnswer: answer });
  })()`);
  check('security key confirms it is the user: a grant', viaKey?.ok && typeof viaKey.data?.grant === 'string', JSON.stringify(viaKey?.error ?? ''));

  // Preferred (default): the locked popup asks for the key right away, key first, password below
  await msg('setSettings', { settings: { preferKeyUnlock: true } });
  await msg('lock');
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/popup/popup.html` }, page.sessionId);
  const auto = await waitFor(page, `!document.getElementById('v-list').hidden`, 20000);
  check('preferred key: popup unlocks with the key without a click', !!auto);
  await msg('setSettings', { settings: { preferKeyUnlock: false } });

  // The popup asks for the key itself (no extra window)
  await msg('lock');
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/popup/popup.html` }, page.sessionId);
  await waitFor(page, `!document.getElementById('unlock-key').hidden`);
  const before = (await cdp('Target.getTargets')).targetInfos.length;
  await evalIn(page, `(document.getElementById('unlock-key').click(), true)`);
  const inPlace = await waitFor(page, `!document.getElementById('v-list').hidden`, 20000);
  check('popup unlocks in place, no extra window', !!inPlace && (await cdp('Target.getTargets')).targetInfos.length === before);

  // Locked popup offers the button
  await msg('lock');
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/popup/popup.html?window=1` }, page.sessionId);
  check('locked popup shows "Unlock with security key"', await waitFor(page, `!document.getElementById('v-locked').hidden && !document.getElementById('unlock-key').hidden`));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 400, height: 560, deviceScaleFactor: 1, mobile: false }, page.sessionId);
  await shot(page, 'keys-popup');
  await cdp('Emulation.clearDeviceMetricsOverride', {}, page.sessionId);

  // Tampered stored data: refused, master password still works
  await evalIn(page, `chrome.storage.local.get('keyUnlock').then(({ keyUnlock }) => { const k = keyUnlock[0]; k.wrapped = k.wrapped.replace(/\|(.)/, (m, c) => '|' + (c === 'A' ? 'B' : 'A')); return chrome.storage.local.set({ keyUnlock }); })`);
  await evalIn(page, `(document.getElementById('unlock-key').click(), true)`);
  const bad = await waitFor(page, `document.getElementById('unlock-err').textContent`, 15000);
  check('tampered data: unlock refused with hint', /could not unlock/.test(bad ?? '') && !(await msg('status')).data.unlocked, bad);
  // PIN required: an authenticator that cannot verify the user does not unlock
  await cdp('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false }, page.sessionId);
  await evalIn(page, `(document.getElementById('unlock-err').textContent = '', document.getElementById('unlock-key').click(), true)`);
  const noPin = await waitFor(page, `document.getElementById('unlock-err').textContent`, 15000);
  st = (await msg('status')).data;
  check('without PIN verification: browser refuses, stays locked', !st.unlocked && /Cancelled/.test(noPin ?? ''), noPin);
  await cdp('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: true }, page.sessionId);

  // (Chromium's virtual key refuses all further requests after this; later steps use the master password.)
  const pw = await msg('unlock', { password });
  check('master password still unlocks', pw.ok);

  // Remove in settings
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/options/options.html` }, page.sessionId);
  await waitFor(page, `document.querySelectorAll('#keys li').length === 1`);
  await evalIn(page, `(document.querySelector('#keys li button').click(), true)`);
  check('remove: key list empty', await waitFor(page, `document.querySelectorAll('#keys li').length === 0`));
  check('remove: status reports no keys', (await msg('status')).data.keyUnlock === 0);

  // Keys that give their secret only when signing in: registration needs a separate "Activate" step.
  // (Fresh virtual key: Chromium's refuses all requests after the unverified attempt above.)
  await cdp('WebAuthn.removeVirtualAuthenticator', { authenticatorId }, page.sessionId).catch(() => {});
  await cdp('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'usb', hasResidentKey: true, hasUserVerification: true,
    isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } }, page.sessionId);
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/keyadd/keyadd.html` }, page.sessionId);
  await waitFor(page, `!document.getElementById('p-register').hidden`);
  await evalIn(page, `(() => {
    const create = navigator.credentials.create.bind(navigator.credentials);
    navigator.credentials.create = async (o) => {
      const c = await create(o);
      const ext = c.getClientExtensionResults();
      c.getClientExtensionResults = () => ({ ...ext, prf: { enabled: !!ext.prf?.enabled } }); // no results at registration
      return c;
    };
    return true;
  })()`);
  const s1 = await register('Old key');
  check('two-step key: Activate step shown', s1 === 'activate' && await evalIn(page, `document.getElementById('st-activate').classList.contains('active')`), s1);
  check('two-step key: nothing stored before activation', (await msg('status')).data.keyUnlock === 0);
  await evalIn(page, `(document.getElementById('activate-btn').click(), true)`);
  const s2 = await waitFor(page, `!document.getElementById('p-done').hidden && document.getElementById('done-text').textContent`, 20000);
  check('two-step key: activated and stored', /Old key/.test(s2 ?? '') && (await msg('status')).data.keyUnlock === 1, s2);
  await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/options/options.html` }, page.sessionId);
  await sleep(800);
  if (process.env.VAULTCONNECT_SHOTS) {
    // Preferred-key layout of the locked popup (no virtual key attached: the request stays open for the shot).
    await msg('setSettings', { settings: { preferKeyUnlock: true } });
    await cdp('WebAuthn.disable', {}, page.sessionId).catch(() => {});
    await msg('lock');
    await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/popup/popup.html` }, page.sessionId);
    await sleep(1200);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 400, height: 560, deviceScaleFactor: 1, mobile: false }, page.sessionId);
    await shot(page, 'keys-popup-preferred');
    await cdp('Emulation.clearDeviceMetricsOverride', {}, page.sessionId);
    await msg('unlock', { password });
    await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/options/options.html` }, page.sessionId);
    await sleep(800);
  }

  // A key registered without PIN (after the warning): unlocks with a touch, also when the key cannot check a PIN.
  {
    for (const k of (await msg('keyUnlockList')).data ?? []) await msg('keyRemove', { id: k.id });
    await cdp('WebAuthn.removeVirtualAuthenticator', { authenticatorId }, page.sessionId).catch(() => {});
    const { authenticatorId: tapKey } = await cdp('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'usb', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } }, page.sessionId);
    await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/keyadd/keyadd.html` }, page.sessionId);
    await waitFor(page, `!document.getElementById('p-register').hidden`);
    check('no PIN: PIN required by default', await evalIn(page, `document.getElementById('require-pin').checked && document.getElementById('no-pin-warning').hidden`));
    await evalIn(page, `(() => { const c = document.getElementById('require-pin'); c.checked = false; c.dispatchEvent(new Event('change')); })()`);
    check('no PIN: warning shown, registering needs the confirmation',
      await evalIn(page, `!document.getElementById('no-pin-warning').hidden && document.getElementById('register-btn').disabled`));
    await evalIn(page, `(() => { const c = document.getElementById('no-pin-ok'); c.checked = true; c.dispatchEvent(new Event('change')); })()`);
    let o = await register('Tap key');
    check('no PIN: secret read in the second step', o === 'activate', o);
    await evalIn(page, `(document.getElementById('activate-btn').click(), true)`);
    o = await waitFor(page, `(!document.getElementById('p-done').hidden && 'done') || (document.getElementById('err').textContent && 'error: ' + document.getElementById('err').textContent)`, 20000);
    const opts = (await msg('keyUnlockOptions')).data ?? [];
    if (o === 'done') {
      // A browser that gives the PRF secret without user verification: a touch unlocks.
      check('no PIN: stored as such', opts.length === 1 && opts[0].noPin === true, JSON.stringify(opts.map((x) => x.noPin)));
      await msg('lock');
      await cdp('WebAuthn.setUserVerified', { authenticatorId: tapKey, isUserVerified: false }, page.sessionId);
      await cdp('Page.navigate', { url: `chrome-extension://${extId}/src/popup/popup.html` }, page.sessionId);
      await waitFor(page, `!document.getElementById('unlock-key').hidden`);
      await evalIn(page, `(document.getElementById('unlock-key').click(), true)`);
      const tapped = await waitFor(page, `!document.getElementById('v-list').hidden || document.getElementById('unlock-err').textContent`, 20000);
      check('no PIN: a touch unlocks (the key checks no PIN)', (await msg('status')).data.unlocked, String(tapped));
    } else {
      // Chromium's virtual authenticator refuses PRF without user verification: said plainly, nothing stored.
      check('no PIN refused by the browser: explained, nothing stored', /without its PIN/.test(o ?? '') && opts.length === 0, o);
    }
    await cdp('WebAuthn.removeVirtualAuthenticator', { authenticatorId: tapKey }, page.sessionId).catch(() => {});
  }

  const log = JSON.stringify((await msg('debugLog')).data);
  check('debug log: registration and unlock recorded', log.includes('security key registered') && log.includes('unlocked with security key'));
  await msg('logout');
} catch (e) {
  check('no exception', false, e.stack);
} finally {
  await browser.close();
  await cleanup();
}
finish();
