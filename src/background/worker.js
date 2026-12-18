// Job orchestrator.
//
// Owns the export job so that closing the popup cannot abandon a half-finished
// archive. It never talks to claude.ai directly: API calls are relayed through
// the content script (page origin, so the session cookie is sent), and blob URLs
// are minted in the offscreen document (service workers have no
// URL.createObjectURL).
//
// The decision-making here — retry policy, concurrency, paging — lives in
// tested modules under core/; what remains is chrome API plumbing.

import { renderConversation } from '../core/export.js';
import { createZip } from '../core/zip.js';
import { withRetry } from '../core/retry.js';
import { runPool } from '../core/pool.js';
import { collectAllPages } from '../core/paginate.js';
import { base64Parts } from '../core/base64.js';

const PAGE_SIZE = 30;
const CONCURRENCY = 3;

const idleState = () => ({
  status: 'idle',
  label: '',
  total: 0,
  completed: 0,
  failures: [],
  error: null,
  result: null,
});

let state = idleState();
let cancelRequested = false;
const isCancelled = () => cancelRequested;

const INTERRUPTED = 'The export was interrupted before it finished. Please run it again.';

// ---------------------------------------------------------------- state

// Progress callbacks fire without awaiting, so the persisted copy is written
// through a chain: the in-memory state is updated synchronously in call order,
// and storage is written in that same order. Without this a late progress write
// could land after the final "done" write and leave the popup showing a job
// that has already finished.
//
// The chain starts by looking at what an earlier run of this worker left
// behind. Chrome can stop a service worker at any time, and a job does not
// survive that: it lives in memory. If the stored state still says "running"
// when a fresh worker starts, that job is gone, and saying so is the only way
// the popup can offer anything but a progress bar that never moves.
let writes = recoverInterruptedJob();

async function recoverInterruptedJob() {
  try {
    const { job } = await chrome.storage.session.get('job');
    // A job started in this worker while the read was in flight owns the state.
    if (job?.status !== 'running' || state.status === 'running') return;
    state = { ...idleState(), status: 'error', error: INTERRUPTED };
    updateBadge();
    await chrome.storage.session.set({ job: state });
  } catch {
    // Storage unavailable: nothing to recover, and setState will report it.
  }
}

function setState(patch) {
  state = { ...state, ...patch };
  const snapshot = state;
  updateBadge();

  writes = writes.then(async () => {
    await chrome.storage.session.set({ job: snapshot });
    try {
      await chrome.runtime.sendMessage({ channel: 'claude-exporter-progress', state: snapshot });
    } catch {
      // No popup open. Progress stays in session storage for when it reopens.
    }
  });
  return writes;
}

function updateBadge() {
  const badge = (text, color) => {
    chrome.action.setBadgeText({ text });
    if (color) chrome.action.setBadgeBackgroundColor({ color });
  };

  if (state.status === 'running' && state.total > 0) {
    badge(`${Math.floor((state.completed / state.total) * 100)}%`, '#b8552a');
  } else if (state.status === 'error') {
    badge('!', '#c0392b');
  } else if (state.status === 'done') {
    badge('✓', '#2d7d46');
    setTimeout(() => chrome.action.setBadgeText({ text: '' }), 8000);
  } else {
    badge('');
  }
}

// ---------------------------------------------------------------- plumbing

async function callContent(tabId, op, args = {}) {
  const response = await chrome.tabs.sendMessage(tabId, { channel: 'claude-exporter', op, args });
  if (!response?.ok) {
    throw Object.assign(new Error(response?.error ?? 'The claude.ai page did not respond.'),
      { status: response?.status ?? null });
  }
  return response.data;
}

// Content scripts only load on navigation, so a claude.ai tab that was already
// open when the extension was installed has none. activeTab lets us inject one
// on demand when the user invokes the extension from that tab.
async function ensureContentScript(tabId) {
  try {
    await callContent(tabId, 'ping');
    return;
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content/content.js'] });
  }
  await callContent(tabId, 'ping');
}

// runtime.getContexts (Chrome 116) is the documented way to ask whether the
// offscreen document exists; manifest.json sets that as the minimum version.
// Only one document may exist, so concurrent callers share one creation.
let creatingOffscreen = null;

async function ensureOffscreenDocument() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length > 0) return;

  creatingOffscreen ??= chrome.offscreen.createDocument({
    url: 'src/offscreen/offscreen.html',
    reasons: ['BLOBS'],
    justification: 'Create a downloadable blob URL for the exported files.',
  }).finally(() => { creatingOffscreen = null; });
  await creatingOffscreen;
}

async function callOffscreen(op, args = {}) {
  await ensureOffscreenDocument();
  const response = await chrome.runtime.sendMessage({ channel: 'claude-exporter-offscreen', op, args });
  if (!response?.ok) throw new Error(response?.error ?? 'The export worker did not respond.');
  return response.data;
}

// Extension messages are JSON and capped at 64 MiB each. Text can travel as it
// is; bytes (the ZIP) are sent as base64 parts that the offscreen document
// collects under a transfer id — see core/base64.js.
async function blobUrlFor(name, data) {
  if (typeof data === 'string') return (await callOffscreen('blobFor', { name, data })).url;

  const transfer = crypto.randomUUID();
  for (const part of base64Parts(data)) await callOffscreen('append', { transfer, part });
  return (await callOffscreen('blobFor', { name, transfer })).url;
}

