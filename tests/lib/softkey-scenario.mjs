// Shared steps of the softkey suites (Chromium and Firefox): a real CTAP2 key over USB HID (tests/softkey) with a
// PIN that is typed into the browser's own PIN dialog. Registering a key for unlocking, unlocking with it, and a
// wrong PIN first.
import { join } from 'node:path';
import { retryLogin } from './ratelimit.mjs';

export const PIN = '1234';
const WRONG_PIN = '9999';

/**
 * @param {object} t  check(name, cond, info), msg(type, payload), go(path, readyExpr), evalIn(expr), waitFor(expr, ms),
 *   key (startSoftkey), x (startXvfb), shots (directory for screenshots on failure), creds { server, email, password }
 */
export async function softkeyScenario(t) {
  const { msg, go, evalIn, waitFor, key, x } = t;
  let n = 0;
  const check = (name, cond, info = '') => {
    t.check(name, cond, info);
    if (!cond) { const file = join(t.shots, `fail-${++n}.png`); x.shot(file); console.log(`    screenshot: ${file}`); }
  };
  /** Waits for the browser's PIN dialog (after event index `from`) and answers it. */
  const enterPin = async (from, pin, label) => {
    const shown = await key.waitForPinPrompt(from);
    check(`${label}: browser asks for the PIN`, shown, key.events.slice(from).join(' | '));
    if (shown) { x.type(pin); x.key('Return'); }
    return shown;
  };

  await msg('setSettings', { settings: { debugLog: true, preferKeyUnlock: false } });
  const login = await retryLogin(() => msg('login', { server: t.creds.server, email: t.creds.email, password: t.creds.password }));
  check('logged in', login.ok && login.data.ok, login.error ?? '');

  // ---- register the key for unlocking: PIN dialog, then (if needed) the activate step with the PIN again ----
  await go('src/keyadd/keyadd.html', `!document.getElementById('p-register').hidden`);
  let from = key.mark();
  await evalIn(`(document.getElementById('key-name').value = 'Soft key', document.getElementById('p-register').requestSubmit(), true)`);
  await enterPin(from, PIN, 'register');
  const state = `(!document.getElementById('p-done').hidden && 'done') || (!document.getElementById('p-activate').hidden && 'activate') || (document.getElementById('err').textContent && 'error: ' + document.getElementById('err').textContent)`;
  let outcome = await waitFor(state, 20000);
  let steps = 1;
  if (outcome === 'activate') {
    steps = 2;
    from = key.mark();
    await evalIn(`(document.getElementById('activate-btn').click(), true)`);
    // A browser may still hold the PIN token from the first step; then it does not ask again.
    if (await key.waitForPinPrompt(from, 6000)) { x.type(PIN); x.key('Return'); }
    outcome = await waitFor(`(!document.getElementById('p-done').hidden && 'done') || (document.getElementById('err').textContent && 'error: ' + document.getElementById('err').textContent)`, 20000);
  }
  check('register: done', outcome === 'done', `${outcome} (${steps} step${steps > 1 ? 's' : ''})`);
  check('register: the key made the credential after the PIN', key.count(/getPinUvAuthTokenUsingPinWithPermissions -> status 0x00|getPINToken -> status 0x00/) > 0
    && key.count(/makeCredential -> status 0x00/) === 1);
  const stored = await evalIn(`chrome.storage.local.get('keyUnlock').then((r) => r.keyUnlock ?? [])`);
  check('register: one key stored (salt and wrapped vault key)', stored.length === 1 && /^2\./.test(stored[0].wrapped));

  // ---- unlock with the key: PIN dialog, then the vault ----
  const unlockWithKey = async (pins, label) => {
    await msg('lock');
    await go('src/popup/popup.html?window=1', `!document.getElementById('unlock-key').hidden`);
    const start = key.mark();
    await evalIn(`(document.getElementById('unlock-key').click(), true)`);
    let at = start;
    for (const pin of pins) {
      if (!(await enterPin(at, pin, `${label} (${pin === PIN ? 'right' : 'wrong'} PIN)`))) break;
      at = key.mark();
      if (pin !== PIN) {
        check(`${label}: the key rejects the wrong PIN`, await key.waitFor(/status 0x31/, 10000, start), key.events.slice(start).join(' | '));
      }
    }
    const listed = await waitFor(`!document.getElementById('v-list').hidden`, 20000);
    const err = listed ? '' : await evalIn(`document.getElementById('unlock-err')?.textContent ?? ''`).catch(() => '');
    check(`${label}: vault list shown`, !!listed, err);
    check(`${label}: status unlocked`, (await msg('status')).data.unlocked);
    check(`${label}: assertion with the PIN token`, key.count(/getAssertion -> status 0x00/, start) > 0, key.events.slice(start).join(' | '));
  };
  if (process.env.SOFTKEY_DEBUG) console.log(key.wire.join('\n'));
  await unlockWithKey([PIN], 'unlock');
  await unlockWithKey([WRONG_PIN, PIN], 'wrong PIN, then the right one');
}
