// A throwaway Vaultwarden for the end-to-end tests: Docker container on https://vault.localhost (random free
// port), login rate limit lifted, sign-ups allowed, data only inside the container (removed on stop). Accounts
// are created with VaultConnect's own crypto, plus the data the suites expect: an organisation with a writable
// collection and two logins.
//
// HTTPS like a real server: the security-key login frames the server's page, which both browsers refuse over
// plain http. A throwaway CA (openssl, 2 days) signs a certificate for vault.localhost; Node, Chromium
// (VAULTCONNECT_TEST_SPKI) and Firefox (VAULTCONNECT_TEST_CA, added to the test profile with NSS certutil) trust it.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { X509Certificate } from 'node:crypto';
import net from 'node:net';
import { VaultwardenApi } from '../../src/core/api.js';
import {
  makeMasterKey, hashMasterPassword, stretchMasterKey, encrypt, SymmetricKey, randomBytes, b64encode,
} from '../../src/core/crypto.js';
import { encryptNewLogin } from '../../src/core/vault.js';
import { sleep } from './common.mjs';

const run = promisify(execFile);
export const IMAGE = 'vaultwarden/server:1.37.5'; // same version as the production server (2026-11)
const KDF = { kdfType: 0, iterations: 600000 }; // PBKDF2 default: fast enough for many logins

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
  s.on('error', rej);
});

export const HOST = 'vault.localhost'; // this computer (RFC 6761); plain "localhost" is refused as WebAuthn rp in frames

/** Throwaway CA + server certificate; returns { dir, caFile, spki } (spki: base64 SHA-256 of the server key). */
async function makeCertificates() {
  const dir = await mkdtemp(join(tmpdir(), 'vaultconnect-test-tls-'));
  const f = (n) => join(dir, n);
  const ossl = (...a) => run('openssl', a);
  await ossl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '2',
    '-keyout', f('ca.key'), '-out', f('ca.pem'), '-subj', '/CN=VaultConnect test CA (throwaway)',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign');
  await ossl('req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
    '-keyout', f('server.key'), '-out', f('server.csr'), '-subj', `/CN=${HOST}`);
  await writeFile(f('ext.cnf'), `subjectAltName=DNS:${HOST}\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n`);
  await ossl('x509', '-req', '-in', f('server.csr'), '-CA', f('ca.pem'), '-CAkey', f('ca.key'), '-CAcreateserial',
    '-days', '2', '-extfile', f('ext.cnf'), '-out', f('server.pem'));
  const pub = new X509Certificate(await readFile(f('server.pem'))).publicKey.export({ type: 'spki', format: 'der' });
  const spki = Buffer.from(await crypto.subtle.digest('SHA-256', pub)).toString('base64');
  return { dir, caFile: f('ca.pem'), spki };
}

/** Start the container; returns { url, name, caFile, spki, env, stop() } (env: what the suites need to trust it). */
export async function startServer({ log = () => {} } = {}) {
  const certs = await makeCertificates();
  // This process (account setup) trusts the CA; the suites get it through NODE_EXTRA_CA_CERTS.
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), await readFile(certs.caFile, 'utf8')]);
  // A free port can be taken by another test run between probing it and Docker binding it: try another one.
  let port, url, name;
  for (let attempt = 1; ; attempt++) {
    port = await freePort();
    url = `https://${HOST}:${port}`;
    name = `vaultconnect-test-${port}-${process.pid}`;
    try {
      await startContainer(name, port, url, certs);
      break;
    } catch (e) {
      await run('docker', ['rm', '-f', name]).catch(() => {});
      if (attempt >= 3 || !/port is already allocated|address already in use/i.test(String(e.stderr ?? e.message))) {
        await rm(certs.dir, { recursive: true, force: true });
        throw e;
      }
    }
  }
  const stop = async () => { await run('docker', ['rm', '-f', name]).catch(() => {}); await rm(certs.dir, { recursive: true, force: true }); };
  const env = { NODE_EXTRA_CA_CERTS: certs.caFile, VAULTCONNECT_TEST_CA: certs.caFile, VAULTCONNECT_TEST_SPKI: certs.spki };
  for (let i = 0; i < 120; i++) {
    const ok = await fetch(`${url}/alive`).then((r) => r.ok, () => false);
    if (ok) { log(`local Vaultwarden ${IMAGE} on ${url}`); return { url, name, ...certs, env, stop }; }
    await sleep(500);
  }
  const { stdout } = await run('docker', ['logs', '--tail', '20', name]).catch(() => ({ stdout: '' }));
  await stop();
  throw new Error(`local Vaultwarden did not start:\n${stdout}`);
}

