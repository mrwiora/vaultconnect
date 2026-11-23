// End-to-end test in Chromium: the settings page's Organize tab with real drag and drop (CDP mouse events; the
// browser's drag is intercepted and dropped with Input.dispatchDragEvent, as a user's drop would arrive).
// Usage: node tests/run-e2e.mjs organize  (or with VAULTCONNECT_SERVER / VAULTCONNECT_EMAIL / VAULTCONNECT_PASSWORD)
import { credentials, reporter, extensionCopy, sleep } from './lib/common.mjs';
import { launchChromium, profileIn } from './lib/chromium.mjs';
import { organizeScenario } from './lib/organize-scenario.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();
const { work, ext, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-org-' });
const browser = await launchChromium({ ext, profile: profileIn(work) });
try {
  const page = await browser.open(`chrome-extension://${browser.extId}/src/options/options.html`);
  const evalIn = (expr) => browser.evalIn(page, expr);
  const center = (sel, scroll = true) => evalIn(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (scroll) e.scrollIntoView({ block: 'nearest' });
    const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const mouse = (type, { x, y }, extra = {}) => browser.cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra }, page.sessionId);
  // a window of ordinary size (headless default is small)
  await browser.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false }, page.sessionId);
  const drag = async (from, to) => {
    await browser.cdp('Input.setInterceptDrags', { enabled: true }, page.sessionId);
    const a = await center(from);
    const seen = browser.events.length;
    await mouse('mouseMoved', a);
    await mouse('mousePressed', a, { clickCount: 1, buttons: 1 });
    await mouse('mouseMoved', { x: a.x + 8, y: a.y + 8 }, { buttons: 1 });
    const b = await center(to, false); // the target is not scrolled: that would move the dragged row
    await mouse('mouseMoved', b, { buttons: 1 });
    let data = null;
    for (let i = 0; i < 40 && !data; i++) {
      data = browser.events.slice(seen).find((e) => e.method === 'Input.dragIntercepted')?.params.data ?? null;
      if (!data) await sleep(50);
    }
    if (!data) throw new Error('drag did not start');
    for (const type of ['dragEnter', 'dragOver', 'drop']) await browser.cdp('Input.dispatchDragEvent', { type, x: b.x, y: b.y, data }, page.sessionId);
    await mouse('mouseReleased', b, { clickCount: 1 });
    await browser.cdp('Input.setInterceptDrags', { enabled: false }, page.sessionId);
  };
  await organizeScenario({ check, server, email, password, evalIn, drag, waitFor: (expr, ms) => browser.waitFor(page, expr, ms) });
} catch (e) {
  check('no exception', false, e.stack);
} finally {
  await browser.close();
  await cleanup();
}
finish();
