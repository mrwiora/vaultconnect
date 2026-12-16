// SPDX-License-Identifier: AGPL-3.0-or-later
// The machine-wide lock for the security-key suites: one holder at a time across processes, stale locks taken over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lib = new URL('./lib/runlock.mjs', import.meta.url).href;
const name = `unit-${process.pid}-${Date.now()}`;
const file = join(tmpdir(), `vaultconnect-e2e-${name}.lock`);

/** A child process that holds the lock for `ms` and prints when it got and released it. */
function holder(ms) {
  const code = `const { withMachineLock } = await import(${JSON.stringify(lib)});
    await withMachineLock(${JSON.stringify(name)}, async () => { console.log('got ' + Date.now()); await new Promise((r) => setTimeout(r, ${ms})); console.log('done ' + Date.now()); }, { pollMs: 50 });`;
  const p = spawn(process.execPath, ['--input-type=module', '-e', code]);
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  return new Promise((resolve) => p.on('exit', () => resolve(Object.fromEntries(out.trim().split('\n').map((l) => l.split(' ')).map(([k, v]) => [k, Number(v)])))));
}

test('two processes never hold the lock at the same time', async () => {
  const [a, b] = await Promise.all([holder(400), holder(400)]);
  const [first, second] = a.got < b.got ? [a, b] : [b, a];
  assert.ok(second.got >= first.done, JSON.stringify({ a, b }));
  await assert.rejects(access(file), 'the lock file is removed afterwards');
});

test('a lock left by a process that is gone is taken over', async () => {
  await writeFile(file, '999999999'); // no such process
  const { withMachineLock } = await import(lib);
  let ran = false;
  await withMachineLock(name, async () => { ran = true; assert.equal(await readFile(file, 'utf8'), String(process.pid)); }, { pollMs: 50 });
  assert.ok(ran);
  await assert.rejects(access(file));
});