function startContainer(name, port, url, certs) {
  return run('docker', ['run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${port}:80`, '-p', `[::1]:${port}:80`, // both loopbacks
    '-v', `${certs.dir}:/ssl:ro`, '-e', 'ROCKET_TLS={certs="/ssl/server.pem",key="/ssl/server.key"}',
    '-e', `DOMAIN=${url}`, // WebAuthn (2FA) is bound to this origin
    '-e', 'SIGNUPS_ALLOWED=true', '-e', 'SIGNUPS_VERIFY=false',
    '-e', 'LOGIN_RATELIMIT_SECONDS=1', '-e', 'LOGIN_RATELIMIT_MAX_BURST=1000',
    '-e', 'UNAUTHENTICATED_RATELIMIT_SECONDS=1', '-e', 'UNAUTHENTICATED_RATELIMIT_MAX_BURST=1000', // prelogin and the like
    '-e', 'I_REALLY_WANT_VOLATILE_STORAGE=true', // no volume: everything goes with the container
    IMAGE]);
}

async function json(res, what) {
  const text = await res.text();
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/** RSA key pair for an account or organisation: { publicKey (b64 SPKI), privateKey (pkcs8 bytes) }. */
async function rsaPair() {
  const p = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-1' }, true, ['encrypt', 'decrypt']);
  return {
    publicKey: b64encode(new Uint8Array(await crypto.subtle.exportKey('spki', p.publicKey))),
    privateKey: new Uint8Array(await crypto.subtle.exportKey('pkcs8', p.privateKey)),
    encryptFor: async (raw) => `4.${b64encode(new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, p.publicKey, raw)))}`,
  };
}

/**
 * Create an account with a random password, two organisations (Test Family: two writable collections; Test Work:
 * one) and two logins. `seed: false`: the account only (store screenshots bring their own demo data).
 * @returns {{ server, email, password }} for VAULTCONNECT_SERVER / VAULTCONNECT_EMAIL / VAULTCONNECT_PASSWORD
 */
export async function createAccount(server, email, { seed = true } = {}) {
  email = email.toLowerCase();
  const password = b64encode(randomBytes(18)); // random per run, never written anywhere
  const masterKey = await makeMasterKey(password, email, KDF);
  const userKeyRaw = randomBytes(64);
  const userKey = SymmetricKey.fromBytes(userKeyRaw);
  const user = await rsaPair();
  // Vaultwarden 1.37: two steps; without a mail server the first one returns the verification token itself.
  const post = (path, body) => fetch(`${server}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const token = await (await post('/identity/accounts/register/send-verification-email', { email, name: email.split('@')[0], receiveMarketingEmails: false })).text();
  await json(await post('/identity/accounts/register/finish', {
    email, emailVerificationToken: token.replace(/^"|"$/g, ''), masterPasswordHint: null,
    masterPasswordHash: await hashMasterPassword(masterKey, password),
    userSymmetricKey: await encrypt(userKeyRaw, await stretchMasterKey(masterKey)),
    userAsymmetricKeys: { publicKey: user.publicKey, encryptedPrivateKey: await encrypt(user.privateKey, userKey) },
    kdf: KDF.kdfType, kdfIterations: KDF.iterations,
  }), 'register');

  if (!seed) return { server, email, password };
  // Seed data, through the API as a client would.
  const api = new VaultwardenApi({ baseUrl: server, device: { type: 2, identifier: crypto.randomUUID(), name: 'vaultconnect-test-setup' } });
  await api.login(email, await hashMasterPassword(masterKey, password));
  const userId = JSON.parse(Buffer.from(api.tokens.accessToken.split('.')[1], 'base64url')).sub;
  const authed = async (method, path, body) => json(await fetch(`${server}${path}`, {
    method, headers: { authorization: `Bearer ${await api.accessToken()}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }), `${method} ${path}`);

  const orgKeyRaw = randomBytes(64);
  const orgKey = SymmetricKey.fromBytes(orgKeyRaw);
  const org = await rsaPair();
  const created = await authed('POST', '/api/organizations', {
    name: 'Test Family', billingEmail: email, planType: 0,
    key: await user.encryptFor(orgKeyRaw),
    collectionName: await encrypt('Shared', orgKey),
    keys: { publicKey: org.publicKey, encryptedPrivateKey: await encrypt(org.privateKey, orgKey) },
  });
  // A second collection (the Organize tab adds items to more than one)
  await authed('POST', `/api/organizations/${created.id}/collections`, { name: await encrypt('Streaming', orgKey), externalId: null, groups: [], users: [] });
  // A second organisation (items move out of one into the other)
  const workKeyRaw = randomBytes(64);
  const workOrg = await rsaPair();
  await authed('POST', '/api/organizations', {
    name: 'Test Work', billingEmail: email, planType: 0,
    key: await user.encryptFor(workKeyRaw),
    collectionName: await encrypt('Projects', SymmetricKey.fromBytes(workKeyRaw)),
    keys: { publicKey: workOrg.publicKey, encryptedPrivateKey: await encrypt(workOrg.privateKey, SymmetricKey.fromBytes(workKeyRaw)) },
  });
  // "Hello": the Chromium suite searches for it (popup search and selection).
  for (const item of [
    { name: 'Hello', username: 'hello-user', password: 'hello-pw', uris: [{ uri: 'https://hello.example' }] },
    { name: 'Seed login', username: 'seed', password: 'seed-pw', uris: [{ uri: 'https://seed.example' }] },
  ]) await api.createCipher(await encryptNewLogin(item, userKey, { userId }));
  return { server, email, password };
}
