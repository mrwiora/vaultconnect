// End-to-end test in Firefox: managed settings (enterprise deployment) from a managed-storage manifest.
// Firefox reads per-user manifests from $HOME/.mozilla/managed-storage/; the browser runs with HOME set to this
// test's work folder, so the user's own ~/.mozilla is never touched.
// Usage: node tests/run-e2e.mjs managed-firefox  (or with VAULTCONNECT_SERVER / VAULTCONNECT_EMAIL / VAULTCONNECT_PASSWORD)
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { credentials, reporter, extensionCopy } from './lib/common.mjs';
import { launchFirefox } from './lib/firefox.mjs';
import { retryLogin } from './lib/ratelimit.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();
const { work, ext, manifest, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-mgf-' });
const geckoId = manifest.browser_specific_settings.gecko.id;

// The policy: this test's server, a lock time the settings page does not offer, an international blocked host.
const policy = { server, lockMinutes: 45, clipboardSeconds: 90, liveSync: false, blockedHosts: ['Bücher.example'] };
const home = join(work, 'home');
await mkdir(join(home, '.mozilla/managed-storage'), { recursive: true });
await writeFile(join(home, '.mozilla/managed-storage', `${geckoId}.json`),
  JSON.stringify({ name: geckoId, description: 'VaultConnect test policy', type: 'storage', data: policy }));
process.env.HOME = home; // inherited by the browser only (this process is done with HOME)

const browser = await launchFirefox({ ext, work, geckoId });
try {
  const { opts } = await browser.install();
  const ev = (expr) => browser.evalIn(opts, expr);
  const msg = (type, payload = {}) => ev(`chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`);

  const raw = await ev(`chrome.storage.managed.get(null)`);
  check('Firefox provides the managed values', raw?.lockMinutes === 45 && raw?.server === server, JSON.stringify(raw));

  let s = (await msg('getSettings')).data;
  check('managed values are in effect', s.lockMinutes === 45 && s.clipboardSeconds === 90 && s.liveSync === false && s.managedStatus === 'ok',
    JSON.stringify({ lock: s.lockMinutes, clip: s.clipboardSeconds, live: s.liveSync, status: s.managedStatus }));
  check('blocked host in the ASCII form of page addresses', s.blockedHosts.includes('xn--bcher-kva.example'), JSON.stringify(s.blockedHosts));

  await msg('setSettings', { settings: { lockMinutes: 5, clipboardSeconds: 10, liveSync: true } });
  s = (await msg('getSettings')).data;
  check('the user cannot override managed values', s.lockMinutes === 45 && s.clipboardSeconds === 90 && s.liveSync === false,
    JSON.stringify({ lock: s.lockMinutes, clip: s.clipboardSeconds, live: s.liveSync }));

  // The settings page: managed controls disabled; a value the list does not offer is shown, not blank.
  // Reload, then wait for the new document (the old one is marked: right after reload() it may still answer).
  await ev(`(window.__beforeReload = true, setTimeout(() => location.reload(), 0), true)`);
  await browser.waitFor(opts, `!window.__beforeReload && document.readyState === 'complete'
    && document.getElementById('lock-minutes').options.length > 0 && document.getElementById('lock-minutes').disabled`, 15000);
  const page = await ev(`(() => { const l = document.getElementById('lock-minutes'), c = document.getElementById('clip-seconds');
    return { lock: l.value, lockText: l.selectedOptions[0]?.textContent, lockOff: l.disabled, clip: c.value, clipOff: c.disabled,
      note: !document.getElementById('managed-note').hidden }; })()`);
  check('settings page: managed controls are read-only', page.lockOff && page.clipOff && page.note, JSON.stringify(page));
  check('settings page: off-list managed values are shown', page.lock === '45' && /45/.test(page.lockText ?? '') && page.clip === '90', JSON.stringify(page));

  const other = await msg('login', { server: 'https://other.example.org', email, password });
  check('login to another server is refused', /managed by your organization/.test(other.error ?? other.data?.error ?? ''), JSON.stringify(other));
  const ok = await retryLogin(() => msg('login', { server, email, password }));
  check('login to the managed server works', ok.ok && ok.data.ok, ok.error ?? JSON.stringify(ok.data));
} catch (e) {
  check('no exception', false, e.stack);
} finally {
  await browser.close();
  await cleanup();
}
finish();
