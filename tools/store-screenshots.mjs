// Store screenshots for the Chrome Web Store and addons.mozilla.org: 1280×800 JPEG (no alpha channel).
//
// 1. Capture: a throwaway Vaultwarden (Docker, as the end-to-end tests use), a demo account with made-up logins
//    (example.* domains, no real brands), VaultConnect in headless Chromium. Raw captures go to docs/*.png.
//    Local addresses (127.0.0.1, localhost, vault.localhost) only exist in the test setup; the displayed text is
//    changed to example.* names before each capture.
// 2. Compose: each capture on a 1280×800 slide with a caption → docs/store/*.jpg.
//
// Needs Docker, openssl and Chromium (like the end-to-end tests). No dependencies.
// Usage: node tools/store-screenshots.mjs [--compose-only] [--chromium=<binary>]
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { randomBytes } from 'node:crypto';

const root = new URL('..', import.meta.url).pathname;
const docs = join(root, 'docs');
const out = join(docs, 'store');
const W = 1280, H = 800;
const args = process.argv.slice(2);
const chromium = args.find((a) => a.startsWith('--chromium='))?.split('=')[1] ?? 'chromium';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EMAIL = 'alex@example.com';
const SERVER_SHOWN = 'vault.example.org';
const pw = () => randomBytes(15).toString('base64url');
// First entry: also matches the local sign-in page (127.0.0.1) for the fill-button capture.
const DEMO_LOGINS = [
  { name: 'Example Mail', username: EMAIL, uris: ['https://mail.example.com', '127.0.0.1'], favorite: true },
  { name: 'Online Banking', username: 'alex.miller', uris: ['https://bank.example.com'] },
  { name: 'Cloud Storage', username: EMAIL, uris: ['https://cloud.example.net'] },
  { name: 'Code Hosting', username: 'alexm', uris: ['https://git.example.dev'] },
  { name: 'Company VPN', username: 'a.miller', uris: ['https://vpn.example.org'] },
  { name: 'News Portal', username: EMAIL, uris: ['https://news.example.com'] },
  { name: 'Photo Sharing', username: 'alex.photos', uris: ['https://photos.example.net'] },
  { name: 'Web Shop', username: EMAIL, uris: ['https://shop.example.org'] },
];

// Demo sign-in page (fill button) and passkey site.
const SIGN_IN = `<!doctype html><meta charset="utf-8"><title>Example Mail</title><style>
  body { margin: 0; font-family: system-ui, sans-serif; background: #f3f5f8; display: grid; place-items: center; height: 100vh; }
  .card { background: #fff; border-radius: 12px; padding: 28px 32px; width: 300px; box-shadow: 0 6px 24px rgba(0,0,0,.08); }
  h1 { font-size: 20px; margin: 0 0 18px; } label { display: block; font-size: 13px; color: #555; margin: 10px 0 4px; }
  input { width: 100%; box-sizing: border-box; height: 36px; border: 1px solid #c9ced6; border-radius: 6px; padding: 0 10px; font-size: 14px; }
  button { margin-top: 18px; width: 100%; height: 38px; border: 0; border-radius: 6px; background: #2f6fde; color: #fff; font-size: 15px; }
</style><div class="card"><h1>Sign in to Example Mail</h1><form>
  <label for="u">Email</label><input id="u" name="username" autocomplete="username">
  <label for="p">Password</label><input id="p" type="password" name="password" autocomplete="current-password">
  <button type="button">Sign in</button></form></div>`;
const RP_PAGE = '<!doctype html><meta charset="utf-8"><title>Example Shop</title><h1>Example Shop</h1>';

