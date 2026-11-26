// A software FIDO2 security key on Linux UHID (tests/softkey, soft-fido2) for browser tests that go through the
// browser's own security-key handling, PIN dialog included. One key at a time: browsers use every key they see.
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { sleep } from './common.mjs';

const DIR = new URL('../softkey/', import.meta.url).pathname;
const BINARY = join(DIR, 'target/release/vaultconnect-softkey');

const onPath = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;

/**
 * Whether the soft key can run here; builds it on first use (cargo). Returns null when ready, otherwise the reason
 * (the suite then reports itself as skipped).
 */
export function softkeyUnavailable() {
  if (process.platform !== 'linux') return 'Linux only (UHID)';
  try { accessSync('/dev/uhid', constants.R_OK | constants.W_OK); } catch {
    return 'no access to /dev/uhid (group "uhid" or an ACL, see tests/softkey/src/main.rs)';
  }
  if (!existsSync(BINARY)) {
    if (!onPath('cargo')) return 'tests/softkey not built and cargo not found';
    const r = spawnSync('cargo', ['build', '--release', '--quiet'], { cwd: DIR, stdio: ['ignore', 'ignore', 'pipe'] });
    if (r.status !== 0) return `building tests/softkey failed: ${String(r.stderr).trim().split('\n').slice(-3).join(' ')}`;
  }
  return null;
}

/**
 * Starts the key. pin: the key's PIN (none: no PIN set). Returns { events, waitFor(pattern, ms, from), mark(),
 * count(pattern, from), stop() }; events are the key's log lines ("ctap clientPin/getPINRetries -> status 0x00", …).
 */
export async function startSoftkey({ pin = null, makeCredUvNotRqd = false } = {}) {
  const args = [];
  if (pin) args.push('--pin-sha256', createHash('sha256').update(pin).digest('hex'));
  if (makeCredUvNotRqd) args.push('--make-cred-uv-not-rqd');
  const proc = spawn(BINARY, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  const events = [];
  const wire = []; // SOFTKEY_DEBUG=1: hex of every request and response, kept apart from the events
  let buf = '';
  proc.stderr.on('data', (d) => {
    buf += d;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const l of lines.map((x) => x.replace(/^softkey: /, ''))) (/^(request|response) /.test(l) ? wire : events).push(l);
  });
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => { if (String(d).includes('ready')) resolve(); });
    proc.on('exit', (code) => reject(new Error(`softkey exited (${code}): ${events.slice(-3).join(' | ')}`)));
  });
  await sleep(500); // udev sets up /dev/hidraw* (and its ACL) for the new device
  const count = (pattern, from = 0) => events.slice(from).filter((e) => pattern.test(e)).length;
  return {
    events,
    wire,
    /** Index for counting only later events. */
    mark: () => events.length,
    count,
    /** Waits until an event after `from` matches; true when it came within ms. */
    waitFor: async (pattern, ms = 15000, from = 0) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (count(pattern, from)) return true;
      return false;
    },
    /**
     * Waits until the browser shows its PIN dialog: the latest event after `from` matches `pattern` (default: the
     * last request before a PIN dialog — getInfo in Firefox, getPINRetries in Chrome, or a "PIN invalid" answer)
     * and the key then stays idle (the browser waits for the user). True when that happened within ms.
     */
    waitForPinPrompt: async (from = 0, ms = 20000, pattern = /ctap getInfo|getPINRetries|status 0x31/) => {
      let last = -1, since = 0;
      for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
        if (events.length !== last) { last = events.length; since = Date.now(); continue; }
        if (last > from && pattern.test(events[last - 1]) && Date.now() - since >= 800) return true;
      }
      return false;
    },
    stop: async () => {
      proc.stdin.end(); // the key exits when stdin closes, which removes the device
      await new Promise((r) => { if (proc.exitCode != null) r(); else proc.once('exit', r); setTimeout(() => { proc.kill(); r(); }, 3000); });
    },
  };
}
