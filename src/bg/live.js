// SPDX-License-Identifier: AGPL-3.0-or-later
// Live sync: Vaultwarden notification hub (SignalR over WebSocket, MessagePack protocol).
// The hub only says *that* something changed; VaultConnect then pulls /api/sync.
// Our own pings every 20 s keep the connection (and Chrome's service worker) alive while unlocked.

import { decodeSignalRFrames, SIGNALR_PING } from '../core/msgpack.js';

export const NotificationType = Object.freeze({
  SyncCipherUpdate: 0, SyncCipherCreate: 1, SyncLoginDelete: 2, SyncFolderDelete: 3, SyncCiphers: 4,
  SyncVault: 5, SyncOrgKeys: 6, SyncFolderCreate: 7, SyncFolderUpdate: 8, SyncCipherDelete: 9,
  SyncSettings: 10, LogOut: 11,
});

const PING_MS = 20_000;
const TYPE_NAMES = Object.fromEntries(Object.entries(NotificationType).map(([k, v]) => [v, k]));

export class LiveSync {
  /**
   * @param {{ connectInfo: () => Promise<{base:string, token:string}>, onChange: (type:number, payload:any) => void,
   *           onLogout: () => void, onReconnect: () => void, onState?: () => void }} handlers
   */
  constructor(handlers) {
    this.h = handlers;
    this.ws = null;
    this.running = false;
    this.ping = null;
    this.retry = 0;
    this.retryTimer = null;
    this.connected = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.#connect();
  }

  stop() {
    this.running = false;
    clearTimeout(this.retryTimer);
    clearInterval(this.ping);
    this.ws?.close();
    this.ws = null;
    this.connected = false;
    this.h.onState?.();
  }

  async #connect() {
    if (!this.running) return;
    let info;
    try { info = await this.h.connectInfo(); } catch { return this.#scheduleRetry(); }
    const url = `${info.base.replace(/^http/, 'ws')}/notifications/hub?access_token=${encodeURIComponent(info.token)}`;
    this.h.log?.('connecting to notification hub');
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    let handshakeDone = false;

    ws.onopen = () => ws.send(`${JSON.stringify({ protocol: 'messagepack', version: 1 })}\x1e`);
    ws.onmessage = (ev) => {
      const bytes = typeof ev.data === 'string' ? new TextEncoder().encode(ev.data) : new Uint8Array(ev.data);
      if (!handshakeDone) {
        // Handshake response is JSON "{}\x1e" (or {"error":...}).
        const text = new TextDecoder().decode(bytes);
        if (!text.startsWith('{')) return;
        if (text.includes('"error"')) { this.h.log?.('handshake refused by server'); ws.close(); return; }
        handshakeDone = true;
        const wasReconnect = this.retry > 0;
        this.retry = 0;
        this.connected = true;
        clearInterval(this.ping);
        this.ping = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(SIGNALR_PING); }, PING_MS);
        this.h.log?.('connected (handshake ok)');
        this.h.onState?.();
        if (wasReconnect) this.h.onReconnect();
        return;
      }
      let msgs;
      try { msgs = decodeSignalRFrames(bytes); } catch { return; }
      for (const m of msgs) {
        // Invocation: [1, headers, invocationId, target, [args...]]
        if (Array.isArray(m) && m[0] === 1 && m[3] === 'ReceiveMessage') {
          const n = m[4]?.[0];
          if (!n) continue;
          this.h.log?.(`notification ${TYPE_NAMES[n.Type] ?? n.Type}`, { id: n.Payload?.Id ?? null, orgId: n.Payload?.OrganizationId ?? null });
          if (n.Type === NotificationType.LogOut) this.h.onLogout();
          else this.h.onChange(n.Type, n.Payload);
        }
        // [7, error, allowReconnect] = server close; [6] = ping; ignore others.
      }
    };
    ws.onclose = (ev) => {
      this.h.log?.('connection closed', { code: ev?.code ?? null, wanted: !this.running });
      clearInterval(this.ping);
      this.connected = false;
      if (this.ws === ws) this.ws = null;
      this.h.onState?.();
      this.#scheduleRetry();
    };
  }

  #scheduleRetry() {
    if (!this.running) return;
    const delay = Math.min(60_000, 2000 * 2 ** this.retry++);
    this.h.log?.('reconnect scheduled', { inMs: delay });
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.#connect(), delay);
  }
}
