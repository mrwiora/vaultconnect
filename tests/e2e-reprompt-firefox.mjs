// End-to-end test in Firefox: items that ask for the master password again (one confirmation per action).
// Usage: node tests/run-e2e.mjs reprompt-firefox  (or with VAULTCONNECT_SERVER / VAULTCONNECT_EMAIL / VAULTCONNECT_PASSWORD)
import { credentials, reporter, extensionCopy } from './lib/common.mjs';
import { launchFirefox } from './lib/firefox.mjs';
import { repromptScenario } from './lib/reprompt-scenario.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();
const { work, ext, manifest, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-rpf-' });
const browser = await launchFirefox({ ext, work, geckoId: manifest.browser_specific_settings.gecko.id });
try {
  const { opts } = await browser.install();
  await repromptScenario({ check, server, email, password,
    evalIn: (expr) => browser.evalIn(opts, expr), waitFor: (expr, ms) => browser.waitFor(opts, expr, ms) });
} catch (e) {
  check('no exception', false, e.stack);
} finally {
  await browser.close();
  await cleanup();
}
finish();
