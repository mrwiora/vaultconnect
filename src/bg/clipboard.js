// SPDX-License-Identifier: AGPL-3.0-or-later
// Clearing the clipboard after a manual copy (Chrome: offscreen document; Firefox: the background page).

import { getSettings } from './store.js';
import { dlog } from './debug.js';

let clipTimer = null;
export async function clearClipboardHere() {
  clearTimeout(clipTimer);
  await chrome.alarms.clear('clipboard-clear');
  try {
    await navigator.clipboard.writeText('');
    dlog('msg', 'clipboard cleared');
  } catch (e) {
    dlog('msg', 'clearing the clipboard failed', { error: e?.message });
  }
}

export async function scheduleClipboardClear() {
  const { clipboardSeconds } = await getSettings();
  if (!clipboardSeconds) return;
  dlog('msg', 'clipboard will be cleared', { inSeconds: clipboardSeconds });
  if (!chrome.offscreen) {
    // Firefox: the background is a page and may write to the clipboard (clipboardWrite). A timer does
    // the job; an alarm is the backup in case Firefox suspends the background page in between.
    clearTimeout(clipTimer);
    clipTimer = setTimeout(clearClipboardHere, clipboardSeconds * 1000);
    await chrome.alarms.create('clipboard-clear', { when: Date.now() + clipboardSeconds * 1000 });
    return;
  }
  const url = chrome.runtime.getURL('src/offscreen/clipboard.html');
  const exists = (await chrome.runtime.getContexts?.({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] }))?.length;
  if (!exists) {
    await chrome.offscreen.createDocument({ url, reasons: ['CLIPBOARD'], justification: 'Clear a copied password from the clipboard after a delay' });
  }
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'clearAfter', ms: clipboardSeconds * 1000 });
}
