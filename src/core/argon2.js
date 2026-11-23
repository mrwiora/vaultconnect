// SPDX-License-Identifier: AGPL-3.0-or-later
// Argon2id via the vendored hash-wasm build (vendor/hash-wasm, MIT). Static import: service workers
// forbid import(). The UMD bundle registers itself as globalThis.hashwasm.
import '../../vendor/hash-wasm/argon2.umd.min.js';

/**
 * @param {Uint8Array} password
 * @param {Uint8Array} salt
 * @param {number} iterations passes
 * @param {number} memoryKiB memory in KiB
 * @param {number} parallelism lanes
 * @param {number} hashLength output bytes
 * @returns {Promise<Uint8Array>}
 */
export async function argon2id(password, salt, iterations, memoryKiB, parallelism, hashLength) {
  const hw = globalThis.hashwasm;
  if (!hw?.argon2id) throw new Error('Argon2 module not loaded');
  return hw.argon2id({ password, salt, iterations, memorySize: memoryKiB, parallelism, hashLength, outputType: 'binary' });
}
