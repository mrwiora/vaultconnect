// SPDX-License-Identifier: AGPL-3.0-or-later
// Confirmation for items that ask for the master password again (one per action, as in Bitwarden's web vault).
// The background checks the answer and hands out a one-time grant for this item and action (bg/reprompt.js).
import { t } from './i18n.js';
import { send } from './msg.js';
import { bindForm, takePassword } from './form.js';
import { keyAnswer, keyErrorText } from './hwkey.js';
import { REPROMPT_REQUIRED } from '../core/vault.js';

/**
 * Ask for the master password (or a registered security key) for one action on one item, or on several at once.
 * @param {{ id: string, name?: string } | { ids: string[] }} item
 * @param {'view'|'copy'|'fill'|'passkey'|'share'} action
 * @returns {Promise<string|object|null>} the grant to send with the action (several items: id -> grant), or null
 *          if cancelled
 */
export async function askReprompt(item, action) {
  const hasKey = ((await send('keyUnlockOptions').catch(() => [])) ?? []).length > 0;
  const dlg = document.createElement('dialog');
  dlg.className = 'reprompt';
  const form = Object.assign(document.createElement('form'), { method: 'dialog' });
  const title = Object.assign(document.createElement('p'), { className: 'reprompt-title', textContent: t('repromptTitle') });
  const text = Object.assign(document.createElement('p'), { className: 'muted small',
    textContent: item.ids ? t('repromptTextMany', item.ids.length) : t('repromptText', item.name || '') });
  const pw = Object.assign(document.createElement('input'), { type: 'password', autocomplete: 'current-password', placeholder: t('masterPassword') });
  pw.setAttribute('aria-label', t('masterPassword'));
  const note = Object.assign(document.createElement('p'), { className: 'muted small' });
  note.setAttribute('role', 'status');
  const err = Object.assign(document.createElement('p'), { className: 'error small' });
  err.setAttribute('role', 'alert');
  const ok = Object.assign(document.createElement('button'), { type: 'submit', className: 'primary', textContent: t('repromptConfirm') });
  const key = Object.assign(document.createElement('button'), { type: 'button', textContent: t('unlockWithKey'), hidden: !hasKey });
  const cancel = Object.assign(document.createElement('button'), { type: 'button', textContent: t('cancel') });
  const buttons = Object.assign(document.createElement('p'), { className: 'buttons' });
  buttons.append(ok, key, cancel);
  form.append(title, text, pw, note, err, buttons);
  dlg.append(form);
  document.body.append(dlg);

  return new Promise((resolve) => {
    const done = (grant) => { dlg.close(); dlg.remove(); resolve(grant); };
    const confirm = async (answer) => {
      err.textContent = '';
      ok.disabled = key.disabled = true;
      try {
        const r = await send('repromptConfirm', item.ids ? { ids: item.ids, action, ...answer } : { id: item.id, action, ...answer });
        done(item.ids ? r.grants : r.grant);
      } catch (e) {
        err.textContent = e.message;
        pw.select();
      } finally {
        ok.disabled = key.disabled = false;
      }
    };
    bindForm(form, () => { const password = takePassword(pw); if (password) confirm({ password }); else pw.focus(); });
    key.onclick = async () => {
      err.textContent = '';
      try { await confirm({ keyAnswer: await keyAnswer((s) => { note.textContent = s; }, 'confirm') }); } catch (e) { err.textContent = keyErrorText(e); }
    };
    cancel.onclick = () => done(null);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(null); }); // Escape
    dlg.showModal();
    pw.focus();
  });
}

/**
 * Run an action that may need a confirmation: `run(grant)` is tried as is for normal items; for items that ask
 * for the master password again the user is asked first. Returns undefined when the user cancels.
 */
export async function withReprompt(item, action, run) {
  if (!item.reprompt) {
    try { return await run(undefined); } catch (e) { if (e.message !== REPROMPT_REQUIRED) throw e; }
  }
  const grant = await askReprompt(item, action);
  return grant ? run(grant) : undefined;
}
