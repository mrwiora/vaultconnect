// SPDX-License-Identifier: AGPL-3.0-or-later
// Live sync, the connection status shown by popup and settings, and the toolbar icon.

import { state, getAccount, getSettings, apiFor, doSync, ensureRestored } from './store.js';
import { LiveSync } from './live.js';
import { dlog } from './debug.js';

let onServerLogout = () => {};
/** auth.js registers logout() here (the server can end the session over the live connection). */
export const setServerLogoutHandler = (fn) => { onServerLogout = fn; };

// ---------- live sync ----------

let syncTimer = null;
const scheduleSync = () => {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => doSync().catch(() => {}), 300);
};

export const live = new LiveSync({
  async connectInfo() {
    const account = await getAccount();
    if (!account) throw new Error('Not set up');
    const api = await apiFor(account);
    return { base: api.base, token: await api.accessToken() };
  },
  onChange: scheduleSync,
  onReconnect: scheduleSync, // changes may have been missed while disconnected
  onLogout: () => { dlog('live', 'server ended the session (LogOut)'); Promise.resolve(onServerLogout()).catch(() => {}); },
  log: (m, d) => dlog('live', m, d),
  onState: () => broadcastConnection(),
});

export async function startLive() {
  if ((await getSettings()).liveSync && state.ring && !live.running) dlog('live', 'live sync starting');
  if ((await getSettings()).liveSync && state.ring) live.start();
}

// ---------- connection status: decided here, shown identically by popup and settings ----------
// loggedOut | off (live sync disabled) | locked (paused) | connecting | connected

export async function connectionStatus() {
  if (!(await getAccount())) return 'loggedOut';
  if (!(await getSettings()).liveSync) return 'off';
  if (!state.ring && !(await ensureRestored())) return 'locked';
  return live.connected ? 'connected' : 'connecting';
}

let lastConnection = null;
/** Push the status to open extension pages whenever it changes (no polling in the pages). */
/**
 * Tell open VaultConnect pages (popup, settings, VaultConnect windows) about a change. With none open nothing is sent:
 * nobody would listen, and Firefox reports such an undeliverable message during installation as an uncaught
 * exception ("Object { message }") although the rejection is caught here.
 */
export async function broadcast(msg) {
  try {
    const open = await chrome.runtime.getContexts?.({ contextTypes: ['TAB', 'POPUP'] });
    if (open && !open.length) return;
  } catch { /* no getContexts: just send */ }
  await chrome.runtime.sendMessage(msg).catch(() => {});
}

export async function broadcastConnection() {
  const status = await connectionStatus();
  if (status === lastConnection) return;
  lastConnection = status;
  dlog('live', `connection: ${status}`);
  await broadcast({ type: 'connectionChanged', status });
}


// ---------- toolbar icon: grey = not logged in, lock badge = locked, blue = unlocked ----------

const ICONS = {
  off: { path: { 16: '/icons/state/off-16.png', 32: '/icons/state/off-32.png' }, title: 'iconOff' },
  locked: { path: { 16: '/icons/state/locked-16.png', 32: '/icons/state/locked-32.png' }, title: 'iconLocked' },
  unlocked: { path: { 16: '/icons/16.png', 32: '/icons/32.png' }, title: 'iconUnlocked' },
};
let iconState = null;
let iconError = null;
/**
 * Always (re)apply: Chromium may reset the action icon behind our back (e.g. on extension reload). Updates run
 * one after another and each reads the state when its turn comes, so a slower, older update cannot overwrite a
 * newer one (seen: "locked" shown after logout).
 */
let iconQueue = Promise.resolve();
export function updateIcon() {
  const run = iconQueue.then(applyIcon, applyIcon);
  iconQueue = run.catch(() => {});
  return run;
}

async function applyIcon() {
  const account = await getAccount();
  const next = !account ? 'off' : state.ring ? 'unlocked' : 'locked';
  iconState = next;
  try {
    await chrome.action.setIcon({ path: ICONS[next].path });
    iconError = null;
  } catch (e) {
    iconError = e?.message ?? String(e);
    console.warn('[VaultConnect] setting the toolbar icon failed:', iconError);
  }
  const title = chrome.i18n.getMessage(ICONS[next].title, account?.email ?? '') || 'VaultConnect';
  await chrome.action.setTitle({ title }).catch((e) => console.warn('[VaultConnect] setTitle failed:', e?.message));
  // Every lock-state change passes through here: keep the connection indicator in step.
  await broadcastConnection().catch(() => {});
}

/** For the status answer and the settings page's "about" line. */
export const iconInfo = () => ({ icon: iconState, iconError });
