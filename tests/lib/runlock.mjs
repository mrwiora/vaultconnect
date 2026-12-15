// SPDX-License-Identifier: AGPL-3.0-or-later
// A machine-wide lock for end-to-end suites that use a device shared by the whole computer: the software security
// key on /dev/uhid. Two test runs at the same time would each attach a virtual key, and every browser would see
// both. The lock is a file in the system's temporary directory holding the owner's process id; a lock whose
// process is gone is stale and taken over.
import { link, readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

/** Run fn while holding the lock `name`; waits (polling) while another process holds it. */
export async function withMachineLock(name, fn, { pollMs = 1000, log = () => {} } = {}) {
  const file = join(tmpdir(), `vaultconnect-e2e-${name}.lock`);
  const mine = `${file}.${process.pid}`;
  await writeFile(mine, String(process.pid)); // complete before it becomes the lock: link() is atomic
  let waited = false;
  try {
    for (;;) {
      try { await link(mine, file); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
      const pid = Number(await readFile(file, 'utf8').catch(() => '0'));
      if (pid && !alive(pid)) {
        // Stale: remove it only if it still names that process (another waiter may have taken it over already).
        if (Number(await readFile(file, 'utf8').catch(() => '0')) === pid) await unlink(file).catch(() => {});
        continue;
      }
      if (!waited) { log(`waiting for another test run (process ${pid}) to finish its ${name} suites`); waited = true; }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  } finally {
    await unlink(mine).catch(() => {});
  }
  try {
    return await fn();
  } finally {
    if (Number(await readFile(file, 'utf8').catch(() => '0')) === process.pid) await unlink(file).catch(() => {});
  }
}
