// End-to-end test in Firefox: the settings page's Organize tab with drag and drop. The drag is started and moved
// onto the target with real pointer actions (WebDriver BiDi): Firefox itself fires dragstart and dragover, so the
// page's own checks for allowed targets run. Headless Firefox never ends a synthesized drag with a drop (it waits
// for the operating system's drag data: bugzilla 1638744, 1515879), so only that last step, drop and dragend, is
// dispatched by the test at the same target.
// Usage: node tests/run-e2e.mjs organize-firefox  (or with VAULTCONNECT_SERVER / VAULTCONNECT_EMAIL / VAULTCONNECT_PASSWORD)
import { credentials, reporter, extensionCopy } from './lib/common.mjs';
import { launchFirefox } from './lib/firefox.mjs';
import { organizeScenario } from './lib/organize-scenario.mjs';

const { server, email, password } = credentials();
const { check, finish } = reporter();
const { work, ext, manifest, cleanup } = await extensionCopy({ server, prefix: 'vaultconnect-orgf-' });
const browser = await launchFirefox({ ext, work, geckoId: manifest.browser_specific_settings.gecko.id });
const { bidi, evalIn, waitFor } = browser;
try {
  const { opts } = await browser.install();
  const center = (sel, scroll = true) => evalIn(opts, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (scroll) e.scrollIntoView({ block: 'nearest' });
    const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  const drag = async (from, to) => {
    const a = await center(from);
    // Watched on the window, not on the target element: a live update may redraw the tree before the drag starts.
    await evalIn(opts, `(window.__over = false, removeEventListener('dragover', window.__onOver ?? (() => {})),
      window.__onOver = (e) => { if (e.target.closest?.(${JSON.stringify(to)})) window.__over = e.defaultPrevented; },
      addEventListener('dragover', window.__onOver), true)`);
    await bidi('input.performActions', { context: opts, actions: [{ type: 'pointer', id: 'mouse', actions: [
      { type: 'pointerMove', x: a.x, y: a.y }, { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', x: a.x + 8, y: a.y + 8, duration: 100 }] }] });
    // The target is measured once the drag runs (the page holds back redraws then, so it stays where it is), and
    // not scrolled: that would move the dragged row.
    const b = await center(to, false);
    await bidi('input.performActions', { context: opts, actions: [{ type: 'pointer', id: 'mouse', actions: [
      { type: 'pointerMove', x: b.x, y: b.y, duration: 300 }] }] });
    // The page accepted the target in its dragover (allowed) or not: drop only where a user's drop would land.
    const accepted = await waitFor(opts, 'window.__over', 2000);
    await evalIn(opts, `(() => { const t = document.querySelector(${JSON.stringify(to)}), s = document.querySelector(${JSON.stringify(from)});
      const dt = new DataTransfer();
      if (${!!accepted}) t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: ${b.x}, clientY: ${b.y} }));
      s?.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      return true; })()`);
    await bidi('input.performActions', { context: opts, actions: [{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerUp', button: 0 }] }] }).catch(() => {});
    await bidi('input.releaseActions', { context: opts }).catch(() => {});
  };
  await organizeScenario({ check, server, email, password, drag, evalIn: (expr) => evalIn(opts, expr), waitFor: (expr, ms) => waitFor(opts, expr, ms) });
} catch (e) {
  check('no exception', false, e.stack);
} finally {
  await browser.close();
  await cleanup();
}
finish();
