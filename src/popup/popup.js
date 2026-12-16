// SPDX-License-Identifier: AGPL-3.0-or-later
import { closeSelf, openWindow } from '../ui/windows.js';
import { IS_FIREFOX } from '../core/env.js';
import { t, applyI18n } from '../ui/i18n.js';
import { applyIcons, icon } from '../ui/icons.js';
import { send, sameVersion } from '../ui/msg.js';
import { bindForm, takePassword } from '../ui/form.js';
import { generatePassword, normalizeGenerator } from '../core/generator.js';
import { unlockWithKey, keyErrorText } from '../ui/hwkey.js';
import { withReprompt } from '../ui/reprompt.js';
import { watchConnection } from '../ui/connection.js';
import { initLogin, showLogin, showSecondFactor } from './login.js';
import { normalizePlacement, placementRows, choosePlacement } from '../ui/placement.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const inWindow = params.has('window');
if (inWindow) document.documentElement.classList.add('in-window');
const views = ['v-update', 'v-setup', 'v-login', 'v-locked', 'v-list', 'v-item'];
const show = (id) => {
  views.forEach((v) => { $(v).hidden = v !== id; });
  $('footer').hidden = !(id === 'v-list' || id === 'v-item');
};

let items = [];
let struct = { folders: [], orgs: [] };
let visible = [];
let sel = null; // index into `visible`; null = choose a default on next render, -1 = nothing selected
let typedEarly = ''; // keystrokes typed before the list was ready
let pendingFill = null;
let editing = null; // null = add, else item details
let placement = null; // where a new item goes: owner, collections, folder (default: the settings' "New items")
let fromPending = false; // the add form was opened from the save prompt: that entry's token, else false
let filterValue = sessionStorage.getItem('filter') ?? 'all';

applyI18n();
applyIcons();
watchConnection($('conn'));
init();

async function init() {
  const st = await send('status');
  if (!sameVersion(st)) return show('v-update');
  if (!st.configured) {
    // Security-key window for a login started in the popup: only the key step is left.
    if (params.has('tfa')) {
      const info = await send('pendingSecondFactor').catch(() => null);
      if (info) {
        show('v-login');
        showSecondFactor(info, async () => { closeSelf(); });
        return;
      }
    }
    // Server and email were chosen in the settings page: log in here (master password, two-factor).
    const pending = await send('pendingLogin').catch(() => null);
    if (!pending) return show('v-setup');
    show('v-login');
    showLogin(pending, async () => {
      if (params.has('login')) { closeSelf(); return; }
      await loadList();
    }, { inWindow });
    return;
  }
  if (!st.unlocked) {
    // Firefox unlocks only in a normal browser window (the unlock window): in the toolbar popup or a small window
    // the user would not see Firefox's security-key and PIN prompt.
    if (IS_FIREFOX && !(await inNormalWindow())) { await openWindow('unlock'); closeSelf(); return; }
    $('who').replaceChildren(document.createTextNode(st.email), document.createElement('br'), document.createTextNode(new URL(st.server).host));
    show('v-locked');
    $('unlock-key').hidden = !st.keyUnlock;
    const preferKey = st.keyUnlock && st.preferKeyUnlock !== false;
    if (preferKey) {
      // Security key first (asked right away), master password below as the alternative.
      $('unlock-pw').before($('unlock-key'));
      $('unlock-key').classList.add('primary');
      $('unlock-btn').classList.remove('primary');
    }
    if (preferKey) keyUnlock();
    else $('unlock-pw').focus();
    return;
  }
  await loadList();
  if (st.v2) status(t('v2Warning'), true);
  if (!(await runIntent())) await restoreDraft();
}

/** This page is a tab of a normal browser window (not the toolbar popup, not a popup-type window). */
async function inNormalWindow() {
  const tab = await chrome.tabs?.getCurrent?.().catch(() => null);
  if (!tab) return false;
  return (await chrome.windows.get(tab.windowId).catch(() => null))?.type === 'normal';
}

/** The unlock window: if VaultConnect was opened for something (shortcut, on-page key), do it here; else close. */
async function afterUnlockInWindow() {
  await loadList();
  if (!(await runIntent())) closeSelf();
}

