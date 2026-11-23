// Vaultwarden limits login attempts per IP (default: a burst of about 10, refilled 1 per minute). The end-to-end
// suites log in several times each, so back-to-back runs can hit "Too many login requests". These helpers wait
// and retry instead of failing; together with tests/run-e2e.mjs (pauses between suites) runs stay under the limit.

export const RATE_LIMITED = /too many (login )?requests|\b429\b/i;
const WAITS_S = [20, 40, 60, 60, 60]; // up to about 4 minutes in total

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Text of a failed attempt: a thrown error, or an { ok: false, error } answer from the extension. */
function failureText(result, error) {
  if (error) return error.message ?? String(error);
  if (result && result.ok === false) return String(result.error ?? '');
  return '';
}

/**
 * Run a login attempt; if the server answers with its rate limit, wait and try again.
 * @param {() => Promise<any>} attempt  e.g. () => api.login(…) or () => msg('login', …)
 */
export async function retryLogin(attempt, label = 'login', waits = WAITS_S) {
  for (let i = 0; ; i++) {
    let result, error;
    try { result = await attempt(); } catch (e) { error = e; }
    const text = failureText(result, error);
    if (!RATE_LIMITED.test(text) || i >= waits.length) {
      if (error) throw error;
      return result;
    }
    console.log(`  (server rate limit on ${label}: waiting ${waits[i]} s, then retrying)`);
    await sleep(waits[i] * 1000);
  }
}

/**
 * For logins through VaultConnect's UI: after submitting, `readError()` returns the page's error text. If it is the
 * rate limit, wait and call `resubmit()` again. Returns when `isDone()` is true or the error is something else.
 */
export async function retryUiLogin({ readError, isDone, resubmit, label = 'login (UI)', timeoutMs = 20000 }) {
  for (let i = 0; ; i++) {
    const end = Date.now() + timeoutMs;
    let err = '';
    while (Date.now() < end) {
      if (await isDone().catch(() => false)) return true;
      err = await readError().catch(() => '');
      if (err) break;
      await sleep(250);
    }
    if (!RATE_LIMITED.test(err) || i >= WAITS_S.length) return isDone().catch(() => false);
    console.log(`  (server rate limit on ${label}: waiting ${WAITS_S[i]} s, then retrying)`);
    await sleep(WAITS_S[i] * 1000);
    await resubmit();
  }
}