async function download(url, filename) {
  const id = await chrome.downloads.download({ url, filename, saveAs: false });

  // Hold the blob until Chrome has finished reading it.
  const onChanged = (delta) => {
    if (delta.id !== id || !delta.state) return;
    if (delta.state.current === 'complete' || delta.state.current === 'interrupted') {
      chrome.downloads.onChanged.removeListener(onChanged);
      callOffscreen('revoke', { url }).catch(() => {});
    }
  };
  chrome.downloads.onChanged.addListener(onChanged);
}

const fetchConversation = (tabId, uuid) =>
  withRetry(() => callContent(tabId, 'conversation', { uuid }), { isCancelled });

// ---------------------------------------------------------------- jobs

async function exportSingle({ tabId, conversationId, formats }) {
  await setState({ ...idleState(), status: 'running', label: 'Exporting this conversation', total: 1 });
  await ensureContentScript(tabId);

  const { conversation } = await fetchConversation(tabId, conversationId);
  const files = renderConversation(conversation, formats);

  for (const file of files) {
    // Single exports are loose files, not an archive, so drop the format folder.
    const name = file.name.split('/').pop();
    await download(await blobUrlFor(name, file.data), `claude-exports/${name}`);
  }

  await setState({
    status: 'done',
    completed: 1,
    result: { kind: 'single', files: files.length, name: conversation.name || 'Untitled' },
  });
}

async function exportAll({ tabId, formats }) {
  await setState({ ...idleState(), status: 'running', label: 'Listing conversations' });
  await ensureContentScript(tabId);

  const summaries = await collectAllPages(
    (offset, limit) => withRetry(() => callContent(tabId, 'listPage', { offset, limit }), { isCancelled }),
    {
      pageSize: PAGE_SIZE,
      isCancelled,
      onProgress: (found) => setState({ label: `Found ${found} conversations` }),
    },
  );

  if (cancelRequested) return finishCancelled();
  if (summaries.length === 0) {
    await setState({ status: 'done', result: { kind: 'empty' } });
    return;
  }

  await setState({ status: 'running', label: 'Exporting', total: summaries.length, completed: 0 });

  const taken = new Set();
  const entries = [];

  const pool = await runPool(summaries, CONCURRENCY, async (summary) => {
    const { conversation } = await fetchConversation(tabId, summary.uuid);
    entries.push(...renderConversation(conversation, formats, taken));
  }, {
    isCancelled,
    onProgress: (completed) => setState({ completed }),
  });

  // Keep only what the report needs. The list entry also carries a summary and
  // other metadata, and this ends up in session storage.
  const failures = pool.failures.map(({ item, error }) => ({
    item: { name: item.name || 'Untitled', uuid: item.uuid },
    error,
  }));

  if (cancelRequested) return finishCancelled();

  await setState({ label: 'Building archive', failures });
  if (failures.length) {
    entries.push({ name: 'export-errors.txt', data: errorReport(failures) });
  }

  const bytes = await createZip(entries);
  const name = `claude-export-${new Date().toISOString().slice(0, 10)}.zip`;
  await download(await blobUrlFor(name, bytes), `claude-exports/${name}`);

  await setState({
    status: 'done',
    result: {
      kind: 'archive',
      exported: summaries.length - failures.length,
      total: summaries.length,
      bytes: bytes.length,
    },
  });
}

function errorReport(failures) {
  const lines = [
    'These conversations could not be exported.',
    'Running the export again will retry them.',
    '',
    'The titles and ids below come from your own account. Remove them before',
    'you share this file, for example in a bug report.',
    '',
  ];
  for (const { item, error } of failures) {
    lines.push(`${item.name} (${item.uuid})\n  ${error}\n`);
  }
  return lines.join('\n');
}

const finishCancelled = () => setState({ ...idleState(), label: '' });

// ---------------------------------------------------------------- messages

const JOBS = { exportSingle, exportAll };

async function startJob(op, args) {
  cancelRequested = false;
  try {
    await JOBS[op](args);
  } catch (error) {
    if (error?.message === 'Cancelled') await finishCancelled();
    else await setState({ status: 'error', error: error?.message ?? String(error) });
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.channel !== 'claude-exporter-worker') return undefined;

  (async () => {
    switch (message.op) {
      case 'getState':
        await writes; // the stored copy is only current once queued writes land
        return (await chrome.storage.session.get('job')).job ?? state;
      case 'cancel':
        cancelRequested = true;
        return { cancelling: true };
      case 'reset':
        await setState(idleState());
        return { reset: true };
      case 'exportSingle':
      case 'exportAll':
        await writes; // the start-up check must finish before a job claims the state
        if (state.status === 'running') throw new Error('An export is already running.');
        // Deliberately not awaited: the popup gets an immediate ack and follows
        // progress events, so closing it cannot abort the job.
        startJob(message.op, message.args);
        return { started: true };
      default:
        throw new Error(`Unknown worker operation: ${message.op}`);
    }
  })()
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) => sendResponse({ ok: false, error: error?.message ?? String(error) }));

  return true;
});