/** Alt+Shift+K (and similar shortcuts) open the popup with an intent, e.g. "add a login". True if there was one. */
async function runIntent() {
  const r = await send('takeIntent').catch(() => null);
  // Shortcut or on-page key on an item that asks for the master password again: ask here, then fill.
  if (r?.intent === 'fill' && r.id) { await doFill(r.id, false, undefined, r.tabId); return true; }
  if (r?.intent !== 'add') return false;
  typedEarly = '';
  // Prefill from the page the shortcut was pressed on (also correct when opened as a separate window).
  let draft = null;
  try {
    const u = new URL(r.pageUrl ?? '');
    if (/^https?:$/.test(u.protocol)) draft = { name: u.hostname.replace(/^www\./, ''), uris: [{ uri: u.origin, match: null }] };
  } catch { /* no page */ }
  await openItem(null, draft);
  return true;
}

// Live updates from the background (sync after a server notification, or after our own save).
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'vaultChanged') return;
  // passive: a background event, not the user, so the auto-lock timer keeps running
  if (!$('v-list').hidden) loadList(false, true).catch(() => {});
  else if (!$('v-item').hidden) send('list', { passive: true }).then((r) => { items = r.items; struct = r.structure ?? struct; }).catch(() => {});
});

const openSettings = () => { chrome.runtime.openOptionsPage(); closeSelf(); };
$('open-settings').onclick = openSettings;
$('reload-ext').onclick = () => chrome.runtime.reload();
$('settings').onclick = openSettings;
$('settings-2').onclick = openSettings;
$('settings-3').onclick = openSettings;
$('lg-change').onclick = openSettings;
initLogin();

// ---------- unlock ----------

bindForm($('v-locked'), async () => {
  const password = takePassword($('unlock-pw'));
  if (!password) { $('unlock-pw').focus(); return; }
  $('unlock-btn').disabled = true;
  $('unlock-btn').textContent = t('unlocking');
  $('unlock-err').textContent = '';
  try {
    await send('unlock', { password });
    if (params.has('startup')) { await afterUnlockInWindow(); return; }
    await loadList();
    await runIntent();
  } catch (e) {
    $('unlock-err').textContent = e.message;
    $('unlock-pw').focus();
  } finally {
    $('unlock-btn').disabled = false;
    $('unlock-btn').textContent = t('unlock');
  }
});

// Unlocking with a security key runs right here: VaultConnect asks the key itself (its own credential), which works
// in the toolbar popup. (Only a login's second factor needs the server's page, which runs in a window.)
async function keyUnlock() {
  $('unlock-err').textContent = '';
  $('unlock-key').disabled = true;
  try {
    await unlockWithKey((text) => { $('unlock-status').textContent = text; });
    if (params.has('startup')) { await afterUnlockInWindow(); return; }
    await loadList();
    await runIntent();
  } catch (e) {
    $('unlock-err').textContent = keyErrorText(e);
  } finally {
    $('unlock-key').disabled = false;
  }
}
$('unlock-key').onclick = () => keyUnlock();

// Locked and the master password (or key) is not at hand: log out instead, then log in again from the settings.
// Removes this browser's copy of the vault and its unlock keys, so the first click only asks.
$('locked-logout').onclick = async () => {
  const b = $('locked-logout');
  if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = t('logOutLockedConfirm'); return; }
  delete b.dataset.armed;
  b.textContent = t('logOut');
  await send('logout');
  await init(); // not logged in any more: offers the settings page to log in again
};

// ---------- list ----------

$('lock').onclick = async () => { await send('lock'); closeSelf(); };
$('sync').onclick = async () => {
  try {
    const r = await send('sync');
    status(t('synced', r.items));
    await loadList(false);
  } catch (e) { status(e.message, true); }
};

async function loadList(focus = true, passive = false) {
  const r = await send('list', { passive });
  items = r.items;
  struct = r.structure ?? { folders: [], orgs: [] };
  buildFilter();
  show('v-list');
  render();
  if (r.failures) status(t('decryptFailures', r.failures), true);
  if (focus) {
    const q = $('q');
    q.focus();
    if (typedEarly) { q.value += typedEarly; typedEarly = ''; sel = null; render(); }
  }
  renderPending().catch(() => {});
}