async function capture() {
  const { startServer, createAccount } = await import('../tests/lib/local-server.mjs');
  const { extensionCopy } = await import('../tests/lib/common.mjs');
  const { launchChromium, profileIn } = await import('../tests/lib/chromium.mjs');
  const server = await startServer({ log: (m) => console.log(m) });
  Object.assign(process.env, server.env); // Chromium trusts the throwaway certificate
  const site = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(q.url.startsWith('/rp') ? RP_PAGE : SIGN_IN); }).listen(0, '127.0.0.1');
  await new Promise((r) => site.once('listening', r));
  const port = site.address().port;
  let browser = null, copy = null;
  try {
    const acc = await createAccount(server.url, EMAIL, { seed: false });
    copy = await extensionCopy({ server: acc.server, allSites: true, prefix: 'vaultconnect-shots-' });
    browser = await launchChromium({ ext: copy.ext, profile: profileIn(copy.work), binary: chromium });
    const { cdp, open, attach, evalIn, waitFor, extId } = browser;
    if (!extId) throw new Error('extension did not load');
    const opts = await open(`chrome-extension://${extId}/src/options/options.html`);
    const msg = async (type, payload = {}) => {
      const r = await evalIn(opts, `chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`);
      if (!r?.ok) throw new Error(`${type}: ${JSON.stringify(r?.error ?? r)}`);
      return r.data;
    };
    const login = await msg('login', { server: acc.server, email: acc.email, password: acc.password });
    if (!login.ok) throw new Error(`login: ${JSON.stringify(login)}`);
    for (const l of DEMO_LOGINS) {
      await msg('save', { item: { name: l.name, username: l.username, password: pw(), uris: l.uris.map((uri) => ({ uri })), favorite: !!l.favorite } });
    }
    await msg('setSettings', { settings: { keyInFields: true, passkeys: true } });

    const shot = async (s, file) => {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' }, s.sessionId);
      await writeFile(join(docs, file), Buffer.from(data, 'base64'));
      console.log(`docs/${file}`);
    };
    const popupSized = async (s) => cdp('Emulation.setDeviceMetricsOverride', { width: 400, height: 560, deviceScaleFactor: 2, mobile: false }, s.sessionId);

    // Popup: list
    const popup = await open(`chrome-extension://${extId}/src/popup/popup.html`);
    await popupSized(popup);
    await evalIn(popup, 'location.reload()').catch(() => {});
    if (!await waitFor(popup, `document.querySelectorAll('#items li[data-id]').length >= ${DEMO_LOGINS.length}`)) throw new Error('popup list did not render');
    await sleep(400);
    await shot(popup, 'popup-list.png');

    // Popup: save prompt (state rendered directly; the popup opened as a tab is its own active tab)
    await evalIn(popup, `(() => { document.getElementById('pending').hidden = false;
      document.getElementById('pending-title').textContent = 'Save login for shop.example.org?';
      document.getElementById('pending-sub').textContent = 'as ${EMAIL}';
      document.getElementById('pending-yes').textContent = 'Save'; })()`);
    await sleep(200);
    await shot(popup, 'popup-pending.png');

    // Fill button and list in the demo sign-in page
    const pg = await open(`http://127.0.0.1:${port}/login`);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 640, height: 400, deviceScaleFactor: 2, mobile: false }, pg.sessionId);
    await cdp('Target.activateTarget', { targetId: pg.targetId });
    await sleep(600);
    const mouse = async (x, y) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, pg.sessionId); };
    const pr = await evalIn(pg, `(() => { const r = document.getElementById('p').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, h: r.height }; })()`);
    await mouse(pr.left + 20, pr.top + pr.h / 2);
    const kx = pr.right - 17, ky = pr.top + pr.h / 2;
    if (!await waitFor(pg, `document.elementFromPoint(${kx}, ${ky})?.tagName === 'VAULTCONNECT-UI'`, 5000)) throw new Error('fill button did not appear');
    await mouse(kx, ky);
    await sleep(800);
    await shot(pg, 'onpage-menu.png');

    // Passkey window
    const rp = await open(`http://localhost:${port}/rp`);
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }, rp.sessionId);
    await evalIn(rp, `navigator.credentials.create({ publicKey: { rp: { id: 'localhost', name: 'Example Shop' },
      user: { id: new Uint8Array(16), name: '${EMAIL}', displayName: 'Alex Miller' }, challenge: new Uint8Array(32),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required' } } }).catch(() => {}); true`);
    let win = null;
    for (let i = 0; i < 40 && !win; i++, await sleep(200)) {
      const t = (await cdp('Target.getTargets')).targetInfos.find((x) => x.type === 'page' && x.url.includes('/src/passkey/passkey.html'));
      if (t) win = await attach(t.targetId);
    }
    if (!win || !await waitFor(win, `!!document.getElementById('site').textContent && !document.getElementById('ok').disabled`, 8000)) throw new Error('passkey window did not open');
    await cdp('Emulation.setDeviceMetricsOverride', { width: 420, height: 440, deviceScaleFactor: 2, mobile: false }, win.sessionId);
    await evalIn(win, `document.getElementById('site').textContent = 'shop.example.org'`);
    await sleep(300);
    await shot(win, 'passkey-create.png');
    await evalIn(win, `document.getElementById('cancel').click()`).catch(() => {});

    // Locked popup with security-key unlock (the layout the popup shows when a key is registered and preferred)
    await msg('lock');
    await evalIn(popup, 'location.reload()').catch(() => {});
    if (!await waitFor(popup, `!document.getElementById('v-locked').hidden`)) throw new Error('locked view did not render');
    await evalIn(popup, `(() => { const $ = (id) => document.getElementById(id);
      $('who').replaceChildren(document.createTextNode('${EMAIL}'), document.createElement('br'), document.createTextNode('${SERVER_SHOWN}'));
      $('unlock-key').hidden = false; $('unlock-pw').before($('unlock-key'));
      $('unlock-key').classList.add('primary'); $('unlock-btn').classList.remove('primary'); $('unlock-pw').blur(); })()`);
    await sleep(300);
    await shot(popup, 'popup-locked.png');
  } finally {
    await browser?.close();
    await copy?.cleanup();
    site.close();
    await server.stop();
  }
}

