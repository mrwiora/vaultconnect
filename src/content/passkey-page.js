// SPDX-License-Identifier: AGPL-3.0-or-later
// Runs in the page's own world (registered only while "Passkeys" is enabled). Hands passkey requests from
// navigator.credentials to VaultConnect via the bridge script; everything else, and every request VaultConnect
// declines, goes to the browser's own implementation unchanged. Holds no secrets: the background builds the
// response with the origin the browser reports, and only after the user confirmed in VaultConnect's window.
(() => {
  const cc = navigator.credentials;
  if (!cc?.get || !cc?.create) return;
  const native = { get: cc.get.bind(cc), create: cc.create.bind(cc) };
  const CH = 'vaultconnect-passkey';
  const waiting = new Map();

  const bytes = (v) => (v instanceof ArrayBuffer ? new Uint8Array(v)
    : ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : null);
  const b64u = (v) => {
    const b = bytes(v);
    if (!b) throw new TypeError('Expected a BufferSource');
    let s = '';
    for (const x of b) s += String.fromCharCode(x);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const buf = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)).buffer;

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || d?.channel !== CH || d.dir !== 'to-page') return;
    const w = waiting.get(d.id);
    if (!w) return;
    if (d.ack) { w.acked = true; return; }
    waiting.delete(d.id);
    w.resolve(d.response ?? { result: 'fallback' });
  });

  function ask(kind, options, signal) {
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const w = { resolve, acked: false };
      waiting.set(id, w);
      window.postMessage({ channel: CH, dir: 'to-ext', id, kind, options }, location.origin);
      // No bridge (extension reloaded or disabled): behave as if VaultConnect were not installed.
      setTimeout(() => { if (!w.acked && waiting.delete(id)) resolve({ result: 'fallback' }); }, 1500);
      signal?.addEventListener('abort', () => {
        if (!waiting.delete(id)) return;
        window.postMessage({ channel: CH, dir: 'to-ext', id, kind: 'abort' }, location.origin);
        resolve({ result: 'error', name: 'AbortError', message: 'The operation was aborted.' });
      }, { once: true });
    });
  }

  // The browser's own dialog needs the page focused; VaultConnect's window may just have closed.
  const focused = async () => { for (let i = 0; i < 20 && !document.hasFocus(); i++) await new Promise((r) => setTimeout(r, 50)); };

  const define = (o, props) => {
    for (const [k, value] of Object.entries(props)) Object.defineProperty(o, k, { value, enumerable: true });
    return o;
  };
  const proto = (C) => (typeof C === 'function' ? C.prototype : Object.prototype);

  function credential(c, response, responseJson) {
    return define(Object.create(proto(window.PublicKeyCredential)), {
      id: c.id, rawId: buf(c.rawId), type: 'public-key', authenticatorAttachment: 'platform', response,
      getClientExtensionResults: () => JSON.parse(JSON.stringify(c.extensions ?? {})),
      toJSON: () => ({ id: c.id, rawId: c.rawId, type: 'public-key', authenticatorAttachment: 'platform',
        clientExtensionResults: c.extensions ?? {}, response: responseJson }),
    });
  }

  function attestation(c) {
    const response = define(Object.create(proto(window.AuthenticatorAttestationResponse)), {
      clientDataJSON: buf(c.clientDataJSON), attestationObject: buf(c.attestationObject),
      getTransports: () => [...c.transports], getAuthenticatorData: () => buf(c.authenticatorData),
      getPublicKey: () => buf(c.publicKey), getPublicKeyAlgorithm: () => c.publicKeyAlgorithm,
    });
    return credential(c, response, { clientDataJSON: c.clientDataJSON, attestationObject: c.attestationObject,
      authenticatorData: c.authenticatorData, transports: [...c.transports], publicKey: c.publicKey, publicKeyAlgorithm: c.publicKeyAlgorithm });
  }

  function assertion(c) {
    const response = define(Object.create(proto(window.AuthenticatorAssertionResponse)), {
      clientDataJSON: buf(c.clientDataJSON), authenticatorData: buf(c.authenticatorData), signature: buf(c.signature),
      userHandle: c.userHandle ? buf(c.userHandle) : null,
    });
    return credential(c, response, { clientDataJSON: c.clientDataJSON, authenticatorData: c.authenticatorData,
      signature: c.signature, userHandle: c.userHandle });
  }

  async function settle(r, fallback, build) {
    if (r.result === 'credential') return build(r.credential);
    if (r.result === 'error') throw new DOMException(r.message, r.name);
    await focused();
    return fallback();
  }

  const ids = (list) => (Array.isArray(list) ? list : []).map((c) => ({ type: c?.type, id: b64u(c?.id) }));

  cc.create = function create(options) {
    const pk = options?.publicKey;
    if (!pk) return native.create(options);
    if (options.signal?.aborted) return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
    let o;
    try {
      const sel = pk.authenticatorSelection;
      o = {
        rp: { id: pk.rp?.id, name: pk.rp?.name }, challenge: b64u(pk.challenge), timeout: pk.timeout,
        user: { id: b64u(pk.user?.id), name: pk.user?.name, displayName: pk.user?.displayName },
        pubKeyCredParams: (pk.pubKeyCredParams ?? []).map((p) => ({ type: p?.type, alg: p?.alg })),
        excludeCredentials: ids(pk.excludeCredentials),
        authenticatorSelection: sel ? { authenticatorAttachment: sel.authenticatorAttachment, residentKey: sel.residentKey,
          requireResidentKey: !!sel.requireResidentKey, userVerification: sel.userVerification } : undefined,
        extensions: { credProps: !!pk.extensions?.credProps },
      };
    } catch { return native.create(options); }
    return ask('create', o, options.signal).then((r) => settle(r, () => native.create(options), attestation));
  };

  cc.get = function get(options) {
    const pk = options?.publicKey;
    // Conditional (autofill) requests stay with the browser; VaultConnect answers explicit sign-in requests.
    if (!pk || options.mediation === 'conditional') return native.get(options);
    if (options.signal?.aborted) return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
    let o;
    try {
      o = { challenge: b64u(pk.challenge), timeout: pk.timeout, rpId: pk.rpId, allowCredentials: ids(pk.allowCredentials),
        userVerification: pk.userVerification };
    } catch { return native.get(options); }
    return ask('get', o, options.signal).then((r) => settle(r, () => native.get(options), assertion));
  };

  // Sites ask this before offering "create a passkey". VaultConnect claims a user-verifying authenticator only
  // while it really verifies (fresh master password / security key) also for "preferred" requests; otherwise,
  // and whenever the extension does not answer, the browser's own answer stands.
  const PKC = window.PublicKeyCredential;
  if (PKC?.isUserVerifyingPlatformAuthenticatorAvailable) {
    const nativeUvpaa = PKC.isUserVerifyingPlatformAuthenticatorAvailable.bind(PKC);
    Object.defineProperty(PKC, 'isUserVerifyingPlatformAuthenticatorAvailable', {
      value: function isUserVerifyingPlatformAuthenticatorAvailable() {
        return ask('uvpaa', {}).then((r) => (r?.result === 'uvpaa' && r.available === true ? true : nativeUvpaa()));
      },
      configurable: true, writable: true,
    });
  }
})();
