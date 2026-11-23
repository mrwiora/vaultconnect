// SPDX-License-Identifier: AGPL-3.0-or-later
// Which browser VaultConnect runs in (for the few places that differ; see README "Browser differences").
export const IS_FIREFOX = typeof navigator !== 'undefined' && navigator.userAgent.includes('Firefox');
