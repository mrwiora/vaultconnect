// Every message a page sends to the background must have a handler there (a missing one fails silently:
// sendMessage resolves with undefined). Static check over the sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const root = new URL('../src/', import.meta.url).pathname;

async function files(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await files(p));
    else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}

test('every send(type) from a page has a background handler', async () => {
  const pages = (await files(root)).filter((f) => !f.includes('/bg/') && !f.includes('/core/'));
  const sent = new Set();
  for (const f of pages) for (const m of (await readFile(f, 'utf8')).matchAll(/\bsend\('([A-Za-z]+)'/g)) sent.add(m[1]);
  const bg = (await readFile(join(root, 'bg/main.js'), 'utf8')) + (await readFile(join(root, 'bg/passkeys.js'), 'utf8'));
  const handlersBlock = bg.slice(bg.indexOf('const handlers = {'));
  const has = (name) => new RegExp(`(^|[\\s,{])(async\\s+)?${name}\\s*[(:,]|^\\s*${name},`, 'm').test(handlersBlock)
    || new RegExp(`^\\s+async ${name}\\(`, 'm').test(bg);
  const missing = [...sent].filter((n) => !has(n));
  assert.deepEqual(missing, [], `no handler for: ${missing.join(', ')}`);
  assert.ok(sent.size > 20, `found ${sent.size} message types`);
});

// Auto-lock: redraws triggered by background broadcasts must not count as user activity.
test('background-event redraws are passive', async () => {
  const main = await readFile(join(root, 'bg/main.js'), 'utf8');
  assert.match(main, /if \(!msg\.passive\) await touch\(\);/);
  for (const page of ['options/options.js', 'popup/popup.js']) {
    const src = await readFile(join(root, page), 'utf8');
    const listeners = [...src.matchAll(/chrome\.runtime\.onMessage\.addListener\(([\s\S]*?)\n?\}\);?\n/g)].map((m) => m[1]);
    assert.ok(listeners.length, page);
    for (const body of listeners) {
      for (const call of body.match(/\b(refresh|loadList|send)\([^)]*\)/g) ?? []) {
        assert.match(call, /refresh\(true\)|loadList\(false, true\)|passive: true/, `${page}: ${call}`);
      }
    }
  }
  const opts = await readFile(join(root, 'options/options.js'), 'utf8');
  assert.match(opts, /send\('structure', \{ passive \}\)/);
});
