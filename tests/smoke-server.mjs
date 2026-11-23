// Live check against a Vaultwarden server. Credentials come from the environment only:
//   VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL, VAULTCONNECT_PASSWORD [, VAULTCONNECT_TOTP]
// Prints structure and counts, never secrets.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { VaultwardenApi, DeviceType, TwoFactorRequiredError } from '../src/core/api.js';
import { deriveLogin, unwrapUserKey, KeyRing, masterPasswordUnlockData } from '../src/core/account.js';
import { indexEntry, loginSecrets } from '../src/core/vault.js';
import { makeMasterKey } from '../src/core/crypto.js';

const { VAULTCONNECT_SERVER: server, VAULTCONNECT_EMAIL: email, VAULTCONNECT_PASSWORD: password, VAULTCONNECT_TOTP: totp } = process.env;
if (!server || !email || !password) { console.error('Set VAULTCONNECT_SERVER, VAULTCONNECT_EMAIL, VAULTCONNECT_PASSWORD'); process.exit(2); }

const devFile = new URL('../.local/device.json', import.meta.url);
let device;
try { device = JSON.parse(await readFile(devFile, 'utf8')); } catch {
  device = { type: DeviceType.ChromeExtension, identifier: crypto.randomUUID(), name: 'vaultconnect-dev' };
  await mkdir(new URL('../.local/', import.meta.url), { recursive: true });
  await writeFile(devFile, JSON.stringify(device), { mode: 0o600 });
}

const api = new VaultwardenApi({ baseUrl: server, device });
const cfg = await api.config();
console.log('server:', cfg.server?.name, 'compat version', cfg.version);

const pre = await api.prelogin(email);
console.log('kdf:', pre.kdf, 'salt from server:', pre.salt !== null);

const { masterKey, serverHash } = await deriveLogin(email, password, pre);
let tok;
try {
  tok = await api.login(email, serverHash);
} catch (e) {
  if (!(e instanceof TwoFactorRequiredError)) throw e;
  console.log('2FA required, providers:', e.providers);
  if (!totp) { console.error('Set VAULTCONNECT_TOTP'); process.exit(3); }
  tok = await api.login(email, serverHash, { token: totp, provider: 0 });
}
console.log('token response keys:', Object.keys(tok).sort().join(', '));

const mpu = masterPasswordUnlockData(tok, email);
console.log('MasterPasswordUnlock data in token response:', !!mpu, mpu ? { salt: mpu.salt === email.toLowerCase() ? '(email)' : '(custom)', kdf: mpu.kdf } : '');

const userKey = await unwrapUserKey(mpu ? await makeMasterKey(password, mpu.salt, mpu.kdf) : masterKey, mpu?.wrappedUserKey ?? tok.key);
console.log('user key unwrapped: ok');

const sync = await api.sync();
const ring = new KeyRing(userKey);
const { failures } = await ring.loadFromSync(sync);
console.log('account V2 encryption:', ring.v2, '| orgs:', sync.profile.organizations?.length ?? 0, '| org key failures:', failures);
console.log('sync top-level keys:', Object.keys(sync).sort().join(', '));
console.log('profile keys:', Object.keys(sync.profile).sort().join(', '));

// EncString type histogram over the whole sync response
const hist = {};
JSON.stringify(sync, (k, v) => {
  if (typeof v === 'string') { const m = /^(\d)\.[A-Za-z0-9+/=_-]+(\|[A-Za-z0-9+/=_-]+){0,2}$/.exec(v); if (m) hist[m[1]] = (hist[m[1]] ?? 0) + 1; }
  return v;
});
console.log('EncString types in sync:', hist);

console.log('ciphers:', sync.ciphers.length, 'folders:', sync.folders?.length ?? 0, 'collections:', sync.collections?.length ?? 0);
for (const c of sync.ciphers) {
  const e = await indexEntry(c, ring);
  const s = e.type === 1 ? await loginSecrets(c, ring) : null;
  console.log(' -', { name: e.name, type: e.type, org: !!e.organizationId, perCipherKey: !!c.key, uris: e.uris, username: s?.username, passwordLength: s?.password?.length ?? null, totp: e.hasTotp, passkeys: e.passkeys, cipherKeys: Object.keys(c).sort().join(',') });
}