// ---------- save prompt (toolbar +) ----------

async function renderPending() {
  const p = await send('pending');
  const box = $('pending');
  box.hidden = !p || p.kind === 'unknown';
  if (box.hidden) return;
  if (p.kind === 'update') {
    $('pending-title').textContent = t('pendingUpdateTitle', p.name ?? p.host);
    $('pending-yes').textContent = t('updatePassword');
  } else {
    $('pending-title').textContent = t('pendingAddTitle', p.host);
    $('pending-yes').textContent = t('save');
  }
  $('pending-sub').textContent = p.username ? t('pendingAs', p.username) : '';
  $('pending-yes').onclick = async () => {
    try {
      if (p.kind === 'update') {
        await send('pendingUpdate', { token: p.token });
        status(t('passwordUpdated'));
        await loadList(false);
      } else {
        const draft = await send('pendingDraft', { token: p.token });
        fromPending = p.token;
        await openItem(null, draft);
      }
    } catch (e) { status(e.message, true); }
  };
  $('pending-no').onclick = async () => { await send('pendingDismiss', { token: p.token }); box.hidden = true; };
}

function buildFilter() {
  const f = $('filter');
  const opts = [new Option(t('filterAll'), 'all'), new Option(t('filterFavorites'), 'fav'), new Option(t('filterPersonal'), 'personal')];
  f.replaceChildren(...opts);
  if (struct.folders.length) {
    const g = document.createElement('optgroup');
    g.label = t('filterFolders');
    g.append(...struct.folders.map((x) => new Option(x.name, `folder:${x.id}`)), new Option(t('filterNoFolder'), 'folder:'));
    f.append(g);
  }
  for (const o of struct.orgs) {
    const g = document.createElement('optgroup');
    g.label = o.name;
    g.append(new Option(t('filterAllOrg', o.name), `org:${o.id}`), ...o.collections.map((c) => new Option(c.name, `col:${c.id}`)));
    f.append(g);
  }
  f.value = [...f.options].some((o) => o.value === filterValue) ? filterValue : 'all';
  filterValue = f.value;
}

$('filter').onchange = () => {
  filterValue = $('filter').value;
  sessionStorage.setItem('filter', filterValue);
  sel = null;
  render();
  $('q').focus();
};

function inFilter(i) {
  const [kind, id] = filterValue.split(':');
  switch (kind) {
    case 'fav': return i.favorite;
    case 'personal': return !i.organizationId;
    case 'folder': return (i.folderId ?? '') === id;
    case 'org': return i.organizationId === id;
    case 'col': return i.collectionIds.includes(id);
    default: return true;
  }
}

function render() {
  const q = $('q').value.trim().toLowerCase();
  // Searching always covers the whole vault; the filter applies when the search box is empty.
  const filtered = q ? items.filter((i) => `${i.name} ${i.host} ${i.orgName ?? ''}`.toLowerCase().includes(q)) : items.filter(inFilter);
  const site = filtered.filter((i) => i.match).sort((a, b) => Number(b.favorite) - Number(a.favorite));
  const rest = filtered.filter((i) => !i.match);
  visible = [...site, ...rest];
  // Preselect only with a reason: logins for this site, or a search term (Enter takes the first hit).
  if (sel === null) sel = site.length || q ? 0 : -1;
  sel = Math.min(sel, visible.length - 1);

  const ul = $('items');
  ul.replaceChildren();
  const section = (text) => { const li = document.createElement('li'); li.className = 'section'; li.textContent = text; ul.append(li); };
  $('count').textContent = String(filtered.length);
  if (!visible.length) {
    const li = document.createElement('li'); li.className = 'empty'; li.textContent = t(q ? 'noItems' : 'noItemsHere'); ul.append(li);
    return;
  }
  if (site.length) section(t('thisSite'));
  site.forEach((it) => ul.append(row(it)));
  if (rest.length && site.length) section(t('allItems'));
  rest.forEach((it) => ul.append(row(it)));
  highlight();
}

