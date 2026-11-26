// Headless Firefox with the extension installed, driven over WebDriver BiDi.
// MOZ_REMOTE_ALLOW_SYSTEM_ACCESS lets WebDriver evaluate scripts in extension pages (throwaway test profile only).
// With `virtualKey`, the session is opened over Marionette instead (Firefox allows one WebDriver session), which
// can add a virtual security key (WebAuthn virtual authenticator, BiDi has no command for it); BiDi then
// joins that session through its webSocketUrl. No geckodriver needed: Marionette's protocol is spoken here.
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import net from 'node:net';
import { join } from 'node:path';
import { sleep } from './common.mjs';

export const UUID = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b'; // fixed moz-extension UUID for the test profile

/** Marionette client: length-prefixed JSON over TCP, [0, id, command, params] → [1, id, error, result]. */
async function marionetteClient(port) {
  const sock = net.connect(port, '127.0.0.1');
  let buf = '', seq = 0, greeted;
  const waiting = new Map();
  const greeting = new Promise((r) => { greeted = r; });
  sock.on('data', (d) => {
    buf += d;
    for (;;) {
      const colon = buf.indexOf(':');
      if (colon < 0) return;
      const len = Number(buf.slice(0, colon));
      if (Buffer.byteLength(buf.slice(colon + 1)) < len) return;
      const body = Buffer.from(buf.slice(colon + 1)).subarray(0, len).toString();
      buf = buf.slice(colon + 1 + body.length);
      const msg = JSON.parse(body);
      if (!Array.isArray(msg)) { greeted(msg); continue; }
      const [, id, err, res] = msg;
      const w = waiting.get(id); waiting.delete(id);
      if (err) w?.reject(new Error(`${err.error}: ${err.message}`)); else w?.resolve(res);
    }
  });
  await new Promise((r, j) => { sock.once('connect', r); sock.once('error', j); });
  await greeting;
  const send = (command, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq; waiting.set(id, { resolve, reject });
    const s = JSON.stringify([0, id, command, params]);
    sock.write(`${Buffer.byteLength(s)}:${s}`);
  });
  return { send, close: () => sock.destroy() };
}

/**
 * @param {{ ext: string, work: string, geckoId: string, binary?: string, virtualKey?: boolean, prefs?: object,
 *   display?: string }} o  display: an X display (e.g. Xvfb ':99') to run with the browser UI instead of headless
 *        prefs: extra Firefox preferences for this test profile
 *        virtualKey: add a virtual FIDO2 key with PIN (user verification) and PRF, like a YubiKey 5
 * @returns helpers: bidi(method, params), evalIn(context, expr), waitFor(context, expr, ms), contexts(),
 *          newTab(url), install() → settings-page context, extUrl(path), close(), events (BiDi events);
 *          with virtualKey also marionette(command, params) and authenticatorId
 */
