// SPDX-License-Identifier: AGPL-3.0-or-later
// Tiny i18n: strings live in _locales/<lang>/messages.json (standard WebExtension format).
export const t = (key, ...subs) => chrome.i18n.getMessage(key, subs.map(String)) || key;

export function applyI18n(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
  for (const el of root.querySelectorAll('[data-i18n-aria-label]')) el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  for (const el of root.querySelectorAll('[data-i18n-title]')) { el.title = t(el.dataset.i18nTitle); el.setAttribute('aria-label', el.title); }
  document.documentElement.lang = chrome.i18n.getUILanguage();
}
