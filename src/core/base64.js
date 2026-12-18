// Bytes <-> base64, for crossing the extension messaging boundary.
//
// chrome.runtime.sendMessage serialises its payload as JSON, not with the
// structured clone algorithm. A Uint8Array therefore arrives on the other side
// as a plain object ({"0":80,"1":75,…}), and a Blob built from that is the
// fifteen characters "[object Object]". Binary data has to travel as a string.
//
// A single message is also capped at 64 MiB, so a large archive is sent as
// several parts rather than one string.

const CHUNK = 0x8000; // keeps String.fromCharCode's argument list small

export function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Splits a buffer into independently encoded parts, each small enough to be
// one message. Decoding the parts in order and concatenating them restores it.
export const PART_BYTES = 8 * 1024 * 1024;

export function* base64Parts(bytes, partBytes = PART_BYTES) {
  for (let i = 0; i < bytes.length; i += partBytes) {
    yield bytesToBase64(bytes.subarray(i, i + partBytes));
  }
}
