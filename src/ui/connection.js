// SPDX-License-Identifier: AGPL-3.0-or-later
// Live-sync indicator, identical in popup and settings. The background decides the status and pushes
// every change ("connectionChanged"); pages only render it.
import { t } from './i18n.js';
import { send } from './msg.js';

const TEXT = {
  connected: 'liveConnected', connecting: 'liveConnecting', locked: 'livePausedLocked', off: 'liveOff', loggedOut: 'liveNotLoggedIn',
};

/** Just the dot; the text is shown on hover (title) and read by screen readers (aria-label). */
export function renderConnection(el, status) {
  const text = t(TEXT[status] ?? 'liveNotLoggedIn');
  const dot = document.createElement('span');
  dot.className = 'conn-dot';
  el.classList.add('conn');
  el.classList.toggle('on', status === 'connected');
  el.dataset.status = status;
  el.title = text;
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', text);
  el.replaceChildren(dot);
}

/** Show the current status in `el` and follow every change pushed by the background. */
export function watchConnection(el) {
  send('connection').then((s) => renderConnection(el, s), () => {});
  chrome.runtime.onMessage.addListener((m) => { if (m?.type === 'connectionChanged') renderConnection(el, m.status); });
}
