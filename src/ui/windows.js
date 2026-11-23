// SPDX-License-Identifier: AGPL-3.0-or-later
// Every VaultConnect window in one place: which page, which size. Used by the background and by pages (needs only
// chrome.windows / chrome.action, no other module).
import { IS_FIREFOX } from '../core/env.js';

const SMALL = { width: 416, height: 600, type: 'popup' }; // the popup UI as a window
// Windows where the browser asks for a security key and its PIN: normal browser windows (tab bar, address bar),
// so the browser shows its own prompt the usual way (as on the server's web vault). In a small popup-type
// window Firefox squeezes the PIN prompt into it.
const KEY = { width: 800, height: 600, type: 'normal' };

const KINDS = {
  popup: { path: 'src/popup/popup.html?window=1', ...SMALL }, // vault UI when the toolbar popup cannot open
  // Unlocking (closes afterwards). Firefox: a normal window like the login window, and the only place it unlocks
  // (master password or security key), so its security-key and PIN prompt is visible (see popup.js init).
  unlock: { path: 'src/popup/popup.html?window=1&startup=1', ...(IS_FIREFOX ? KEY : SMALL) },
  login: { path: 'src/popup/popup.html?window=1&login=1', ...KEY }, // closes after logging in
  loginKey: { path: 'src/popup/popup.html?window=1&tfa=1', ...KEY }, // security-key step of a login
  addKey: { path: 'src/keyadd/keyadd.html', ...KEY },
  passkey: { path: 'src/passkey/passkey.html', width: 420, height: 440, type: 'popup' }, // + ?req=<id>
};

/**
 * Open a VaultConnect window. `query` is appended to the page's URL (e.g. { req: id }).
 * @returns {Promise<chrome.windows.Window>}
 */
export async function openWindow(kind, query = null) {
  const k = KINDS[kind];
  if (!k) throw new Error(`Unknown window kind: ${kind}`);
  let path = k.path;
  if (query) path += (path.includes('?') ? '&' : '?') + new URLSearchParams(query);
  // One unlock window: an open one is brought to the front instead of opening a second.
  if (kind === 'unlock') {
    const open = await chrome.runtime.getContexts?.({ contextTypes: ['TAB'], documentUrls: [chrome.runtime.getURL(path)] }).catch(() => null);
    const w = open?.find((c) => c.windowId >= 0);
    if (w) return chrome.windows.update(w.windowId, { focused: true });
  }
  return chrome.windows.create({ url: chrome.runtime.getURL(path), type: k.type, width: k.width, height: k.height, focused: true });
}

/**
 * Close this VaultConnect page: its tab (and with it the window VaultConnect opened for it), or the toolbar popup.
 * window.close() is not allowed for a tab in a normal browser window in every browser.
 */
export async function closeSelf() {
  const tab = await chrome.tabs?.getCurrent?.().catch(() => null);
  if (tab?.id != null) await chrome.tabs.remove(tab.id).catch(() => window.close());
  else window.close();
}

/** The toolbar popup if the browser lets us open it from here, otherwise the same UI as a window of `kind`. */
export async function openPopupOr(kind) {
  try {
    await chrome.action.openPopup();
    return 'popup';
  } catch {
    await openWindow(kind);
    return 'window';
  }
}