export async function launchFirefox({ ext, work, geckoId, binary = process.argv[2] ?? 'firefox', virtualKey = false, prefs = {}, display = null }) {
  const profile = join(work, 'profile');
  await mkdir(profile);
  await writeFile(join(profile, 'user.js'), [
    `user_pref("extensions.webextensions.uuids", ${JSON.stringify(JSON.stringify({ [geckoId]: UUID }))});`,
    'user_pref("extensions.originControls.grantByDefault", true);',
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
    'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
    'user_pref("browser.aboutwelcome.enabled", false);',
    ...Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`),
    ...(virtualKey ? [
      'user_pref("marionette.port", 0);', // any free port, written to MarionetteActivePort
      'user_pref("security.webauth.webauthn_enable_softtoken", true);', // use the virtual authenticator ...
      'user_pref("security.webauth.webauthn_enable_usbtoken", false);', // ... instead of real USB keys
    ] : []),
  ].join('\n'));
  if (process.env.VAULTCONNECT_TEST_CA) {
    // The local test server's CA, trusted in this profile only (NSS certificate database).
    execFileSync('certutil', ['-N', '-d', `sql:${profile}`, '--empty-password']);
    execFileSync('certutil', ['-A', '-d', `sql:${profile}`, '-n', 'VaultConnect test CA', '-t', 'C,,', '-i', process.env.VAULTCONNECT_TEST_CA]);
  }
  const proc = spawn(binary, [...(display ? [] : ['--headless']), '--no-remote', '--profile', profile, '--remote-debugging-port', '0', ...(virtualKey ? ['--marionette'] : [])],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1', ...(display ? { DISPLAY: display } : {}) } });
  const bidiUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const on = (d) => { buf += d; const m = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(buf); if (m) resolve(m[1]); };
    proc.stdout.on('data', on); proc.stderr.on('data', on);
    proc.on('exit', () => reject(new Error(`firefox exited: ${buf.slice(-400)}`)));
    setTimeout(() => reject(new Error(`no BiDi port: ${buf.slice(-400)}`)), 30000);
  });
  let marionette = null, authenticatorId = null, sessionUrl = `${bidiUrl}/session`;
  if (virtualKey) {
    let port = null;
    for (let i = 0; i < 100 && !port; i++) { await sleep(200); port = Number(await readFile(join(profile, 'MarionetteActivePort'), 'utf8').catch(() => '')) || null; }
    if (!port) throw new Error('Marionette did not start');
    marionette = await marionetteClient(port);
    const session = await marionette.send('WebDriver:NewSession', { webSocketUrl: true }); // flat capabilities
    sessionUrl = session.capabilities.webSocketUrl; // BiDi joins this session (no session.new)
    authenticatorId = (await marionette.send('WebAuthn:AddVirtualAuthenticator', {
      protocol: 'ctap2_1', transport: 'usb', hasResidentKey: true, hasUserVerification: true,
      isUserConsenting: true, isUserVerified: true, hasPrf: true,
    })).value;
  }
  const ws = new WebSocket(sessionUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }); });
  let seq = 0;
  const pending = new Map();
  const events = []; // BiDi events (after session.subscribe)
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'event') events.push(m);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.type === 'error' ? p.reject(new Error(`${m.error}: ${m.message}`)) : p.resolve(m.result); }
  });
  const bidi = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  /** Evaluate in a browsing context; the value travels as JSON. */
  const evalIn = async (context, expr) => {
    const r = await bidi('script.evaluate', { expression: `(async () => JSON.stringify(await (${expr})))()`, target: { context }, awaitPromise: true, userActivation: true });
    if (r.type === 'exception') throw new Error(r.exceptionDetails?.text ?? 'exception');
    const v = r.result?.value;
    return v === undefined ? undefined : JSON.parse(v);
  };
  const waitFor = async (context, expr, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const v = await evalIn(context, expr).catch(() => null); if (v) return v; }
    return null;
  };
  const contexts = async () => (await bidi('browsingContext.getTree', {})).contexts;
  const newTab = async (url) => {
    const { context } = await bidi('browsingContext.create', { type: 'tab' });
    await bidi('browsingContext.navigate', { context, url, wait: 'complete' });
    return context;
  };
  /**
   * New session + install the add-on. Firefox does not let WebDriver navigate to extension pages; VaultConnect opens
   * its settings page itself after installation, so its context is returned.
   */
  const install = async () => {
    if (!marionette) await bidi('session.new', { capabilities: {} });
    const inst = await bidi('webExtension.install', { extensionData: { type: 'path', path: ext } });
    await sleep(1500);
    let opts = null;
    for (let i = 0; i < 40 && !opts; i++) {
      opts = (await contexts()).find((c) => c.url.startsWith('moz-extension://') && c.url.includes('/src/options/options.html'))?.context ?? null;
      if (!opts) await sleep(250);
    }
    return { id: inst.extension, opts };
  };
  const close = async () => {
    ws.close();
    marionette?.close();
    proc.kill();
    await new Promise((r) => { if (proc.exitCode != null) r(); else proc.once('exit', r); setTimeout(r, 3000); });
  };
  return {
    bidi, evalIn, waitFor, contexts, newTab, install, close, events, extUrl: (p) => `moz-extension://${UUID}/${p}`,
    marionette: marionette?.send ?? null, authenticatorId,
  };
}
