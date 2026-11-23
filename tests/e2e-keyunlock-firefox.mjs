// End-to-end test: unlock with a security key (WebAuthn PRF) in headless Firefox, with Firefox's virtual
// authenticator (PRF + user verification, stands in for a YubiKey with FIDO2 PIN), added over Marionette.
// Credentials from env: VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL,
// VAULTCONNECT_PASSWORD. Usage: node tests/e2e-keyunlock-firefox.mjs [path-to-firefox]
import { retryLogin } from './lib/ratelimit.mjs';
import { credentials, reporter, sleep, extensionCopy } from './lib/common.mjs';
import { launchFirefox } from './lib/firefox.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();

const { work, ext, manifest, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-kuf-' });
const GECKO_ID = manifest.browser_specific_settings.gecko.id;
const browser = await launchFirefox({ ext, work, geckoId: GECKO_ID, virtualKey: true });
const { evalIn, waitFor, contexts, bidi, marionette, authenticatorId } = browser;

try {
  check('Firefox: virtual security key added (PRF, PIN)', !!authenticatorId);
  const inst = await browser.install();
  const page = inst.opts;
  check('Firefox: extension installed, settings page open', !!page);
  const msg = (type, payload = {}) => evalIn(page, `chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`);
  // WebDriver may not navigate to extension pages in Firefox; the page navigates itself.
  const go = async (path, ready) => {
    await evalIn(page, `(location.href = chrome.runtime.getURL(${JSON.stringify(path)}), true)`).catch(() => {});
    await sleep(600);
    return waitFor(page, ready, 15000);
  };

  await msg('setSettings', { settings: { debugLog: true } });
  const login = await retryLogin(() => msg('login', { server, email, password }));
  check('logged in', login.ok && login.data.ok, login.error ?? '');
  await go('src/options/options.html', `!document.getElementById('keys-section').hidden && !document.getElementById('keys-add').inert`);
  check('settings: security-key section usable', await evalIn(page, `!document.getElementById('keys-add').inert`));

  // "Add security key" opens its own window
  await evalIn(page, `(document.getElementById('key-add-btn').click(), true)`);
  let addWin = null;
  for (let i = 0; i < 20 && !addWin; i++) {
    addWin = (await contexts()).find((c) => c.url.includes('/src/keyadd/keyadd.html'))?.context ?? null;
    if (!addWin) await sleep(250);
  }
  check('settings: "Add security key" opens its window', !!addWin);
  if (addWin) await bidi('browsingContext.close', { context: addWin }).catch(() => {});

  // Register in the settings tab (same steps as the window)
  const register = async (name) => {
    await evalIn(page, `(document.getElementById('key-name').value = ${JSON.stringify(name)}, document.getElementById('p-register').requestSubmit(), true)`);
    return waitFor(page, `(!document.getElementById('p-done').hidden && 'done') || (!document.getElementById('p-activate').hidden && 'activate') || (document.getElementById('err').textContent && 'error: ' + document.getElementById('err').textContent)`, 20000);
  };
  await go('src/keyadd/keyadd.html', `!document.getElementById('p-register').hidden`);
  let outcome = await register('Firefox key');
  let steps = 1;
  if (outcome === 'activate') {
    steps = 2;
    await evalIn(page, `(document.getElementById('activate-btn').click(), true)`);
    outcome = await waitFor(page, `(!document.getElementById('p-done').hidden && 'done') || (document.getElementById('err').textContent && 'error: ' + document.getElementById('err').textContent)`, 20000);
  }
  check('register: done', outcome === 'done', `${outcome} (${steps === 1 ? 'one PIN entry' : 'two steps'})`);
  const stored = await evalIn(page, `chrome.storage.local.get('keyUnlock').then((r) => r.keyUnlock ?? [])`);
  check('stored: id, salt, wrapped vault key and the relying party only', stored.length === 1 && Object.keys(stored[0]).sort().join() === 'created,id,name,rpId,salt,wrapped' && /^2\./.test(stored[0].wrapped));
  // Firefox refuses WebAuthn for the extension's own origin: the credential belongs to the server's host
  check('stored: relying party is the Vaultwarden server host', stored[0]?.rpId === new URL(server).hostname, stored[0]?.rpId);

  await go('src/keyadd/keyadd.html', `!document.getElementById('p-register').hidden`);
  const dup = await register('Firefox key');
  check('register same key twice: refused', /already registered/.test(dup ?? ''), dup);

  // Unlock with the key (button), in the popup page
  await msg('setSettings', { settings: { preferKeyUnlock: false } });
  await msg('lock');
  await go('src/popup/popup.html?window=1', `!document.getElementById('unlock-key').hidden`);
  await evalIn(page, `(document.getElementById('unlock-key').click(), true)`);
  const listed = await waitFor(page, `!document.getElementById('v-list').hidden`, 20000);
  check('unlock with security key: vault list shown', !!listed, await evalIn(page, `document.getElementById('unlock-err').textContent`).catch(() => ''));
  check('status: unlocked', (await msg('status')).data.unlocked);

  // The locked popup (here as a small window) hands over to the unlock window, a normal window: the key is asked
  // there, and the window closes after unlocking.
  await msg('lock');
  await evalIn(page, `browser.windows.create({ url: browser.runtime.getURL('src/popup/popup.html?window=1'), type: 'popup', width: 416, height: 600 }).then(() => true)`);
  let unlockWin = null;
  for (let i = 0; i < 40 && !unlockWin; i++) {
    unlockWin = (await contexts()).find((c) => c.url.includes('startup=1'))?.context ?? null;
    if (!unlockWin) await sleep(250);
  }
  const winType = await evalIn(page, `browser.windows.getAll({ populate: true }).then((ws) => ws.find((w) => w.tabs.some((t) => t.url.includes('startup=1')))?.type)`);
  check('locked popup opens the unlock window (normal window)', !!unlockWin && winType === 'normal', winType);
  if (unlockWin) {
    await waitFor(unlockWin, `!document.getElementById('unlock-key').hidden`);
    await evalIn(unlockWin, `(document.getElementById('unlock-key').click(), true)`);
  }
  check('unlock window: unlocked with the security key', !!(await waitFor(page, `chrome.runtime.sendMessage({ type: 'status' }).then((s) => s.data.unlocked)`, 20000)));
  let gone = false;
  // (this test's own tab shows popup.html too, in place: a tab of a normal window unlocks there)
  const leftOver = `browser.windows.getAll({ populate: true }).then((ws) => ws.some((w) => w.type === 'popup' || w.tabs.some((t) => t.url.includes('startup=1'))))`;
  for (let i = 0; i < 20 && !gone; i++) { gone = !(await evalIn(page, leftOver)); if (!gone) await sleep(250); }
  check('unlock window and small window closed', gone);

  // Confirming it is the user with the security key (items that ask for the master password again)
  const viaKey = await evalIn(page, `(async () => {
    const m = await import(chrome.runtime.getURL('src/ui/hwkey.js'));
    const items = (await chrome.runtime.sendMessage({ type: 'list' })).data.items;
    const answer = await m.keyAnswer(null, 'confirm');
    return chrome.runtime.sendMessage({ type: 'repromptConfirm', id: items[0]?.id, action: 'copy', keyAnswer: answer });
  })()`);
  check('security key confirms it is the user: a grant', viaKey?.ok && typeof viaKey.data?.grant === 'string', JSON.stringify(viaKey?.error ?? ''));

  // Preferred key: the locked popup asks right away
  await msg('setSettings', { settings: { preferKeyUnlock: true } });
  await msg('lock');
  await go('src/popup/popup.html', `!document.getElementById('v-list').hidden`);
  check('preferred key: popup unlocks without a click', await evalIn(page, `!document.getElementById('v-list').hidden`));
  await msg('setSettings', { settings: { preferKeyUnlock: false } });

  // Two requests at once: Firefox would fail the second with "The operation is insecure" and abort the first.
  // VaultConnect refuses the second itself, with its own message, and the first goes through.
  await msg('lock');
  await go('src/popup/popup.html?window=1', `!document.getElementById('unlock-key').hidden`);
  const both = await evalIn(page, `import(chrome.runtime.getURL('src/ui/hwkey.js')).then(async (m) => {
    const r = await Promise.allSettled([m.unlockWithKey(), m.unlockWithKey()]);
    return r.map((x) => x.status === 'fulfilled' ? 'ok' : (x.reason?.message ?? String(x.reason)));
  })`);
  check('two requests at once: second refused by VaultConnect, first unlocks', JSON.stringify(both) === '["ok","busy"]', JSON.stringify(both));
  const busyText = await evalIn(page, `import(chrome.runtime.getURL('src/ui/hwkey.js')).then((m) => m.keyErrorText(new m.KeyUnlockError('busy')))`);
  check('busy: message says another request is running', /still running/.test(busyText ?? ''), busyText);

  // Tampered stored data: refused
  await msg('lock');
  await go('src/popup/popup.html?window=1', `!document.getElementById('unlock-key').hidden`);
  await evalIn(page, `chrome.storage.local.get('keyUnlock').then(({ keyUnlock }) => { const k = keyUnlock[0]; k.orig = k.wrapped; k.wrapped = k.wrapped.replace(/\\|(.)/, (m, c) => '|' + (c === 'A' ? 'B' : 'A')); return chrome.storage.local.set({ keyUnlock }); })`);
  await evalIn(page, `(document.getElementById('unlock-key').click(), true)`);
  const bad = await waitFor(page, `document.getElementById('unlock-err').textContent`, 15000);
  check('tampered data: unlock refused with hint', /could not unlock/.test(bad ?? '') && !(await msg('status')).data.unlocked, bad);
  await evalIn(page, `chrome.storage.local.get('keyUnlock').then(({ keyUnlock }) => { const k = keyUnlock[0]; k.wrapped = k.orig; delete k.orig; return chrome.storage.local.set({ keyUnlock }); })`);

  // Without PIN verification the key does not unlock
  await marionette('WebAuthn:SetUserVerified', { authenticatorId, isUserVerified: false });
  await evalIn(page, `(document.getElementById('unlock-err').textContent = '', document.getElementById('unlock-key').click(), true)`);
  const noPin = await waitFor(page, `document.getElementById('unlock-err').textContent`, 20000);
  check('without PIN verification: stays locked', !(await msg('status')).data.unlocked && !!noPin, noPin);
  await marionette('WebAuthn:SetUserVerified', { authenticatorId, isUserVerified: true });

  check('master password still unlocks', (await msg('unlock', { password })).ok);

  // Remove in settings
  await go('src/options/options.html', `document.querySelectorAll('#keys li').length === 1`);
  await evalIn(page, `(document.querySelector('#keys li button').click(), true)`);
  check('remove: key list empty', await waitFor(page, `document.querySelectorAll('#keys li').length === 0`));

  const log = JSON.stringify((await msg('debugLog')).data);
  check('debug log: registration, unlock and the key steps recorded', log.includes('security key registered') && log.includes('unlocked with security key') && log.includes('register: asking the key'));
  await msg('logout');
} catch (e) {
  check('no exception', false, e.stack);
} finally {
  await browser.close();
  await cleanup();
}
finish();