function row(it) {
  const li = $('row').content.firstElementChild.cloneNode(true);
  applyI18n(li);
  applyIcons(li);
  const name = li.querySelector('.name');
  if (it.favorite) name.insertAdjacentHTML('afterbegin', `${icon('star', 12)} `);
  if (it.reprompt) name.insertAdjacentHTML('afterbegin', `<span title="${t('repromptBadge')}">${icon('lock', 12)}</span> `);
  name.append(document.createTextNode(it.name ?? ''));
  li.querySelector('.host').textContent = [it.host, it.orgName].filter(Boolean).join(', ');
  li.dataset.id = it.id;
  li.classList.toggle('match', !!it.match);
  li.querySelector('.a-totp').hidden = !it.hasTotp;
  li.querySelector('.a-pw').hidden = it.hidePasswords;
  li.querySelector('.a-user').onclick = (e) => { e.stopPropagation(); copy(it.id, 'username'); };
  li.querySelector('.a-pw').onclick = (e) => { e.stopPropagation(); copy(it.id, 'password'); };
  li.querySelector('.a-totp').onclick = (e) => { e.stopPropagation(); copy(it.id, 'totp'); };
  li.querySelector('.a-edit').onclick = (e) => { e.stopPropagation(); openItem(it.id); };
  li.querySelector('.a-fill').onclick = (e) => { e.stopPropagation(); fill(it.id); };
  li.onclick = () => fill(it.id);
  return li;
}

function highlight() {
  const rows = [...$('items').querySelectorAll('li[data-id]')];
  rows.forEach((r, i) => r.classList.toggle('sel', i === sel));
  rows[sel]?.scrollIntoView({ block: 'nearest' });
}

$('q').addEventListener('input', () => { sel = null; render(); });
// Type to search: letters typed while the popup is loading are kept, and typing outside a text field
// goes to the search box.
const isTypingKey = (e) => e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
const inTextField = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
document.addEventListener('keydown', (e) => {
  if (!isTypingKey(e) || inTextField()) return;
  if (views.every((v) => $(v).hidden)) { typedEarly += e.key; e.preventDefault(); return; } // still loading
  if (!$('v-list').hidden) { $('q').focus(); } // the character then lands in the search box
}, true);

