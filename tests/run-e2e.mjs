// Runs the end-to-end suites and prints a summary. Full output of every suite goes to a log file.
//
// Default: a throwaway Vaultwarden in Docker (tests/lib/local-server.mjs, https://vault.localhost) with a fresh
// account per suite, so the suites are independent and run in parallel (--jobs=N at a time, default 4).
// Several runs may run at the same time (other checkouts, other branches): each has its own container, port,
// certificates, accounts and temporary folders; the security-key suites take a lock shared by the computer.
//
// --remote: against an existing server (VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL, VAULTCONNECT_PASSWORD from the environment or
// from the git-ignored .local/remote.env, template tests/remote.env.example), one suite after the
// other, with pauses that keep the logins under the server's rate limit (each suite also retries a login
// that hits it, tests/lib/ratelimit.mjs).
//
// Usage: node tests/run-e2e.mjs [suite …] [--jobs=4]
//        node tests/run-e2e.mjs --remote [suite …] [--pause=60]
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, createAccount } from './lib/local-server.mjs';
import { localEnv, LOCAL_ENV } from './lib/common.mjs';
import { withMachineLock } from './lib/runlock.mjs';

// Longest first, so the parallel run ends early.
// Suites with the software security key (tests/softkey) run one after the other at the end: browsers use every key
// they see, so two at once would answer each other's requests. They skip themselves where the key cannot run.
const EXCLUSIVE = ['softkey', 'softkey-firefox'];
const ALL = ['chromium', 'firefox', 'managed-firefox', 'startup', 'keyunlock-firefox', 'webauthn', 'webauthn-firefox', 'passkey', 'passkey-firefox', 'keyunlock', 'reprompt', 'reprompt-firefox', 'passwords-firefox', 'organize', 'organize-firefox', ...EXCLUSIVE];
const args = process.argv.slice(2);
const remote = args.includes('--remote');
const jobs = Math.max(1, Number(args.find((a) => a.startsWith('--jobs='))?.split('=')[1] ?? 4));
const pause = Number(args.find((a) => a.startsWith('--pause='))?.split('=')[1] ?? 60); // remote: 1 login/min refill
const picked = args.filter((a) => !a.startsWith('--'));
const unknown = picked.filter((s) => !ALL.includes(s));
if (unknown.length) { console.error(`Unknown suite(s): ${unknown.join(', ')}. Known: ${ALL.join(', ')}`); process.exit(2); }
const wanted = (s) => !picked.length || picked.includes(s);
if (remote) {
  for (const [k, v] of Object.entries(localEnv())) process.env[k] ??= v; // the environment wins
  for (const v of ['VAULTCONNECT_SERVER', 'VAULTCONNECT_EMAIL', 'VAULTCONNECT_PASSWORD']) {
    if (!process.env[v]) { console.error(`--remote: set VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL, VAULTCONNECT_PASSWORD (environment or ${LOCAL_ENV})`); process.exit(2); }
  }
}
const root = new URL('..', import.meta.url).pathname;
const logs = await mkdtemp(join(tmpdir(), 'vaultconnect-e2e-logs-'));

const SUITE_TIMEOUT_S = 300; // a hanging suite is stopped and counted as failed, the run goes on

function exec(file, logFile, env = process.env, timeoutS = 0) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { cwd: root, env });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = timeoutS && setTimeout(() => { out += `\nFAIL suite stopped after ${timeoutS} s (hanging)\n`; child.kill('SIGTERM'); }, timeoutS * 1000);
    child.on('exit', async (code) => { clearTimeout(timer); await writeFile(logFile, out); resolve({ code, out }); });
  });
}

const results = [];
async function runSuite(name, env, label = '') {
  const started = Date.now();
  const { code, out } = await exec(join(root, `tests/e2e-${name}.mjs`), join(logs, `${name}.log`), env, SUITE_TIMEOUT_S);
  const fails = out.split('\n').filter((l) => l.startsWith('FAIL'));
  const skipped = /^skipped: /.test(out.trim().split('\n').at(-1) ?? '');
  const waits = (out.match(/server rate limit on/g) ?? []).length;
  const ok = code === 0 && fails.length === 0;
  results.push({ name, ok, skipped });
  const time = `${Math.round((Date.now() - started) / 1000)} s${waits ? `, ${waits} rate-limit wait(s)` : ''}`;
  console.log(`${label}${name.padEnd(18)} ${skipped ? 'skip' : ok ? 'ok  ' : 'FAIL'}  ${out.trim().split('\n').at(-1)}  (${time})`);
  for (const f of fails.slice(0, 5)) console.log(`    ${f.slice(0, 180)}`);
}

const t0 = Date.now();
let server = null;
if (remote) {
  for (const [i, name] of ALL.filter(wanted).entries()) {
    if (i > 0 && pause > 0) await new Promise((r) => setTimeout(r, pause * 1000));
    if (EXCLUSIVE.includes(name)) await withMachineLock('softkey', () => runSuite(name, process.env), { log: (m) => console.log(m) });
    else await runSuite(name, process.env);
  }
} else {
  server = await startServer({ log: (m) => console.log(m) });
  const stop = () => server?.stop();
  process.once('SIGINT', async () => { await stop(); process.exit(130); });
  try {
    const queue = ALL.filter(wanted).filter((s) => !EXCLUSIVE.includes(s));
    const run = async (name) => {
      const acc = await createAccount(server.url, `${name}-${Date.now()}@example.test`);
      await runSuite(name, { ...process.env, ...server.env, VAULTCONNECT_SERVER: acc.server, VAULTCONNECT_EMAIL: acc.email, VAULTCONNECT_PASSWORD: acc.password });
    };
    const worker = async () => { for (let name; (name = queue.shift());) await run(name); };
    await Promise.all(Array.from({ length: jobs }, worker));
    // The security-key suites share /dev/uhid with every other test run on this computer: one run at a time.
    const exclusive = EXCLUSIVE.filter(wanted);
    if (exclusive.length) {
      await withMachineLock('softkey', async () => { for (const name of exclusive) await run(name); }, { log: (m) => console.log(m) });
    }
  } finally {
    await stop();
  }
}
const failed = results.filter((r) => !r.ok).map((r) => r.name);
const skippedNames = results.filter((r) => r.skipped).map((r) => r.name);
const ran = results.length - skippedNames.length;
const secs = Math.round((Date.now() - t0) / 1000);
console.log(`\n${ran - failed.length}/${ran} suites passed in ${secs < 120 ? `${secs} s` : `${Math.round(secs / 60)} min`}${failed.length ? ` — failed: ${failed.join(', ')}` : ''}${skippedNames.length ? ` (skipped: ${skippedNames.join(', ')})` : ''}`);
console.log(`Logs: ${logs}`);
process.exit(failed.length ? 1 : 0);
