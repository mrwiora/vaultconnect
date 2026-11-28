# Privacy policy — VaultConnect browser extension

Effective: 28 November 2026

VaultConnect is a client for password servers that speak the Bitwarden protocol, such as
[Vaultwarden](https://github.com/dani-garcia/vaultwarden). You choose the server; VaultConnect connects your
browser to it. The VaultConnect project runs **no servers of its own and receives no data from you**: no account
with us, no analytics, no telemetry, no advertising, no tracking, no third parties.

## In short

- **Everything VaultConnect stores is stored on your own device**, in your browser's storage for the extension.
  Nothing is stored on any other server.
- The only server VaultConnect talks to is **the Vaultwarden (or Bitwarden-compatible) server you choose**.
- Your vault leaves your device **only encrypted**, and only to that server, as in every Bitwarden-compatible
  client. Your master password never leaves your device and is never stored.
- On your device, **your vault data and every secret are stored only encrypted**. A few settings that are not
  secret are stored as they are (listed below).
- If you register a security key for unlocking, VaultConnect stores your **vault key encrypted with a secret that
  only your security key can produce** (after its PIN).

## Your server: a service you choose and we rely on

VaultConnect is only the client. The server is operated by you or by a provider you choose. **We do not operate or
control it**, and its own privacy policy and terms apply to the data it holds. VaultConnect trusts that server and
relies on it to store and synchronise your encrypted vault, to check your login and second factor, and to provide
the keys of organisations you belong to. It does not try to detect a server that hands out wrong organisation keys.
It does check what a server could use against you: the key-derivation settings (minimums, and no silent downgrade
compared with what it saw before), the login salt, and settings that would widen where a login is filled.

What VaultConnect sends to your server:

- your e-mail address and a hash derived from your master password (never the master password itself);
- your second factor when the account uses one (authenticator code, or a security-key signature);
- vault items you create or change, encrypted in your browser before sending;
- a device identifier and name, as every Bitwarden-compatible client does;
- a connection for live updates (WebSocket) while you are logged in, if live sync is on.

## What is stored on your device

All of the following stays on the device you use VaultConnect on, in the extension's own storage. Other
extensions and websites cannot read it.

| Data | Form | Removed |
|---|---|---|
| Copy of your vault, as your server sends it | encrypted (as on the server) | on logout |
| Login tokens for your server | encrypted with your vault key (unusable while VaultConnect is locked) | on logout |
| Your vault key, protected by your master password (to unlock without the server) | encrypted | on logout |
| Your vault key, protected by a registered security key (optional, only if you add one) | encrypted with a secret only the key produces after its PIN; stored with the key's credential ID, a random salt, the name you gave it, the date added and the relying party | on logout, or when you remove the key |
| "Remember this device" for two-step login (optional) | encrypted, stored with the server address and e-mail address it belongs to | on uninstall |
| Server address and e-mail address of your account | plain | on logout (the two records above and below keep them until uninstall) |
| Device identifier for your server | plain | on uninstall |
| Settings (lock time, clipboard time, options, generator settings, sites where the in-page key is turned off) | plain | on uninstall |
| Key-derivation settings last seen, per server and e-mail address (protection against downgrades) | plain | on uninstall |

The copy of your vault is stored as the server sends it. It contains what the server itself keeps unencrypted, such
as your name, the names of your organisations, and item types and dates. Everything you enter into items is
encrypted.

**Kept in memory only** (never written to disk; gone when VaultConnect locks or the browser closes): the unlocked
vault key, the decrypted names and website addresses used for search and filling, unsaved edits in the popup, logins
offered for saving, and the debug log (off by default; it leaves the browser only if you copy it yourself).

**Clipboard:** a password or code you copy is removed from the clipboard after the time you set (30 seconds by
default), if the clipboard still holds it.

## Websites

**What VaultConnect reads from websites**, on your device only:

- **The address of the page you are on**, to find the logins saved for that site. It is used in memory only, never
  stored and never sent anywhere.
- **Form fields of the page**, only to fill them when you choose a login, and — if you turn on the save prompt — to
  offer saving the username and password you submit. A login offered for saving is kept in memory only until you
  save it, dismiss it or lock VaultConnect.

**What VaultConnect gives a website**, only when you ask for it: the username, password or one-time code you fill
into that site's form, or — if you turn on passkeys — the standard WebAuthn answer for a passkey you choose. The
on-page features are off until you turn them on.

## Security keys

To unlock with a security key, VaultConnect uses the browser's WebAuthn PRF extension: the key produces a secret
after you enter its PIN, and that secret decrypts the stored vault key. The secret is never stored. Signing in to
your server with a security key as second factor uses the key's signature, which goes to your server.

## Removing your data

- **Log out** (Settings) removes the vault copy, the tokens, the protected vault keys and the registered security
  keys from this device.
  The device identifier, an optional "remember this device" token, the key-derivation record and your settings stay
  until you uninstall the extension.
- **Uninstalling** the extension removes everything it stored.
- Your vault on the server stays there; manage or delete it with your server (for example in its web vault).

## Limited Use

The use of user data by VaultConnect complies with the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including the Limited Use requirements. User data is used only to provide VaultConnect's single purpose — connecting
your browser to your password server and filling your logins — and is not sold, not transferred to anyone else, not
used for advertising, and not used to determine creditworthiness or for lending.

## Changes and contact

Changes to this policy are published with the source code at https://github.com/mrwiora/vaultconnect. Questions:
open an issue there. Please report security problems privately through the repository's security advisories.
