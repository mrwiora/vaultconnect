// SPDX-License-Identifier: AGPL-3.0-or-later
// VaultConnect's passkey window: the user confirms every passkey creation and sign-in here.
import { closeSelf, openWindow } from '../ui/windows.js';
import { IS_FIREFOX } from '../core/env.js';
import { t, applyI18n } from '../ui/i18n.js';
import { send } from '../ui/msg.js';
import { bindForm, takePassword } from '../ui/form.js';
import { askReprompt } from '../ui/reprompt.js';

const $ = (id) => document.getElementById(id);
applyI18n();
const req = new URLSearchParams(location.search).get('req');
let info = null;

function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

function choice(value, title, sub, checked) {
  return el('label', { className: 'choice' },
    el('input', { type: 'radio', name: 'pick', value, checked }),
    el('span', { className: 't' }, el('span', { textContent: title }), sub ? el('span', { className: 'sub', textContent: sub }) : ''));
}

function ended() {
  for (const id of ['unlock', 'choose', 'fallback', 'ok']) $(id).hidden = true;
  $('cancel').textContent = t('close');
  $('err').className = 'muted';
  $('err').textContent = t('pkGone');
}

// Approval must be deliberate: the page decides when this window opens and it takes focus, so a key the
// user was typing in the page must not confirm. Focus starts on Cancel, and the confirm button is only
// enabled after the window has been shown (and, after any blur, focused again) for ARM_MS.
const ARM_MS = 800;
let armTimer = null;
function disarm() { clearTimeout(armTimer); $('ok').disabled = true; }
function arm() {
  disarm();
  if (document.visibilityState === 'visible' && info && !info.locked) armTimer = setTimeout(() => { $('ok').disabled = false; }, ARM_MS);
}
addEventListener('focus', arm);
addEventListener('blur', disarm);
document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? arm() : disarm()));

async function load() {
  try { info = await send('pkInfo', { req }); } catch { ended(); return; }
  const create = info.kind === 'create';
  $('headline').textContent = t(create ? 'pkSaveFor' : 'pkSignInTo');
  $('site').textContent = info.host;
  document.title = `VaultConnect – ${info.host}`;
  $('who').textContent = create && info.user?.name ? t('pkAs', info.user.name) : '';
  $('unlock').hidden = !info.locked;
  $('choose').hidden = !!info.locked;
  $('ok').hidden = !!info.locked;
  if (info.locked) {
    // Firefox unlocks only in the unlock window (a normal window, see popup.js): the button opens it.
    $('pw').hidden = IS_FIREFOX;
    $('pw').required = !IS_FIREFOX;
    if (!IS_FIREFOX) $('pw').focus();
    return;
  }

  const list = $('list');
  list.replaceChildren();
  $('note').hidden = true;
  if (create) {
    if (info.existing) {
      $('note').hidden = false;
      $('note').textContent = t('pkExisting');
      $('ok').textContent = t('pkOk');
    } else {
      $('ok').textContent = t('pkSave');
      list.append(choice('new', t('pkNewItem'), info.newOwner ? t('pkInOrg', info.newOwner) : t('pkInPersonal'), true));
      for (const x of info.targets) list.append(choice(x.id, x.name, t('pkAddTo'), false));
    }
  } else {
    $('ok').textContent = t('pkSignIn');
    info.passkeys.forEach((p, i) => list.append(choice(`${p.cipherId}:${p.index}`, p.userName || p.userDisplayName || p.name,
      [p.name, p.orgName].filter(Boolean).join(' · '), i === 0)));
    if (!info.passkeys.length) { $('note').hidden = false; $('note').textContent = t('pkNone'); $('ok').hidden = true; }
  }
  $('cancel').focus();
  arm();
}

bindForm($('unlock'), async () => {
  $('err').textContent = '';
  if (IS_FIREFOX) { await unlockInWindow(); return; }
  try {
    await send('unlock', { password: takePassword($('pw')) });
    await load();
  } catch (e) { $('err').textContent = e.message; $('pw').focus(); }
});

/** Firefox: open the unlock window, then continue here once VaultConnect is unlocked (or this request ended). */
let waiting = false;
async function unlockInWindow() {
  await openWindow('unlock');
  if (waiting) return;
  waiting = true;
  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      if ((await send('status').catch(() => null))?.unlocked) break;
    }
  } finally { waiting = false; }
  await load();
}

$('choose').onsubmit = async (ev) => {
  ev.preventDefault();
  if ($('ok').disabled) return; // not armed yet (or already sending)
  $('err').textContent = '';
  $('ok').disabled = true;
  try {
    const pick = new FormData($('choose')).get('pick');
    if (info.kind === 'create') await send('pkCreate', { req, target: info.existing ? 'existing' : pick });
    else {
      const [cipherId, index] = String(pick).split(':');
      // The item asks for the master password again: confirm first (one confirmation for this sign-in).
      const pk = info.passkeys.find((p) => `${p.cipherId}:${p.index}` === pick);
      let grant;
      if (pk?.reprompt) {
        grant = await askReprompt({ id: cipherId, name: pk.name }, 'passkey');
        if (!grant) { $('ok').disabled = false; return; }
      }
      await send('pkGet', { req, cipherId, index: Number(index), grant });
    }
    closeSelf();
  } catch (e) {
    $('err').textContent = e.message;
    $('ok').disabled = false;
  }
};

$('fallback').onclick = () => send('pkFallback', { req }).finally(() => closeSelf());
$('cancel').onclick = () => send('pkCancel', { req }).catch(() => {}).finally(() => closeSelf());
addEventListener('keydown', (e) => { if (e.key === 'Escape') $('cancel').click(); });

// Keep the background awake while the user decides (Chrome stops idle service workers after 30 s).
setInterval(() => send('pkPing', { req }).catch(ended), 15_000);
load();