document.addEventListener('keydown', (e) => {
  // Alt+N: new login (works inside the popup regardless of browser-wide shortcuts)
  if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyN' && !$('v-list').hidden) { e.preventDefault(); openItem(null); return; }
  if (!$('v-item').hidden && e.key === 'Escape') { e.preventDefault(); backToList(); return; }
  if ($('v-list').hidden) return;
  if (e.key === 'Enter' && ['BUTTON', 'SELECT'].includes(document.activeElement?.tagName)) return;
  const cur = sel >= 0 ? visible[sel] : undefined;
  if (e.key === 'ArrowDown') { sel = Math.min((sel ?? -1) + 1, visible.length - 1); highlight(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { sel = sel > 0 ? sel - 1 : sel; highlight(); e.preventDefault(); }
  else if (e.key === 'Enter' && cur) { e.preventDefault(); pendingFill ? doFill(pendingFill.id, pendingFill.target, pendingFill.grant, pendingFill.tabId) : fill(cur.id); }
  else if (e.key === 'Escape' && pendingFill) { e.preventDefault(); hideConfirm(); }
  else if ((e.ctrlKey || e.metaKey) && cur) {
    const q = $('q');
    const hasSelection = document.activeElement === q && q.selectionStart !== q.selectionEnd;
    if (e.key === 'c' && !hasSelection) { e.preventDefault(); copy(cur.id, 'password'); }
    if (e.key === 'u') { e.preventDefault(); copy(cur.id, 'username'); }
    if (e.key === 'e') { e.preventDefault(); openItem(cur.id); }
  }
});

/** The list entry for an item (name, reprompt flag), for confirmations. */
const itemOf = (id) => items.find((x) => x.id === id) ?? { id };

async function copy(id, field) {
  try {
    const get = (grant) => send('secret', { id, field, grant });
    const r = field === 'username' ? await get() : await withReprompt(itemOf(id), 'copy', get);
    if (!r) return; // confirmation cancelled
    if (!r.value) return status(t('nothingToCopy'), true);
    await navigator.clipboard.writeText(r.value);
    const s = await send('getSettings');
    if (field === 'username' || !s.clipboardSeconds) status(t('copied'));
    else { status(t('copiedClears', s.clipboardSeconds)); await send('copied'); }
  } catch (e) { status(e.message, true); }
}

function fill(id) { return doFill(id, false); }

/** grant: a confirmation already given for this fill (kept across the "Fill anyway?" question). */
async function doFill(id, confirmed, grant, tabId = null) {
  hideConfirm();
  try {
    const run = (g) => send('fill', { id, confirmed, grant: g, tabId }).then((r) => ({ r, g }));
    const res = grant ? await run(grant) : await withReprompt(itemOf(id), 'fill', run);
    if (!res) return; // confirmation cancelled
    const { r, g } = res;
    if (r.confirm) {
      pendingFill = { id, target: { tabId: r.tabId, origin: r.origin }, grant: g, tabId }; // the OK counts only for this page
      $('confirm-text').textContent = t({ insecure: 'confirmInsecure', pattern: 'confirmPattern' }[r.confirm] ?? 'confirmMismatch', r.host);
      $('confirm').hidden = false;
      $('confirm-yes').focus();
      return;
    }
    closeSelf();
  } catch (e) { status(e.message, true); }
}

function hideConfirm() { pendingFill = null; $('confirm').hidden = true; }
$('confirm-yes').onclick = () => pendingFill && doFill(pendingFill.id, pendingFill.target, pendingFill.grant, pendingFill.tabId);
$('confirm-no').onclick = () => { hideConfirm(); $('q').focus(); };

// ---------- add / edit ----------

function uriRow(value = '', match = null) {
  const div = $('uri-row').content.firstElementChild.cloneNode(true);
  applyI18n(div);
  applyIcons(div);
  const input = div.querySelector('input');
  input.value = value;
  div.dataset.match = match ?? '';
  div.querySelector('button').onclick = () => { div.remove(); if (!$('f-uris').children.length) $('f-uris').append(uriRow()); };
  return div;
}

// ---------- passkeys of the item: details; marked ones are deleted with Save ----------

let passkeysMarked = new Set();

function passkeyMeta(p) {
  const created = p.creationDate && !Number.isNaN(Date.parse(p.creationDate))
    ? t('passkeyCreated', new Date(p.creationDate).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))
    : t('passkeyCreatedUnknown');
  return [created, p.rpId, [p.keyAlgorithm, p.keyCurve].filter(Boolean).join(' '),
    p.counter ? t('passkeyCounter', p.counter) : '', p.discoverable ? t('passkeyDiscoverable') : ''].filter(Boolean).join(' · ');
}

function renderPasskeys(list, readOnly, marked = []) {
  passkeysMarked = new Set(marked.filter((id) => list.some((p) => p.credentialId === id)));
  $('f-passkeys').hidden = !list.length;
  const note = () => { $('f-pk-note').hidden = !passkeysMarked.size; };
  $('f-pk-list').replaceChildren(...list.map((p) => {
    const li = $('pk-row').content.firstElementChild.cloneNode(true);
    applyI18n(li);
    applyIcons(li);
    li.dataset.id = p.credentialId;
    li.querySelector('.pk-name').textContent = p.userName || p.userDisplayName || p.rpName || p.rpId || '';
    li.querySelector('.pk-meta').textContent = passkeyMeta(p);
    const btn = li.querySelector('button');
    const paint = () => {
      const on = passkeysMarked.has(p.credentialId);
      li.classList.toggle('removed', on);
      btn.dataset.icon = on ? 'back' : 'trash';
      btn.title = t(on ? 'passkeyUndo' : 'passkeyRemove');
      btn.setAttribute('aria-label', btn.title);
      applyIcons(li);
    };
    btn.hidden = readOnly;
    btn.onclick = () => {
      if (passkeysMarked.has(p.credentialId)) passkeysMarked.delete(p.credentialId); else passkeysMarked.add(p.credentialId);
      paint();
      note();
    };
    paint();
    return li;
  }));
  note();
}

/** One line: folder, collections, owner. */
function whereText(d) {
  const org = struct.orgs.find((o) => o.id === d.organizationId);
  const parts = [];
  if (d.folderId) parts.push(struct.folders.find((f) => f.id === d.folderId)?.name ?? t('folder'));
  else if (d.newFolder) parts.push(t('saveToNewFolder', d.newFolder));
  if (org) parts.push(...(d.collectionIds ?? []).map((id) => org.collections.find((c) => c.id === id)?.name).filter(Boolean));
  parts.push(org ? org.name : t('orgPersonal'));
  return parts.join(' · ');
}

async function openItem(id, draft = null) {
  $('v-item').reset();
  closePicker();
  $('f-err').textContent = '';
  $('f-pw').type = 'password';
  $('f-delete').hidden = true;
  $('f-delete').textContent = t('delete');
  $('f-delete').dataset.armed = '';
  let d;
  try {
    d = id ? await withReprompt(itemOf(id), 'view', (grant) => send('item', { id, grant }))
      : { ...(await send('addDefaults')), ...(draft ?? {}) };
  } catch (e) { return status(e.message, true); }
  if (!d) return; // confirmation cancelled
  editing = id ? d : null;
  if (!draft) fromPending = false;
  const ro = !!d.readOnly;

  $('item-title').textContent = t(!id ? 'addLogin' : ro ? 'viewLogin' : 'editLogin');
  $('item-readonly').hidden = !ro;
  $('f-name').value = d.name ?? '';
  $('f-user').value = d.username ?? '';
  $('f-pw').value = d.password ?? '';
  $('f-pw').disabled = !!d.hidePasswords;
  $('f-pw').placeholder = d.hidePasswords ? t('passwordHidden') : '';
  $('f-show').hidden = $('f-gen').hidden = !!d.hidePasswords;
  $('f-totp').value = d.totp ?? '';
  $('f-notes').value = d.notes ?? '';
  $('f-fav').checked = !!d.favorite;
  $('f-uris').replaceChildren(...((d.uris?.length ? d.uris : [{ uri: '' }]).map((u) => uriRow(u.uri ?? '', u.match))));
  // Where it is. New items: "Save to" (default: the settings' "New items"); existing ones: the settings' Organize tab.
  setPlacement(id ? { organizationId: d.organizationId ?? null, collectionIds: d.collectionIds ?? [], folderId: d.folderId ?? null } : d, !id && !ro);

  renderPasskeys(d.passkeys ?? [], ro);
  const extra = [];
  if (d.customFields) extra.push(t('customFields', d.customFields));
  if (d.attachments) extra.push(t('attachmentsKept', d.attachments));
  $('f-extra').hidden = !extra.length;
  $('f-extra').textContent = extra.length ? t('extraKept', extra.join(', ')) : '';

  for (const el of $('v-item').querySelectorAll('input, textarea, select, #f-add-uri, .uri button')) {
    if (ro) el.disabled = true;
  }
  $('f-save').hidden = ro;
  $('f-delete').hidden = !id || ro;
  itemReadOnly = ro;
  show('v-item');
  status('');
  (id || draft ? $('f-name') : d.name ? $('f-user') : $('f-name')).focus();
}

$('f-organize').onclick = async () => {
  const hash = editing?.id ? `#organize:${encodeURIComponent(editing.id)}` : '#organize';
  await chrome.tabs.create({ url: chrome.runtime.getURL(`src/options/options.html${hash}`) });
  closeSelf();
};

// ---------- "Save to" (new items only) ----------
// Owner, collections and folder of the item being added; the background checks them again on save.
const pickLabels = () => ({ owner: t('saveToOwner'), folder: t('saveToFolder'), personal: t('orgPersonal'), noFolder: t('noFolder'),
  newFolder: (n) => t('saveToNewFolder', n), collections: (o) => t('saveToCollections', o) });

/** Show where the item is or goes; `choosable`: a new item, whose place can be changed here. */
function setPlacement(p, choosable) {
  placement = choosable ? normalizePlacement(p, struct) : null;
  const d = choosable ? placement : p;
  $('f-where').textContent = whereText(d);
  $('f-place').hidden = !choosable;
  $('f-organize').hidden = choosable;
  const org = choosable && struct.orgs.find((o) => o.id === placement.organizationId);
  $('f-where-note').hidden = !org;
  if (org) $('f-where-note').textContent = placement.collectionIds.length ? t('saveToVisible', org.name) : t('saveToNeedCollection', org.name);
  if (!choosable) closePicker();
  else if (!$('f-picker').hidden) renderPicker();
}

function renderPicker() {
  const focused = document.activeElement?.closest?.('#f-pick-list li')?.dataset.key;
  const rows = placementRows(struct, placement, $('f-pick-search').value, pickLabels());
  $('f-pick-list').replaceChildren(...rows.map((r) => {
    const li = document.createElement('li');
    if (r.kind === 'head') { li.className = 'head'; li.textContent = r.label; li.setAttribute('role', 'presentation'); return li; }
    li.setAttribute('role', 'option');
    li.tabIndex = -1;
    li.dataset.key = `${r.kind}:${r.id ?? r.name ?? ''}`;
    li.setAttribute('aria-selected', String(!!r.checked));
    if (r.disabled) li.setAttribute('aria-disabled', 'true');
    const mark = document.createElement('span');
    mark.className = 'mark';
    mark.textContent = r.checked ? (r.kind === 'col' ? '☑' : '●') : (r.kind === 'col' ? '☐' : '○');
    if (r.kind === 'newFolder' && !r.checked) mark.textContent = '+';
    const label = document.createElement('span');
    label.textContent = r.label;
    li.append(mark, label);
    li.onclick = () => pick(r);
    return li;
  }));
  if (focused) $('f-pick-list').querySelector(`li[data-key="${CSS.escape(focused)}"]`)?.focus();
}

function pick(r) {
  if (r.disabled) return;
  if (r.kind === 'newFolder') $('f-pick-search').value = '';
  setPlacement(choosePlacement(struct, placement, r), true);
  keepDraftSoon();
}

function openPicker() {
  $('f-picker').hidden = false;
  $('f-place').setAttribute('aria-expanded', 'true');
  $('f-pick-search').value = '';
  renderPicker();
  $('f-pick-search').focus();
}
function closePicker() {
  $('f-picker').hidden = true;
  $('f-place').setAttribute('aria-expanded', 'false');
}
$('f-place').onclick = () => ($('f-picker').hidden ? openPicker() : (closePicker(), $('f-place').focus()));
$('f-pick-done').onclick = () => { closePicker(); $('f-place').focus(); };
$('f-pick-search').addEventListener('input', renderPicker);
const pickOptions = () => [...$('f-pick-list').querySelectorAll('li[role=option]:not([aria-disabled=true])')];
$('f-picker').addEventListener('keydown', (e) => {
  const all = pickOptions();
  const i = all.indexOf(document.activeElement);
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); $('f-place').focus(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); all[i < 0 ? 0 : (i + 1) % all.length]?.focus(); }
  else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (i <= 0) $('f-pick-search').focus(); else all[i - 1].focus();
  } else if (e.key === 'Enter' || (e.key === ' ' && i >= 0)) {
    // Never submits the form from in here: Enter chooses the focused row, in the search field the first match.
    e.preventDefault();
    (i >= 0 ? all[i] : all[0])?.click();
  }
});