// file in docs/, its display size in CSS pixels, caption
const SLIDES = [
  { name: '1-search-and-fill', file: 'popup-list.png', w: 400, h: 560,
    title: 'Find and fill logins', text: 'Search your Vaultwarden vault from the toolbar and fill with one click or a keyboard shortcut.' },
  { name: '2-save-logins', file: 'popup-pending.png', w: 400, h: 560,
    title: 'Save new logins', text: 'New and changed credentials are offered for saving right after you sign in.' },
  { name: '3-fill-in-page', file: 'onpage-menu.png', w: 640, h: 400,
    title: 'Fill inside the page', text: 'Optional: a fill button in login fields, only on sites you have a login for.' },
  { name: '4-passkeys', file: 'passkey-create.png', w: 420, h: 440,
    title: 'Passkeys in your vault', text: 'Create and use passkeys. They are stored in Bitwarden\'s format and work in your other clients.' },
  { name: '5-security-key-unlock', file: 'popup-locked.png', w: 400, h: 560,
    title: 'Unlock with a security key', text: 'Use a FIDO2 security key and its PIN instead of typing the master password.' },
];

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const slide = async (s) => `<!doctype html><meta charset="utf-8"><style>
  html, body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; }
  body { display: flex; align-items: center; gap: 72px; padding: 0 88px; box-sizing: border-box;
         background: linear-gradient(135deg, #eaf1fd 0%, #f7f9fc 60%, #ffffff 100%);
         font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1b1f24; }
  .text { flex: 1; }
  .brand { display: flex; align-items: center; gap: 12px; font-size: 22px; font-weight: 600; color: #175ddc; margin-bottom: 28px; }
  .brand img { width: 36px; height: 36px; border-radius: 9px; }
  h1 { font-size: 46px; line-height: 1.15; margin: 0 0 20px; font-weight: 700; }
  p { font-size: 22px; line-height: 1.5; margin: 0; color: #4a5260; }
  .shot { flex: none; border-radius: 14px; overflow: hidden; background: #fff;
          box-shadow: 0 24px 60px rgba(23, 50, 100, .18), 0 2px 8px rgba(23, 50, 100, .08); }
  .shot img { display: block; width: ${s.w}px; height: ${s.h}px; }
</style><body>
  <div class="text">
    <div class="brand"><img src="data:image/png;base64,${(await readFile(join(root, 'icons/128.png'))).toString('base64')}" alt="">VaultConnect</div>
    <h1>${esc(s.title)}</h1>
    <p>${esc(s.text)}</p>
  </div>
  <div class="shot"><img src="data:image/png;base64,${(await readFile(join(docs, s.file))).toString('base64')}" alt=""></div>
</body>`;

async function compose() {
  const work = await mkdtemp(join(tmpdir(), 'vaultconnect-compose-'));
  const proc = spawn(chromium, ['--headless=new', '--no-first-run', '--remote-debugging-port=0',
    `--user-data-dir=${join(work, 'profile')}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      proc.stderr.on('data', (d) => { buf += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf); if (m) resolve(m[1]); });
      proc.on('exit', () => reject(new Error(`chromium exited: ${buf.slice(-500)}`)));
    });
    const ws = new WebSocket(wsUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    });
    const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++seq; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false }, sessionId);
    await rm(out, { recursive: true, force: true });
    await mkdir(out, { recursive: true });
    for (const s of SLIDES) {
      const html = join(work, `${s.name}.html`);
      await writeFile(html, await slide(s));
      await cdp('Page.navigate', { url: `file://${html}` }, sessionId);
      await sleep(600);
      const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 92, clip: { x: 0, y: 0, width: W, height: H, scale: 1 } }, sessionId);
      await writeFile(join(out, `${s.name}.jpg`), Buffer.from(data, 'base64'));
      console.log(`docs/store/${s.name}.jpg`);
    }
    ws.close();
  } finally {
    proc.kill();
    await new Promise((r) => { if (proc.exitCode != null) r(); else proc.once('exit', r); setTimeout(r, 3000); });
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

await mkdir(docs, { recursive: true });
if (!args.includes('--compose-only')) {
  for (const f of await readdir(docs)) if (f.endsWith('.png')) await rm(join(docs, f));
  await capture();
}
await compose();
