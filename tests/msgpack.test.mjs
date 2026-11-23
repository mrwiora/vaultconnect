import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeSignalRFrames } from '../src/core/msgpack.js';

// Real SyncCipherCreate notification captured from Vaultwarden (ids are from a test account).
const frame = Buffer.from('e001950180c0ae526563656976654d6573736167659183a9436f6e746578744964d92465636530373963662d336238622d343764352d613335662d353537666163393835353339a45479706501a75061796c6f616485a24964d92438343837353333352d376538392d343265352d623834382d363132363764613130333635a6557365724964d92434633665613537652d356234652d346437312d393632392d303734663334326439613165ae4f7267616e697a6174696f6e4964c0ad436f6c6c656374696f6e496473c0ac5265766973696f6e44617465d7ffb66ee7846afbacd2', 'hex');

test('decodes a Vaultwarden SignalR notification', () => {
  const [m] = decodeSignalRFrames(new Uint8Array(frame));
  assert.equal(m[0], 1);
  assert.equal(m[3], 'ReceiveMessage');
  const n = m[4][0];
  assert.equal(n.Type, 1);
  assert.equal(n.Payload.Id, '84875335-7e89-42e5-b848-61267da10365');
  assert.equal(n.Payload.OrganizationId, null);
  assert.ok(n.Payload.RevisionDate instanceof Date && n.Payload.RevisionDate.getUTCFullYear() >= 2026);
});

test('decodes multiple length-prefixed messages', () => {
  const ping = [0x02, 0x91, 0x06];
  const msgs = decodeSignalRFrames(Uint8Array.from([...ping, ...ping]));
  assert.deepEqual(msgs, [[6], [6]]);
});
