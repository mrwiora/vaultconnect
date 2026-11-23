// SPDX-License-Identifier: AGPL-3.0-or-later
import { API_LEVEL } from '../core/version.js';

export async function send(type, payload = {}) {
  const r = await chrome.runtime.sendMessage({ type, ...payload });
  if (!r) throw new Error('No response from background');
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

/** True if the running background worker matches this page's code version. */
export const sameVersion = (status) => status?.apiLevel === API_LEVEL;
