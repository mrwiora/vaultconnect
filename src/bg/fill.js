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
  // Field classification, first match wins (the same rules as the Android app's FormParser): a one-time code
  // field is recognised before anything else, so it is never taken for the username ("login_otp" is a code field).
  const OTP_WORDS = /(^|[^a-z])(otp|totp|2fa|mfa)([^a-z]|$)|one[-_ ]?time|onetime|verification[-_ ]?code|auth(entication)?[-_ ]?code|authenticator|security[-_ ]?code|sms[-_ ]?code|two[-_ ]?factor|bestätigungscode|sicherheitscode|einmal/;
  const CODE_WORD = /code|token|(^|[^a-z])pin([^a-z]|$)/;
  const NOT_CODE = /zip|post|plz|promo|coupon|voucher|gutschein|country|area|vorwahl|captcha/;
  const USER_WORDS = /user|e-?mail|(^|[^a-z])mail([^a-z]|$)|login|account|ident|benutzer|anmelde|kennung/;
  /** 'otp' | 'password' | 'username' | 'text' | null (not a field VaultConnect fills). */
  const classify = (el) => {
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    const ac = (el.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/);
    const words = `${el.name} ${el.id} ${el.placeholder ?? ''} ${el.getAttribute('aria-label') ?? ''}`.toLowerCase();
    const numeric = type === 'number' || type === 'tel' || (el.getAttribute('inputmode') ?? '').toLowerCase() === 'numeric';
    const maxLen = el.maxLength > 0 ? el.maxLength : 0;
    if (ac.includes('one-time-code') || OTP_WORDS.test(words)) return 'otp';
    if (type !== 'password' && CODE_WORD.test(words) && !NOT_CODE.test(words) && (numeric || (maxLen >= 4 && maxLen <= 8))) return 'otp';
    if (type === 'password') return 'password';
    if (!['text', 'email', 'tel', ''].includes(type)) return null;
    if (ac.includes('username') || ac.includes('email') || type === 'email' || USER_WORDS.test(words)) return 'username';
    return 'text';
  };

  // Include inputs inside open shadow roots.
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('input')) all.push(el);
    for (const host of root.querySelectorAll('*')) if (host.shadowRoot) walk(host.shadowRoot);
  };
  walk(document);
  const inputs = all.filter(usable);

  const kinds = new Map(inputs.map((i) => [i, classify(i)]));
  const focused = document.activeElement instanceof HTMLInputElement && usable(document.activeElement) ? document.activeElement : null;
  const pwFields = inputs.filter((i) => kinds.get(i) === 'password');
  const pwField = focused && kinds.get(focused) === 'password' ? focused : pwFields.find((i) => i.autocomplete !== 'new-password') ?? pwFields[0] ?? null;
  // The username goes into a username field, or a plain text field when the form has none; never into a one-time
  // code field. The focused field is preferred under the same rule ("first name" next to an email field: no).
  const hasUserField = inputs.some((i) => kinds.get(i) === 'username');
  const userish = (el) => kinds.get(el) === 'username' || (kinds.get(el) === 'text' && !hasUserField);

  let userField = null;
  if (focused && focused !== pwField && userish(focused)) userField = focused;
  else if (pwField) {
    const scope = pwField.form ? inputs.filter((i) => i.form === pwField.form) : inputs;
    const before = scope.slice(0, scope.indexOf(pwField));
    userField = before.findLast((i) => kinds.get(i) === 'username') ?? before.findLast((i) => kinds.get(i) === 'text') ?? null;
  } else {
    userField = inputs.find((i) => kinds.get(i) === 'username') ?? null;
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
