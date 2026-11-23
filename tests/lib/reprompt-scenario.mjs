// Items that ask for the master password again, end to end; the same scenario for Chromium and Firefox.
// Runs in one extension page that navigates itself (Firefox's WebDriver may not open extension pages).
import { retryLogin } from './ratelimit.mjs';
import { sleep, secondClient } from './common.mjs';
import { encryptNewLogin } from '../../src/core/vault.js';

/**
 * @param {{ check: Function, evalIn: (expr: string) => Promise<any>, waitFor: (expr: string, ms?: number) => Promise<any>,
 *           server: string, email: string, password: string }} o
 */
export async function repromptScenario({ check, evalIn, waitFor, server, email, password }) {
  const msg = (type, payload = {}) => evalIn(`chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`);
  const go = async (path, ready) => {
    await evalIn(`(location.href = chrome.runtime.getURL(${JSON.stringify(path)}), true)`).catch(() => {});
    await sleep(600);
    return waitFor(ready, 15000);
  };

  const login = await retryLogin(() => msg('login', { server, email, password }));
  check('logged in', login.ok && login.data.ok, login.error ?? '');

  // An item marked "ask for the master password again" (as the web vault or another client would save it)
  const other = await secondClient({ server, email, password }, 'vaultconnect-e2e-reprompt')();
  const req = await encryptNewLogin({ name: 'Bank (re-prompt)', username: 'bank-user', password: 'bank-pw', uris: [{ uri: 'https://bank.example' }] }, other.userKey, { userId: other.userId });
  const created = await other.api.createCipher({ ...req, reprompt: 1 });
  await msg('sync');
  const id = created.id;
  const listed = (await msg('list')).data.items.find((x) => x.id === id);
  check('listed and marked as asking for the master password', listed?.reprompt === true, JSON.stringify(listed ?? null));

  // Background: refused without a confirmation, username copy stays open
  let r = await msg('secret', { id, field: 'password' });
  check('copy password without confirmation: refused', !r.ok && /asks for your master password again/.test(r.error ?? ''), r.error);
  r = await msg('secret', { id, field: 'username' });
  check('copy username: no confirmation needed', r.ok && r.data.value === 'bank-user');
  r = await msg('item', { id });
  check('open (view / edit) without confirmation: refused', !r.ok);
  r = await msg('repromptConfirm', { id, action: 'copy', password: 'wrong-password' });
  check('wrong master password: no grant', !r.ok && /Wrong master password/.test(r.error ?? ''), r.error);

  // One confirmation = one action
  r = await msg('repromptConfirm', { id, action: 'copy', password });
  const grant = r.data?.grant;
  check('master password confirmed: a grant', r.ok && typeof grant === 'string');
  r = await msg('secret', { id, field: 'password', grant });
  check('copy password with the grant', r.ok && r.data.value === 'bank-pw');
  r = await msg('secret', { id, field: 'password', grant });
  check('the same grant a second time: refused', !r.ok);
  const view = (await msg('repromptConfirm', { id, action: 'view', password })).data?.grant;
  r = await msg('secret', { id, field: 'password', grant: view });
  check('a grant for another action: refused', !r.ok);

  // A lock clears outstanding grants
  const pending = (await msg('repromptConfirm', { id, action: 'copy', password })).data?.grant;
  await msg('lock');
  await msg('unlock', { password });
  r = await msg('secret', { id, field: 'password', grant: pending });
  check('grant from before a lock: refused', !r.ok);

  // Popup: opening the item asks first; cancel keeps it closed, the right password opens it
  await go('src/popup/popup.html?window=1', `!document.getElementById('v-list').hidden && !!document.querySelector('#items li[data-id="${id}"]')`);
  check('popup list shows the lock mark', await evalIn(`!!document.querySelector('#items li[data-id="${id}"] .name svg')`));
  const openEdit = `(document.querySelector('#items li[data-id="${id}"] .a-edit').click(), true)`;
  await evalIn(openEdit);
  check('popup: opening the item asks for the master password', !!(await waitFor(`document.querySelector('dialog.reprompt')?.open === true`, 5000)));
  await evalIn(`(document.querySelector('dialog.reprompt input').value = 'wrong-password', document.querySelector('dialog.reprompt form').requestSubmit(), true)`);
  check('popup: wrong password shown as error, dialog stays', !!(await waitFor(`/Wrong master password/.test(document.querySelector('dialog.reprompt .error').textContent)`, 15000)));
  await evalIn(`([...document.querySelectorAll('dialog.reprompt button')].find((b) => b.type === 'button' && b.hidden === false && b.textContent === ${JSON.stringify('Cancel')}).click(), true)`);
  await sleep(300);
  check('popup: cancel closes the dialog, item stays closed', await evalIn(`!document.querySelector('dialog.reprompt') && document.getElementById('v-item').hidden`));
  await evalIn(openEdit);
  await waitFor(`document.querySelector('dialog.reprompt')?.open === true`, 5000);
  await evalIn(`(document.querySelector('dialog.reprompt input').value = ${JSON.stringify(password)}, document.querySelector('dialog.reprompt form').requestSubmit(), true)`);
  const opened = await waitFor(`!document.getElementById('v-item').hidden && document.getElementById('f-pw').value`, 15000);
  check('popup: right password opens the item once', opened === 'bank-pw', String(opened));

  await go('src/options/options.html', `!!document.getElementById('logout-btn')`);
  await other.api.deleteCipherPermanently?.(id).catch(() => {});
  await msg('logout');
  return id;
}
