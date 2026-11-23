// SPDX-License-Identifier: AGPL-3.0-or-later
// Clears the clipboard after a delay. Lives only while a clear is pending.
let timer = null;

function clearClipboard() {
  const onCopy = (e) => { e.clipboardData.setData('text/plain', ''); e.preventDefault(); };
  document.addEventListener('copy', onCopy, { once: true });
  document.execCommand('copy');
  document.removeEventListener('copy', onCopy);
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.target !== 'offscreen' || sender.id !== chrome.runtime.id) return;
  if (msg.type === 'clearAfter') {
    clearTimeout(timer);
    timer = setTimeout(() => {
      clearClipboard();
      chrome.runtime.sendMessage({ type: 'clipboardCleared' });
    }, msg.ms);
  }
});
