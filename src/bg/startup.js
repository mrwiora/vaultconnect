// SPDX-License-Identifier: AGPL-3.0-or-later
// Optional unlock prompt when the browser starts.

import { openWindow } from '../ui/windows.js';
import { IS_FIREFOX } from '../core/env.js';
import { session, getAccount, getSettings, ensureRestored } from './store.js';
import { dlog } from './debug.js';

/**
 * Optional: ask to unlock when a browser session starts. storage.session is empty at every browser start
 * (and after an extension reload), so a marker there detects a new session in both browsers, independent of
 * runtime.onStartup (not sent when the extension counts as freshly loaded). Worker restarts keep the marker.
 */
export async function promptUnlockOnStartup() {
  if ((await session.get('sessionStarted')).sessionStarted) return;
  await session.set({ sessionStarted: Date.now() });
  if (!(await getSettings()).unlockOnStartup || !(await getAccount()) || (await ensureRestored())) return;
  for (let i = 0; i < 40; i++) {
    const w = await chrome.windows.getLastFocused().catch(() => null);
    if (w?.type === 'normal') break;
    await new Promise((r) => setTimeout(r, 250));
  }
  try {
    // Firefox unlocks only in the unlock window (a normal window, see popup.js)
    if (IS_FIREFOX) throw new Error('unlock window');
    await chrome.action.openPopup();
    dlog('lock', 'startup: unlock popup opened');
  } catch {
    // Firefox (and Chrome without a focused window) only open the popup after a click.
    await openWindow('unlock');
    dlog('lock', 'startup: unlock window opened');
  }
}
