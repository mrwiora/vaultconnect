// SPDX-License-Identifier: AGPL-3.0-or-later
// Did a submitted login work? The "+" save prompt is offered only after the login form went away: the tab is
// looked at a few times after the submit; a login form that stays or comes back means the login failed.
// Everything looked at here is controlled by the page. It only decides whether a prompt is shown, which the user
// still has to confirm, so a page faking either answer gains nothing it could not get by submitting a form.

export const CONFIRM = {
  pollMs: 500, // between two looks at the tab
  windowMs: 10_000, // after the submit; no answer by then: the capture is dropped
  stable: 2, // looks in a row that must agree (a form re-rendering for a moment is not a result)
};

/**
 * One look at the tab's top document. Runs in the page (chrome.scripting.executeScript serialises it): no
 * closure, nothing from this module. `doc` is the id page.js put on the document the login was typed in (isolated
 * world: the page can neither read nor set it), so a navigation (a new document) is told from a single-page app
 * that changed its own document.
 */
export function probeLoginFields(doc) {
  const original = window.__vaultconnectLoginDoc === doc;
  if (document.readyState !== 'complete') return { ready: false, original };
  const secret = (el) => el.type === 'password' || /(^|\s)(current|new)-password(\s|$)/i.test(el.getAttribute('autocomplete') ?? '');
  const shown = (el) => {
    if (el.disabled || !el.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    return el.checkVisibility ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : getComputedStyle(el).visibility !== 'hidden';
  };
  return { ready: true, original, password: [...document.querySelectorAll('input')].some((el) => secret(el) && shown(el)) };
}

export const startLooking = () => ({ gone: 0, shown: 0 });

/**
 * Folds one look into the state. verdict: 'confirmed' (no login field, `stable` looks in a row), 'failed'
 * (another document shows a login field, `stable` looks in a row) or null (keep looking). A look that could not
 * be taken (null: navigating, no access) or a document still loading counts for nothing. The original document
 * keeping its field is not a failure: the request may still be on its way.
 */
export function nextLook(st, look, stable = CONFIRM.stable) {
  if (!look?.ready) return { st, verdict: null };
  const s = { ...st };
  if (look.password) { s.gone = 0; s.shown = look.original ? 0 : s.shown + 1; } else { s.shown = 0; s.gone += 1; }
  const verdict = s.gone >= stable ? 'confirmed' : s.shown >= stable ? 'failed' : null;
  return { st: s, verdict };
}
