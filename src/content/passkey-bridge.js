// SPDX-License-Identifier: AGPL-3.0-or-later
// Isolated-world bridge between passkey-page.js and the background. Forwards only create/get/uvpaa/abort for
// this window's own origin; the background decides with the origin reported by the browser.
(() => {
  const CH = 'vaultconnect-passkey';
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || ev.origin !== location.origin || d?.channel !== CH || d.dir !== 'to-ext') return;
    const reply = (extra) => window.postMessage({ channel: CH, dir: 'to-page', id: d.id, ...extra }, location.origin);
    if (d.kind === 'abort') { chrome.runtime.sendMessage({ type: 'pk:abort' }).catch(() => {}); return; }
    if (d.kind !== 'create' && d.kind !== 'get' && d.kind !== 'uvpaa') return;
    reply({ ack: true });
    chrome.runtime.sendMessage({ type: `pk:${d.kind}`, options: d.options }).then(
      (response) => reply({ response: response ?? { result: 'fallback' } }),
      () => reply({ response: { result: 'error', name: 'NotAllowedError', message: 'VaultConnect is not available.' } }),
    );
  });
})();
