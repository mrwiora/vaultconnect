// End-to-end test: unlock with a security key in Chromium through Chromium's own security-key handling, with a
// software key on USB HID (tests/softkey) and the PIN typed into Chromium's PIN dialog (browser UI on Xvfb).
// Skipped where the soft key or Xvfb / xdotool are not available.
// Credentials from env: VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL, VAULTCONNECT_PASSWORD.
// Usage: node tests/e2e-softkey.mjs [path-to-chromium]
import { join } from 'node:path';
import { credentials, reporter, sleep, extensionCopy } from './lib/common.mjs';
import { launchChromium, profileIn } from './lib/chromium.mjs';
import { softkeyUnavailable, startSoftkey } from './lib/softkey.mjs';
import { xdisplayUnavailable, startXvfb } from './lib/xdisplay.mjs';
import { softkeyScenario, PIN } from './lib/softkey-scenario.mjs';

const why = softkeyUnavailable() ?? xdisplayUnavailable();
if (why) { console.log(`skipped: ${why}`); process.exit(0); }

const creds = credentials();
const { check, finish, results } = reporter();
const x = await startXvfb();
const key = await startSoftkey({ pin: PIN });
const { work, ext, cleanup } = await extensionCopy({ server: creds.server, prefix: 'vaultconnect-sk-' });
const browser = await launchChromium({ ext, profile: profileIn(work), display: x.display });
const { cdp, open, evalIn, waitFor, extId } = browser;

try {
  check('extension loaded', !!extId);
  const page = await open(`chrome-extension://${extId}/src/options/options.html`);
  // WebAuthn needs the page in front and focused.
  const focus = async () => {
    await cdp('Page.bringToFront', {}, page.sessionId);
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }, page.sessionId);
  };
  await focus();
  await softkeyScenario({
    check, key, x, creds, shots: work,
    msg: (type, payload = {}) => evalIn(page, `chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`),
    go: async (path, ready) => {
      await cdp('Page.navigate', { url: `chrome-extension://${extId}/${path}` }, page.sessionId);
      await sleep(500);
      await focus();
      return waitFor(page, ready, 15000);
    },
    evalIn: (expr) => evalIn(page, expr),
    waitFor: (expr, ms) => waitFor(page, expr, ms),
  });
} catch (e) {
  check('no exception', false, e.stack);
  x.shot(join(work, 'exception.png'));
} finally {
  await browser.close();
  await key.stop();
  await x.stop();
  if (results.every(Boolean)) await cleanup(); else console.log(`kept for inspection: ${work}`);
}
finish();
