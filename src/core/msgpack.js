// SPDX-License-Identifier: AGPL-3.0-or-later
// Minimal MessagePack decoder + SignalR binary framing (enough for Vaultwarden notifications).

const td = new TextDecoder();

export function decodeMsgpack(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const u8 = () => bytes[pos++];
  const str = (n) => { const s = td.decode(bytes.subarray(pos, pos + n)); pos += n; return s; };
  const bin = (n) => { const b = bytes.slice(pos, pos + n); pos += n; return b; };
  const arr = (n) => { const a = []; for (let i = 0; i < n; i++) a.push(read()); return a; };
  const map = (n) => { const o = {}; for (let i = 0; i < n; i++) { const k = read(); o[k] = read(); } return o; };
  const ext = (n) => { const type = view.getInt8(pos++); const data = bin(n); return type === -1 ? timestamp(data) : { ext: type, data }; };
  const timestamp = (d) => {
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    if (d.length === 4) return new Date(v.getUint32(0) * 1000);
    if (d.length === 8) { const hi = v.getUint32(0), lo = v.getUint32(4); return new Date(((hi & 0x3) * 2 ** 32 + lo) * 1000 + (hi >>> 2) / 1e6); }
    if (d.length === 12) return new Date(Number(v.getBigInt64(4)) * 1000 + v.getUint32(0) / 1e6);
    return null;
  };
  const be = (fn, n) => { const v = view[fn](pos); pos += n; return v; };

  function read() {
    const b = u8();
    if (b <= 0x7f) return b;
    if (b >= 0xe0) return b - 0x100;
    if ((b & 0xf0) === 0x80) return map(b & 0x0f);
    if ((b & 0xf0) === 0x90) return arr(b & 0x0f);
    if ((b & 0xe0) === 0xa0) return str(b & 0x1f);
    switch (b) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: return bin(u8());
      case 0xc5: return bin(be('getUint16', 2));
      case 0xc6: return bin(be('getUint32', 4));
      case 0xc7: return ext(u8());
      case 0xc8: return ext(be('getUint16', 2));
      case 0xc9: return ext(be('getUint32', 4));
      case 0xca: return be('getFloat32', 4);
      case 0xcb: return be('getFloat64', 8);
      case 0xcc: return u8();
      case 0xcd: return be('getUint16', 2);
      case 0xce: return be('getUint32', 4);
      case 0xcf: return Number(be('getBigUint64', 8));
      case 0xd0: return be('getInt8', 1);
      case 0xd1: return be('getInt16', 2);
      case 0xd2: return be('getInt32', 4);
      case 0xd3: return Number(be('getBigInt64', 8));
      case 0xd4: return ext(1);
      case 0xd5: return ext(2);
      case 0xd6: return ext(4);
      case 0xd7: return ext(8);
      case 0xd8: return ext(16);
      case 0xd9: return str(u8());
      case 0xda: return str(be('getUint16', 2));
      case 0xdb: return str(be('getUint32', 4));
      case 0xdc: return arr(be('getUint16', 2));
      case 0xdd: return arr(be('getUint32', 4));
      case 0xde: return map(be('getUint16', 2));
      case 0xdf: return map(be('getUint32', 4));
      default: throw new Error(`Unsupported msgpack byte 0x${b.toString(16)}`);
    }
  }
  return read();
}

/** Split a SignalR binary frame (varint length-prefixed messages) and decode each one. */
export function decodeSignalRFrames(bytes) {
  const out = [];
  let pos = 0;
  while (pos < bytes.length) {
    let len = 0, shift = 0, b;
    do { b = bytes[pos++]; len |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80 && shift < 35);
    out.push(decodeMsgpack(bytes.subarray(pos, pos + len)));
    pos += len;
  }
  return out;
}

/** SignalR ping message [6], length-prefixed. */
export const SIGNALR_PING = Uint8Array.of(0x02, 0x91, 0x06);