$('add').onclick = () => openItem(null);
const backToList = () => { editing = null; dropDraft(); loadList(); };
$('item-back').onclick = backToList;
$('f-cancel').onclick = backToList;
$('f-add-uri').onclick = () => { const r = uriRow(); $('f-uris').append(r); r.querySelector('input').focus(); };
$('f-show').onclick = () => { $('f-pw').type = $('f-pw').type === 'password' ? 'text' : 'password'; };
// Generator settings are loaded up front so "Generate" fills the field instantly (no race with Save).
let genOptions = normalizeGenerator();
send('getSettings').then((s) => { genOptions = normalizeGenerator(s.generator); }, () => {});
$('f-gen').onclick = () => { $('f-pw').value = generatePassword(genOptions); $('f-pw').type = 'text'; };

/** The edit form's content. */
function formItem() {
  return {
    name: $('f-name').value,
    username: $('f-user').value,
    password: $('f-pw').value,
    totp: $('f-totp').value,
    notes: $('f-notes').value,
    uris: [...$('f-uris').querySelectorAll('.uri')].map((r) => ({ uri: r.querySelector('input').value, match: r.dataset.match === '' ? null : Number(r.dataset.match) })),
    favorite: $('f-fav').checked,
    removePasskeys: [...passkeysMarked],
  };
}

