// SPDX-License-Identifier: AGPL-3.0-or-later
// "Add a security key" window: register → (activate, only for keys that need it) → done.
import { closeSelf } from '../ui/windows.js';
import { t, applyI18n } from '../ui/i18n.js';
import { send, sameVersion } from '../ui/msg.js';
import { enrollKey, activateKey, keyErrorText } from '../ui/hwkey.js';

const $ = (id) => document.getElementById(id);
applyI18n();
let pending = null;
const status = (text) => { $('key-status').textContent = text; };

function step(name) {
  for (const p of ['p-locked', 'p-register', 'p-activate', 'p-done']) $(p).hidden = p !== `p-${name}`;
  const order = ['register', 'activate', 'done'];
  for (const s of order) {
    const li = $(`st-${s}`);
    li.classList.toggle('active', s === name);
    li.classList.toggle('done', order.indexOf(s) < order.indexOf(name) && !li.classList.contains('skipped'));
  }
  $('err').textContent = '';
}

function finished(name) {
  $('done-text').textContent = t('keyAddedNamed', name || t('keyNamePlaceholderShort'));
  step('done');
  // Settings page: show the new key.
  chrome.runtime.sendMessage({ type: 'keysChanged' }).catch(() => {});
  $('close-btn').focus();
}

$('p-register').onsubmit = async (ev) => {
  ev.preventDefault();
  const btn = $('register-btn');
  btn.disabled = true;
  $('err').textContent = '';
  const name = $('key-name').value.trim();
  try {
    const r = await enrollKey(name, status);
    if (r.done) {
      $('st-activate').classList.add('skipped'); // the key gave its secret while registering
      finished(name);
    } else {
      pending = r.pending;
      step('activate');
      $('activate-btn').focus();
    }
  } catch (e) {
    $('err').textContent = keyErrorText(e);
  } finally {
    btn.disabled = false;
  }
};

$('activate-btn').onclick = async () => {
  const btn = $('activate-btn');
  btn.disabled = true;
  $('err').textContent = '';
  try {
    await activateKey(pending, status);
    finished(pending.name);
    pending = null;
  } catch (e) {
    $('err').textContent = keyErrorText(e);
  } finally {
    btn.disabled = false;
  }
};

$('close-btn').onclick = () => closeSelf();
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSelf(); });

(async () => {
  const st = await send('status').catch(() => null);
  if (!st || !sameVersion(st) || !st.configured || !st.unlocked) { step('locked'); return; }
  step('register');
  $('key-name').focus();
})();
