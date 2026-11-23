// SPDX-License-Identifier: AGPL-3.0-or-later
// Forms with the master password. Browsers' password managers (Firefox) react to a submitted form with a password
// field by offering to save it, so these forms are never submitted: Enter and the buttons run the action directly.

/**
 * Read a password field and empty it at once, before anything is awaited, so nothing is left in the field when
 * the view changes or the window closes.
 */
export function takePassword(input) {
  const value = input.value;
  input.value = '';
  return value;
}

/**
 * Run `action` for a form without submitting it: Enter in one of its fields (no implicit submission) and its
 * submit buttons (made plain buttons) call it directly. A `submit` event (only scripts can still cause one) is
 * cancelled and runs the same action.
 */
export function bindForm(form, action) {
  const run = () => { action(); };
  form.addEventListener('submit', (e) => { e.preventDefault(); run(); });
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || !(e.target instanceof HTMLInputElement)) return;
    if (['checkbox', 'radio', 'button', 'submit'].includes(e.target.type)) return;
    e.preventDefault();
    run();
  });
  for (const b of form.querySelectorAll('button[type=submit], button:not([type])')) {
    b.type = 'button';
    b.addEventListener('click', run);
  }
}