// ---------- unsaved edits survive the popup closing ----------
// The toolbar popup closes whenever it loses focus (switching to the clipboard, another window, …). Every change in
// the edit form is kept by the background (in memory only) and brought back the next time the popup opens.
let itemReadOnly = false, draftTimer = null;
const editingNow = () => !$('v-item').hidden && !itemReadOnly;
function keepDraft() {
  clearTimeout(draftTimer);
  if (!editingNow()) return;
  send('editDraftSet', { draft: { id: editing?.id ?? null, item: formItem(), placement, fromPending } }).catch(() => {});
}
const keepDraftSoon = () => { clearTimeout(draftTimer); draftTimer = setTimeout(keepDraft, 250); };
function dropDraft() { clearTimeout(draftTimer); send('editDraftClear').catch(() => {}); }
$('v-item').addEventListener('input', keepDraftSoon);
$('v-item').addEventListener('change', keepDraftSoon);
$('v-item').addEventListener('click', keepDraftSoon); // generate, add / remove a website, match type
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') keepDraft(); });

/** Opens the edit form with an unsaved draft, if there is one. True if it did. */
async function restoreDraft() {
  const d = await send('editDraftGet').catch(() => null);
  if (!d) return false;
  if (d.id) {
    await openItem(d.id); // the stored item first: re-prompt items ask again before their draft is shown
    if (editing?.id !== d.id || itemReadOnly) { if (!items.some((x) => x.id === d.id)) dropDraft(); return false; }
    $('f-name').value = d.item.name;
    $('f-user').value = d.item.username;
    if (!$('f-pw').disabled) $('f-pw').value = d.item.password;
    $('f-totp').value = d.item.totp;
    $('f-notes').value = d.item.notes;
    $('f-fav').checked = d.item.favorite;
    renderPasskeys(editing.passkeys ?? [], itemReadOnly, d.item.removePasskeys ?? []);
    $('f-uris').replaceChildren(...((d.item.uris.length ? d.item.uris : [{ uri: '' }]).map((u) => uriRow(u.uri, u.match))));
  } else {
    await openItem(null, d.item);
    setPlacement(d.placement, true);
  }
  fromPending = d.fromPending;
  status(t('draftRestored'));
  return true;
}

$('v-item').onsubmit = async (ev) => {
  ev.preventDefault();
  const btn = $('f-save');
  btn.disabled = true;
  $('f-err').textContent = '';
  const item = {
    ...formItem(),
    ...(editing ? {} : placement), // new items only; existing ones keep theirs (background)
  };
  try {
    await send('save', { id: editing?.id ?? null, item });
    dropDraft();
    if (fromPending && !editing) await send('pendingDismiss', { token: fromPending }).catch(() => {});
    fromPending = false;
    editing = null;
    await loadList();
    status(t('saved'));
  } catch (e) {
    $('f-err').textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};

$('f-delete').onclick = async () => {
  const b = $('f-delete');
  if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = t('confirmDelete'); return; }
  try {
    await send('remove', { id: editing.id });
    dropDraft();
    editing = null;
    await loadList();
    status(t('deleted'));
  } catch (e) { $('f-err').textContent = e.message; }
};

function status(text, isError = false) {
  const s = $('status');
  s.textContent = text;
  s.className = isError ? 'error' : 'ok';
}
