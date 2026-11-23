// SPDX-License-Identifier: AGPL-3.0-or-later
// Injected on demand with chrome.scripting.executeScript. Must be self-contained (it is serialised).

export function fillPage(expectedOrigin, username, password) {
  // The tab may have navigated between the user's click and injection.
  if (location.origin !== expectedOrigin) return { error: 'Page changed, fill aborted' };

  // Only fields a person can actually see: not hidden by an ancestor (opacity/visibility/display),
  // not tiny, not moved off the page. Hidden fields are a classic way to harvest autofilled passwords.
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 10 || r.height < 8) return false;
    if (r.right + scrollX <= 0 || r.bottom + scrollY <= 0) return false; // off-screen to the left/top
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
  };
  const usable = (el) => !el.disabled && !el.readOnly && !el.hasAttribute('data-bwignore') && visible(el);
  const textLike = (el) => ['text', 'email', 'tel', ''].includes((el.getAttribute('type') ?? '').toLowerCase()) || el.type === 'text';

  // Include inputs inside open shadow roots.
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('input')) all.push(el);
    for (const host of root.querySelectorAll('*')) if (host.shadowRoot) walk(host.shadowRoot);
  };
  walk(document);
  const inputs = all.filter(usable);

  const focused = document.activeElement instanceof HTMLInputElement && usable(document.activeElement) ? document.activeElement : null;
  const pwFields = inputs.filter((i) => i.type === 'password');
  const pwField = focused?.type === 'password' ? focused : pwFields.find((i) => i.autocomplete !== 'new-password') ?? pwFields[0] ?? null;

  let userField = null;
  if (focused && focused !== pwField && textLike(focused)) userField = focused;
  else if (pwField) {
    const scope = pwField.form ? inputs.filter((i) => i.form === pwField.form) : inputs;
    const idx = scope.indexOf(pwField);
    for (let i = idx - 1; i >= 0; i--) if (textLike(scope[i])) { userField = scope[i]; break; }
  } else {
    const hint = /user|email|login|account|ident|name/i;
    userField = inputs.find((i) => textLike(i) && (i.autocomplete === 'username' || i.autocomplete === 'email' || hint.test(`${i.name} ${i.id} ${i.placeholder}`))) ?? null;
  }

  const setValue = (el, v) => {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  };

  let filledUser = false, filledPw = false;
  if (userField && username) { setValue(userField, username); filledUser = true; }
  if (pwField && password) { setValue(pwField, password); filledPw = true; }
  (pwField ?? userField)?.focus();
  return { user: filledUser, password: filledPw };
}
