// The settings page's Organize tab, end to end; the same scenario for Chromium and Firefox. Items are moved with
// real drag and drop (pointer events from the browser driver, `drag`), folders managed through the tab's own
// controls, and every result checked in the synced vault.
import { retryLogin } from './ratelimit.mjs';
import { sleep, secondClient } from './common.mjs';
import { encryptNewLogin } from '../../src/core/vault.js';

/**
 * @param {{ check: Function, evalIn: (expr: string) => Promise<any>, waitFor: (expr: string, ms?: number) => Promise<any>,
 *           drag: (from: string, to: string) => Promise<void>, server: string, email: string, password: string }} o
 *        drag: press on the element `from` (CSS selector), move onto `to`, release, as a user would
 */
export async function organizeScenario({ check, evalIn, waitFor, drag, server, email, password }) {
  const msg = (type, payload = {}) => evalIn(`chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`);
  const items = async () => (await msg('list')).data.items;
  const item = async (id) => (await items()).find((x) => x.id === id);
  const folders = async () => (await msg('structure')).data.folders;
  const row = (id) => `#org-list .org-item[data-id="${id}"]`;
  const nodeSel = (target) => `#org-tree .org-node[data-target="${target}"]`;
  const click = (sel) => evalIn(`(document.querySelector(${JSON.stringify(sel)}).click(), true)`);
  const typeName = (name) => evalIn(`(() => { const i = document.querySelector('.org-folder-input'); i.value = ${JSON.stringify(name)};
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
  const chips = (id) => `[...document.querySelectorAll(${JSON.stringify(`${row(id)} .chip`)})].map((c) => c.textContent)`;
  /** The labels of an item once the page shows `want` (one of them), else what it shows: it redraws after the vault. */
  const chipsOf = async (id, ...want) => (await waitFor(`(() => { const c = JSON.stringify(${chips(id)}); return ${JSON.stringify(want.map((w) => JSON.stringify(w)))}.includes(c) && c; })()`, 10000))
    ?? JSON.stringify(await evalIn(chips(id)));
  const settled = () => waitFor(`!document.getElementById('org-main').hidden && document.querySelectorAll('#org-list .org-item').length > 0`, 15000);

  const login = await retryLogin(() => msg('login', { server, email, password }));
  check('logged in', login.ok && login.data.ok, login.error ?? '');
  const struct = (await msg('structure')).data;
  const org = struct.orgs.find((o) => o.name === 'Test Family');
  const work = struct.orgs.find((o) => o.name === 'Test Work');
  const [shared, streaming] = org?.collections ?? [];
  check('organisation with two collections', !!shared && !!streaming, JSON.stringify(org?.collections?.map((c) => c.name)));

  // Data: the seeded personal logins, one organisation login, one personal login that asks for the master password
  const hello = (await items()).find((x) => x.name === 'Hello');
  const seed = (await items()).find((x) => x.name === 'Seed login');
  const orgItem = (await msg('save', { item: { name: 'Org router', username: 'admin', uris: [], organizationId: org.id, collectionIds: [shared.id] } })).data.id;
  const other = await secondClient({ server, email, password }, 'vaultconnect-e2e-organize')();
  const req = await encryptNewLogin({ name: 'Bank (re-prompt)', username: 'bank', password: 'bank-pw', uris: [] }, other.userKey, { userId: other.userId });
  const bank = (await other.api.createCipher({ ...req, reprompt: 1 })).id;
  // A long list (the list must scroll in its own box, the left side stay reachable)
  const fillers = [];
  for (let i = 0; i < 30; i++) {
    fillers.push((await other.api.createCipher(await encryptNewLogin({ name: `Zz filler ${String(i).padStart(2, '0')}`, uris: [] }, other.userKey, { userId: other.userId }))).id);
  }
  await msg('sync');

  // The tab: reachable as #organize
  await evalIn(`(location.href = chrome.runtime.getURL('src/options/options.html#organize'), true)`).catch(() => {});
  await sleep(600);
  check('Organize tab opens from #organize', !!(await settled()) && await evalIn(`document.getElementById('general').hidden && document.getElementById('tab-organize').getAttribute('aria-selected') === 'true'`));
  check('tree: folders and both collections', await evalIn(`!!document.querySelector(${JSON.stringify(nodeSel('folder:'))}) && !!document.querySelector(${JSON.stringify(nodeSel(`col:${shared.id}`))}) && !!document.querySelector(${JSON.stringify(nodeSel(`col:${streaming.id}`))})`));

  // Folders: new, rename
  await click('#org-tree .org-add');
  await waitFor(`!!document.querySelector('.org-folder-input')`, 5000);
  await typeName('Travel');
  let folder = null;
  for (let i = 0; i < 40 && !folder; i++) { folder = (await folders()).find((f) => f.name === 'Travel'); if (!folder) await sleep(250); }
  check('new folder created (name encrypted, decrypts again)', !!folder);
  await waitFor(`!!document.querySelector(${JSON.stringify(nodeSel(`folder:${folder?.id}`))})`, 10000);
  await evalIn(`(document.querySelector(${JSON.stringify(nodeSel(`folder:${folder.id}`))}).parentElement.querySelector('.org-act').click(), true)`);
  await waitFor(`!!document.querySelector('.org-folder-input')`, 5000);
  await typeName('Trips');
  check('folder renamed', !!(await waitFor(`chrome.runtime.sendMessage({ type: 'structure' }).then((r) => r.data.folders.some((f) => f.name === 'Trips'))`, 10000)));
  await waitFor(`document.querySelector(${JSON.stringify(nodeSel(`folder:${folder.id}`))})?.textContent.includes('Trips')`, 10000);

  // Long list: it scrolls in its own box, the page does not grow with it; a drop from its bottom reaches the left
  const box = await evalIn(`(() => { const l = document.getElementById('org-list'); return { scrolls: l.scrollHeight > l.clientHeight + 50,
    page: document.scrollingElement.scrollHeight, win: innerHeight }; })()`);
  check('long list scrolls in its own box, the page stays about one window high', box.scrolls && box.page < box.win + 200, JSON.stringify(box));
  const last = fillers.at(-1);
  await drag(row(last), nodeSel(`folder:${folder.id}`));
  check('drag from the bottom of a long list onto a folder', !!(await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => r.data.items.find((x) => x.id === ${JSON.stringify(last)})?.folderId === ${JSON.stringify(folder.id)})`, 10000)));
  const order = await chipsOf(last, ['Trips', 'Personal']);
  check('labels in the order folder, organisation', order === JSON.stringify(['Trips', 'Personal']), order);

  // Drag one item onto a folder
  await drag(row(hello.id), nodeSel(`folder:${folder.id}`));
  check('drag onto a folder: item moved there', !!(await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => r.data.items.find((x) => x.id === ${JSON.stringify(hello.id)})?.folderId === ${JSON.stringify(folder.id)})`, 10000)));

  // Several at once: select two, drag one of them
  await settled();
  await click(`${row(seed.id)} input[type=checkbox]`);
  await click(`${row(orgItem)} input[type=checkbox]`);
  check('selection shown', /2 selected/.test(await evalIn(`document.getElementById('org-sel').textContent`)));
  await drag(row(seed.id), nodeSel(`folder:${folder.id}`));
  check('drag of a selection: both moved', !!(await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => [${JSON.stringify(seed.id)}, ${JSON.stringify(orgItem)}].every((id) => r.data.items.find((x) => x.id === id)?.folderId === ${JSON.stringify(folder.id)}))`, 10000)));

  // Organisation item onto a second collection: added, the first stays
  await settled();
  await drag(row(orgItem), nodeSel(`col:${streaming.id}`));
  check('drag onto a collection: added', !!(await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => { const c = r.data.items.find((x) => x.id === ${JSON.stringify(orgItem)})?.collectionIds ?? []; return c.length === 2; })`, 10000)));
  await settled();
  await waitFor(`!!document.querySelector(${JSON.stringify(`${row(orgItem)} .chip-x`)})`, 10000);
  await click(`${row(orgItem)} .chip-x`);
  const cols = await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => { const c = r.data.items.find((x) => x.id === ${JSON.stringify(orgItem)})?.collectionIds ?? []; return c.length === 1 && c; })`, 10000);
  check('× on a collection label: removed, one left', Array.isArray(cols) && cols.length === 1, JSON.stringify(cols));
  const orgWant = [cols?.[0] === streaming.id ? streaming.name : shared.name];
  const orgOrder = await chipsOf(orgItem, ['Trips', ...orgWant, org.name]);
  check('labels in the order folder, collection, organisation', orgOrder === JSON.stringify(['Trips', ...orgWant, org.name]), orgOrder);
  check('last collection has no ×', !!(await waitFor(`!document.querySelector(${JSON.stringify(`${row(orgItem)} .chip-x`)})`, 10000)));

  // Personal item onto a collection: asks first; Cancel changes nothing, OK moves it into the organisation
  await drag(row(seed.id), nodeSel(`col:${shared.id}`));
  check('personal → organisation: confirmation shown', !!(await waitFor(`document.getElementById('org-dialog').open && /Move to/.test(document.getElementById('org-dlg-title').textContent)`, 5000)));
  await click('#org-dlg-cancel');
  await sleep(800);
  check('cancelled: still personal', !(await item(seed.id)).organizationId);
  await settled();
  await drag(row(seed.id), nodeSel(`col:${shared.id}`));
  await waitFor(`document.getElementById('org-dialog').open`, 5000);
  await click('#org-dlg-ok');
  check('confirmed: moved into the organisation, in that collection', !!(await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => { const x = r.data.items.find((y) => y.id === ${JSON.stringify(seed.id)}); return x?.organizationId === ${JSON.stringify(org.id)} && x.collectionIds.includes(${JSON.stringify(shared.id)}); })`, 15000)));
  const moved = await msg('secret', { id: seed.id, field: 'password' });
  check('moved item decrypts with the organisation key', moved.data?.value === 'seed-pw');

  // Item that asks for the master password again: a folder move needs nothing, moving into the organisation asks
  await settled();
  await drag(row(bank), nodeSel(`folder:${folder.id}`));
  check('re-prompt item: folder move without confirmation', !!(await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => r.data.items.find((x) => x.id === ${JSON.stringify(bank)})?.folderId === ${JSON.stringify(folder.id)})`, 10000))
    && !(await evalIn(`!!document.querySelector('dialog.reprompt')`)));
  await settled();
  await drag(row(bank), nodeSel(`col:${shared.id}`));
  await waitFor(`document.getElementById('org-dialog').open`, 5000);
  await click('#org-dlg-ok');
  check('re-prompt item: moving into the organisation asks for the master password', !!(await waitFor(`document.querySelector('dialog.reprompt')?.open === true`, 5000)));
  check('re-prompt item: nothing moved before confirming', !(await item(bank)).organizationId);
  await evalIn(`(document.querySelector('dialog.reprompt input').value = ${JSON.stringify(password)}, document.querySelector('dialog.reprompt form').requestSubmit(), true)`);
  check('re-prompt item: confirmed, then moved', !!(await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => r.data.items.find((x) => x.id === ${JSON.stringify(bank)})?.organizationId === ${JSON.stringify(org.id)})`, 15000)));

  // "Move to…" without a mouse: Hello out of its folder
  await settled();
  await click(`${row(hello.id)} input[type=checkbox]`);
  await click('#org-move-btn');
  check('"Move to…" lists folders and collections', await evalIn(`document.querySelectorAll('#org-menu .org-menu-item').length`) >= 4);
  await evalIn(`([...document.querySelectorAll('#org-menu .org-menu-item')].find((b) => b.textContent.startsWith('No folder')).click(), true)`);
  check('"Move to…": moved out of the folder', !!(await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => !r.data.items.find((x) => x.id === ${JSON.stringify(hello.id)})?.folderId)`, 10000)));

  // Delete the folder: asks, its items stay without a folder
  await settled();
  await evalIn(`(document.querySelector(${JSON.stringify(nodeSel(`folder:${folder.id}`))}).parentElement.querySelectorAll('.org-act')[1].click(), true)`);
  check('delete folder: asks first', !!(await waitFor(`document.getElementById('org-dialog').open`, 5000)));
  await click('#org-dlg-ok');
  check('folder deleted', !!(await waitFor(`chrome.runtime.sendMessage({ type: 'structure' }).then((r) => !r.data.folders.some((f) => f.id === ${JSON.stringify(folder.id)}))`, 10000)));
  const left = await item(orgItem);
  check('its items stay, without a folder', !!left && !left.folderId);

  // Out of an organisation (copy, then delete the original): explicit confirmation with a tick
  const projects = work?.collections?.[0];
  check('second organisation with a collection', !!projects);
  await settled();
  await drag(row(orgItem), nodeSel('personal'));
  check('organisation → Personal: confirmation needs the tick', !!(await waitFor(`document.getElementById('org-dialog').open && !document.getElementById('org-dlg-ack-wrap').hidden && document.getElementById('org-dlg-ok').disabled`, 5000)));
  await click('#org-dlg-cancel');
  await sleep(800);
  check('cancelled: still in the organisation', (await item(orgItem))?.organizationId === org.id);
  await settled();
  await drag(row(orgItem), nodeSel('personal'));
  await waitFor(`document.getElementById('org-dialog').open`, 5000);
  await click('#org-dlg-ack');
  check('ticked: OK enabled', await evalIn(`!document.getElementById('org-dlg-ok').disabled`));
  await click('#org-dlg-ok');
  const outP = await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => { const xs = r.data.items.filter((x) => x.name === 'Org router');
    return xs.length === 1 && !xs[0].organizationId && !r.data.items.some((x) => x.id === ${JSON.stringify(orgItem)}) && xs[0].id; })`, 15000);
  check('organisation → Personal: personal copy, original deleted', !!outP);
  const userP = await msg('secret', { id: outP, field: 'username' });
  check('personal copy decrypts with the user key', userP.data?.value === 'admin');

  await settled();
  await drag(row(seed.id), nodeSel(`col:${projects.id}`));
  await waitFor(`document.getElementById('org-dialog').open && !document.getElementById('org-dlg-ack-wrap').hidden`, 5000);
  check('organisation → other organisation: names the one that loses it', /Test Family/.test(await evalIn(`document.getElementById('org-dlg-title').textContent`)));
  await click('#org-dlg-ack');
  await click('#org-dlg-ok');
  const outW = await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then((r) => { const xs = r.data.items.filter((x) => x.name === 'Seed login');
    return xs.length === 1 && xs[0].organizationId === ${JSON.stringify(work?.id)} && xs[0].collectionIds.includes(${JSON.stringify(projects?.id)}) && xs[0].id; })`, 15000);
  check('organisation → other organisation: copy in its collection, original deleted', !!outW && !(await item(seed.id)));
  const pwW = await msg('secret', { id: outW, field: 'password' });
  check('copy decrypts with the other organisation key, password kept', pwW.data?.value === 'seed-pw');

  // "Save to" in the popup (new items): search, a new folder, an organisation and its collection, all in one save
  await evalIn(`(location.href = chrome.runtime.getURL('src/popup/popup.html'), true)`).catch(() => {});
  await sleep(600);
  await waitFor(`!document.getElementById('v-list').hidden`, 15000);
  await click('#add');
  await waitFor(`!document.getElementById('v-item').hidden`, 5000);
  check('new item: "Change…" offered, no "Organize…"', await evalIn(`!document.getElementById('f-place').hidden && document.getElementById('f-organize').hidden`));
  const where = () => evalIn(`document.getElementById('f-where').textContent`);
  check('new item: Personal by default', (await where()) === 'Personal', await where());
  await click('#f-place');
  const search = (q) => evalIn(`(() => { const i = document.getElementById('f-pick-search'); i.focus(); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input')); return true; })()`);
  const options = () => evalIn(`[...document.querySelectorAll('#f-pick-list li[role=option]')].map((li) => li.textContent.slice(1))`);
  const key = (k) => evalIn(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })), true)`);
  check('picker opens with the search field focused', await evalIn(`!document.getElementById('f-picker').hidden && document.activeElement.id === 'f-pick-search'`));
  await search('Holiday');
  check('search for an unknown name offers a new folder', JSON.stringify(await options()) === JSON.stringify(['New folder "Holiday"']), JSON.stringify(await options()));
  await key('Enter');
  check('Enter in the search chooses it, the form is not sent', /New folder "Holiday"/.test(await where())
    && await evalIn(`!document.getElementById('v-item').hidden`), await where());
  await search('Test Family');
  await key('ArrowDown');
  await key('Enter');
  check('an organisation with several collections asks for one', /at least one collection/.test(await evalIn(`document.getElementById('f-where-note').textContent`)));
  await search(shared.name);
  await key('ArrowDown');
  await key(' ');
  check('collection chosen: the note says who sees it', /Visible to the members of Test Family/.test(await evalIn(`document.getElementById('f-where-note').textContent`)));
  await key('Escape');
  check('Esc closes the picker', await evalIn(`document.getElementById('f-picker').hidden && document.activeElement.id === 'f-place'`));
  await evalIn(`(document.getElementById('f-name').value = 'Picked place', document.getElementById('f-user').value = 'picker', true)`);
  await click('#f-save');
  const picked = await waitFor(`chrome.runtime.sendMessage({ type: 'list' }).then(async (r) => {
    const x = r.data.items.find((i) => i.name === 'Picked place');
    const f = (await chrome.runtime.sendMessage({ type: 'structure' })).data.folders.find((f) => f.name === 'Holiday');
    return x && f && x.folderId === f.id && x.organizationId === ${JSON.stringify(org.id)} && JSON.stringify(x.collectionIds) === ${JSON.stringify(JSON.stringify([shared.id]))} && x.id; })`, 15000);
  check('saved into the new folder, the organisation and the chosen collection', !!picked);
  // Test Work has a single collection: chosen with the organisation
  await click('#add');
  await waitFor(`!document.getElementById('v-item').hidden`, 5000);
  await click('#f-place');
  await search('Test Work');
  await key('ArrowDown');
  await key('Enter');
  check('a single writable collection is chosen with its organisation', /Visible to the members of Test Work/.test(await evalIn(`document.getElementById('f-where-note').textContent`)));
  await click('#f-cancel');
  // An existing item: no "Change…"; "Organize…" opens the tab with this item selected
  await waitFor(`!document.getElementById('v-list').hidden && !!document.querySelector('#items li[data-id="${picked}"] .a-edit')`, 10000);
  await click(`#items li[data-id="${picked}"] .a-edit`);
  await waitFor(`!document.getElementById('v-item').hidden && document.getElementById('f-name').value === 'Picked place'`, 5000);
  check('existing item: "Organize…" offered, no "Change…"', await evalIn(`document.getElementById('f-place').hidden && !document.getElementById('f-organize').hidden`));
  await evalIn(`(location.href = chrome.runtime.getURL('src/options/options.html#organize:${picked}'), true)`).catch(() => {});
  await sleep(600);
  check('Organize tab opens with that item selected', !!(await waitFor(`(() => { const sel = [...document.querySelectorAll('#org-list .org-item.sel')];
    return sel.length === 1 && sel[0].dataset.id === ${JSON.stringify(picked)} && sel[0].querySelector('input').checked; })()`, 15000)));

  // Locked: the tab says so and offers unlocking
  await msg('lock');
  check('locked: the tab offers to unlock', !!(await waitFor(`!document.getElementById('org-locked').hidden && document.getElementById('org-main').hidden && !document.getElementById('org-unlock').hidden`, 10000)));
  await msg('logout');
}
