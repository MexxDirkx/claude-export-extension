import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToBase64, base64ToBytes, base64Parts, PART_BYTES } from '../src/core/base64.js';
import { createZip } from '../src/core/zip.js';

// What chrome.runtime.sendMessage does to a payload on its way to another
// extension context.
const overTheWire = (message) => JSON.parse(JSON.stringify(message));

test('round-trips every byte value', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
});

test('round-trips an empty buffer', () => {
  assert.equal(bytesToBase64(new Uint8Array(0)), '');
  assert.deepEqual(base64ToBytes(''), new Uint8Array(0));
});

test('round-trips a buffer larger than one encoding chunk', () => {
  const bytes = Uint8Array.from({ length: 200_000 }, (_, i) => (i * 31 + 7) % 256);
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
});

test('matches the platform encoder', () => {
  const bytes = new TextEncoder().encode('héllo wörld 🎶');
  assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString('base64'));
});

test('raw bytes do not survive extension messaging, which is why this exists', () => {
  const bytes = Uint8Array.of(0x50, 0x4b, 0x03, 0x04);
  const received = overTheWire({ data: bytes }).data;
  assert.ok(!(received instanceof Uint8Array));
  assert.equal(String(received), '[object Object]');
});

test('a zip archive survives extension messaging as base64', async () => {
  const zip = await createZip([{ name: 'markdown/a.md', data: '# A\n' }]);
  const received = overTheWire({ name: 'a.zip', base64: bytesToBase64(zip) });
  assert.deepEqual(base64ToBytes(received.base64), zip);
});

const join = (parts) => Buffer.concat(parts.map((p) => base64ToBytes(overTheWire({ p }).p)));

test('splits a buffer into parts that reassemble exactly', () => {
  const bytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) % 256);
  const parts = [...base64Parts(bytes, 300)];
  assert.equal(parts.length, 4);
  assert.deepEqual(new Uint8Array(join(parts)), bytes);
});

test('a buffer that fits in one part is sent as one part', () => {
  const bytes = Uint8Array.of(1, 2, 3);
  assert.deepEqual([...base64Parts(bytes)], [bytesToBase64(bytes)]);
});

test('an exact multiple of the part size leaves no empty trailing part', () => {
  assert.equal([...base64Parts(new Uint8Array(600), 300)].length, 2);
  assert.equal([...base64Parts(new Uint8Array(0), 300)].length, 0);
});

test('a part stays well under the 64 MiB message limit once encoded', () => {
  assert.ok(Math.ceil(PART_BYTES / 3) * 4 < 16 * 1024 * 1024);
});
