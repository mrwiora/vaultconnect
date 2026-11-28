// End-to-end test: unlock with a security key in Firefox through Firefox's own security-key handling, with a
// software key on USB HID (tests/softkey) and the PIN typed into Firefox's PIN prompt (browser UI on Xvfb; the
// prompt is browser UI, not a WebDriver user prompt). Skipped where the soft key or Xvfb / xdotool are not available.
// Credentials from env: VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL, VAULTCONNECT_PASSWORD.
// Usage: node tests/e2e-softkey-firefox.mjs [path-to-firefox]
import { join } from 'node:path';
import { credentials, reporter, sleep, extensionCopy } from './lib/common.mjs';
import { launchFirefox } from './lib/firefox.mjs';
import { softkeyUnavailable, startSoftkey } from './lib/softkey.mjs';
import { xdisplayUnavailable, startXvfb } from './lib/xdisplay.mjs';
import { softkeyScenario, PIN } from './lib/softkey-scenario.mjs';

const why = softkeyUnavailable() ?? xdisplayUnavailable();
if (why) { console.log(`skipped: ${why}`); process.exit(0); }

const creds = credentials();
const { check, finish, results } = reporter();
const x = await startXvfb();
const key = await startSoftkey({ pin: PIN });
const { work, ext, manifest, cleanup } = await extensionCopy({ server: creds.server, prefix: 'vaultconnect-skf-' });
const browser = await launchFirefox({ ext, work, geckoId: manifest.browser_specific_settings.gecko.id, display: x.display });
const { evalIn, waitFor } = browser;

try {
  const inst = await browser.install();
  const page = inst.opts;
  check('extension installed, settings page open', !!page);
  await softkeyScenario({
    check, key, x, creds, shots: work,
    msg: (type, payload = {}) => evalIn(page, `chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`),
    // WebDriver may not navigate to extension pages in Firefox; the page navigates itself.
    go: async (path, ready) => {
      await evalIn(page, `(location.href = chrome.runtime.getURL(${JSON.stringify(path)}), true)`).catch(() => {});
      await sleep(600);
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
