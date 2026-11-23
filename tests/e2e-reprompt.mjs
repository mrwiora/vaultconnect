// End-to-end test in Chromium: items that ask for the master password again (one confirmation per action).
// Usage: node tests/run-e2e.mjs reprompt  (or with VAULTCONNECT_SERVER / VAULTCONNECT_EMAIL / VAULTCONNECT_PASSWORD)
import { credentials, reporter, extensionCopy } from './lib/common.mjs';
import { launchChromium, profileIn } from './lib/chromium.mjs';
import { repromptScenario } from './lib/reprompt-scenario.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();
const { work, ext, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-rp-' });
const browser = await launchChromium({ ext, profile: profileIn(work) });
try {
  const page = await browser.open(`chrome-extension://${browser.extId}/src/options/options.html`);
  await repromptScenario({ check, server, email, password,
    evalIn: (expr) => browser.evalIn(page, expr), waitFor: (expr, ms) => browser.waitFor(page, expr, ms) });
} catch (e) {
  check('no exception', false, e.stack);
} finally {
  await browser.close();
  await cleanup();
}
finish();
