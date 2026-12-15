// Headless Chromium with the extension loaded, driven over the Chrome DevTools Protocol (CDP).
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { sleep } from './common.mjs';

/**
 * @param {{ ext: string, profile: string, binary?: string, display?: string }} o  profile: user-data-dir (reuse it to
 *   "restart"); display: an X display (e.g. Xvfb ':99') to run with the browser UI instead of headless, for
 *   native dialogs such as the security key PIN prompt
 * @returns helpers: cdp(method, params, sessionId), attach(targetId), open(url), evalIn(s, expr),
 *          waitFor(s, expr, ms), targets(), extId, events (CDP events), close()
 */
export async function launchChromium({ ext, profile, binary = process.argv[2] ?? 'chromium', display = null }) {
  const proc = spawn(binary, [
    ...(display ? [] : ['--headless=new']), '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, `--load-extension=${ext}`, `--disable-extensions-except=${ext}`,
    // the local test server's certificate counts as valid (WebAuthn is refused on certificate errors)
    ...(process.env.VAULTCONNECT_TEST_SPKI ? [`--ignore-certificate-errors-spki-list=${process.env.VAULTCONNECT_TEST_SPKI}`] : []),
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, TMPDIR: '/tmp', ...(display ? { DISPLAY: display } : {}) } }); // short path for Chromium's socket
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    proc.stderr.on('data', (d) => { buf += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf); if (m) resolve(m[1]); });
    proc.on('exit', () => reject(new Error(`chromium exited: ${buf.slice(-500)}`)));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method) events.push(m);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
  });
  const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const attach = async (targetId) => ({ targetId, sessionId: (await cdp('Target.attachToTarget', { targetId, flatten: true })).sessionId });
  const evalIn = async (s, expr) => {
    const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, s.sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  /** Poll until expr is truthy (errors count as "not yet"); returns the value or null. */
  const waitFor = async (s, expr, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const v = await evalIn(s, expr).catch(() => null); if (v) return v; }
    return null;
  };
  // A new tab starts as about:blank: wait until the page itself has loaded (a busy machine can take longer than any
  // fixed pause), then give content scripts a moment, as before.
  const open = async (url) => {
    const s = await attach((await cdp('Target.createTarget', { url })).targetId);
    if (url !== 'about:blank') await waitFor(s, `location.href !== 'about:blank' && document.readyState === 'complete'`);
    await sleep(800);
    return s;
  };
  const targets = async () => (await cdp('Target.getTargets')).targetInfos;
  let extId = null;
  for (let i = 0; i < 50 && !extId; i++) {
    extId = (await targets()).find((t) => t.type === 'service_worker' && t.url.endsWith('/src/bg/main.js'))?.url.split('/')[2] ?? null;
    if (!extId) await sleep(200);
  }
  const close = async () => {
    ws.close();
    proc.kill();
    await new Promise((r) => { if (proc.exitCode != null) r(); else proc.once('exit', r); setTimeout(r, 3000); });
  };
  return { cdp, attach, open, evalIn, waitFor, targets, extId, events, close, extUrl: (p) => `chrome-extension://${extId}/${p}` };
}

export const profileIn = (work) => join(work, 'profile');
