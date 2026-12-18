// Blob workshop.
//
// MV3 service workers have no URL.createObjectURL, so bytes that are about to
// become a download are handed here and come back as a blob: URL the worker can
// pass to chrome.downloads.
//
// Extension messages are JSON and capped at 64 MiB, so text arrives as a
// string and bytes arrive as base64 parts under a transfer id.
//
// Nearly stateless: Chrome may terminate an idle offscreen document, so the
// only thing kept between calls is the parts of a transfer that is in flight.
// If those are ever gone when the blob is asked for, that is reported as an
// error rather than saved as an empty file.

import { base64ToBytes } from '../core/base64.js';

const MIME = {
  md: 'text/markdown',
  txt: 'text/plain',
  html: 'text/html',
  json: 'application/json',
  zip: 'application/zip',
};

const transfers = new Map();

const mimeFor = (name) => MIME[name.split('.').pop()] ?? 'application/octet-stream';

const OPS = {
  append({ transfer, part }) {
    if (!transfers.has(transfer)) transfers.set(transfer, []);
    transfers.get(transfer).push(base64ToBytes(part));
    return { parts: transfers.get(transfer).length };
  },

  blobFor({ name, data, transfer }) {
    let body = [data];
    if (transfer !== undefined) {
      if (!transfers.has(transfer)) {
        throw new Error('The export was lost before it could be saved. Please run it again.');
      }
      body = transfers.get(transfer);
      transfers.delete(transfer);
    }
    const url = URL.createObjectURL(new Blob(body, { type: mimeFor(name) }));
    return { url };
  },

  revoke({ url }) {
    URL.revokeObjectURL(url);
    return { revoked: true };
  },
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.channel !== 'claude-exporter-offscreen') return undefined;

  const op = OPS[message.op];
  if (!op) {
    sendResponse({ ok: false, error: `Unknown offscreen operation: ${message.op}` });
    return undefined;
  }

  try {
    sendResponse({ ok: true, data: op(message.args ?? {}) });
  } catch (error) {
    sendResponse({ ok: false, error: error?.message ?? String(error) });
  }
  return undefined;
});
