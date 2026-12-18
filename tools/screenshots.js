// Regenerates docs/screenshots/ by driving the real, unpacked extension in
// Chromium. Doubles as an end-to-end smoke test of the worker, content script,
// offscreen document and downloads.
//
//   npm install --no-save playwright-core
//   npx playwright-core install chromium
//   node tools/screenshots.js [output-dir]
//
// STRESS_MB=6 pads the invented conversations with that much incompressible
// text in total, which pushes the archive past one transfer part and so
// exercises the multi-part hand-off to the offscreen document. Point the
// output somewhere else when using it: the screenshots will show other sizes.
//
// What is real: the extension itself, loaded with --load-extension. The popup,
// service worker, content script and offscreen document are the shipped files,
// unmodified, and the exports are produced by them.
//
// What is faked, and why:
//   - claude.ai. Every request to https://claude.ai/ is answered locally with
//     the invented conversations below, so no account is needed and nothing is
//     sent to the real site. The placeholder page served for /chat/… is never
//     photographed.
//   - chrome.tabs.query inside the popup. The popup is opened as a tab (a real
//     toolbar popup cannot be captured), so "the active tab" would be the popup
//     itself; the query is pointed back at the claude.ai tab instead.
//
// playwright-core is not a dependency of the extension. Set PLAYWRIGHT_CORE to
// the module's entry file to use a copy installed elsewhere.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const playwright = await import(process.env.PLAYWRIGHT_CORE
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_CORE)).href
  : 'playwright-core');
const chromium = playwright.chromium ?? playwright.default.chromium;

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = resolve(process.argv[2] ?? join(root, 'docs/screenshots'));
mkdirSync(outDir, { recursive: true });

// ------------------------------------------------------------ invented data

const ORG = '00000000-0000-4000-a000-000000000000';
const uuid = (n) => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;

const TITLES = [
  'Dragon-proofing the castle Wi-Fi',
  'Moon picnic packing list',
  'Invisible soup recipe for 400 gnomes',
  'Teaching a kraken to juggle',
  'Unicorn parking regulations, draft 3',
  'Time-travel expense report',
  'Wizard tower fire drill plan',
  'Mermaid choir setlist',
  'Yeti-friendly sunscreen ideas',
  'Griffin flight school syllabus',
  'Goblin market tax questions',
  'Cloud castle zoning appeal',
];
const TOTAL = 48;
const STRESS_BYTES = Math.floor(Number(process.env.STRESS_MB ?? 0) * 1024 * 1024 / TOTAL);

const summaries = Array.from({ length: TOTAL }, (_, i) => {
  const base = TITLES[i % TITLES.length];
  const round = Math.floor(i / TITLES.length);
  return {
    uuid: uuid(i + 1),
    name: round ? `${base} (part ${round + 1})` : base,
    created_at: new Date(Date.UTC(2026, 10, 30 - i, 9, 15 + i)).toISOString(),
    model: 'claude-opus-5',
  };
});

const DRAGON_REPLY = `Good news: dragons are mostly a **2.4 GHz** problem. Scales reflect the longer wavelengths, so the fix is part placement, part diplomacy.

## What to do first

1. Move the router out of the hoard room. Gold is an excellent Faraday cage.
2. Switch the towers to 5 GHz and keep the moat bridge on a wired link.
3. Give the dragon its own guest network so it stops roosting on the antenna.

| Location | Before | After |
|---|---|---|
| Great hall | 2 bars | 5 bars |
| North tower | none | 4 bars |
| Dungeon | none | 3 bars |

A config sketch for the tower access point:

\`\`\`ini
[north-tower]
band = 5GHz
channel = 44
guest_network = "Dragon-Guest"
\`\`\`

If the signal still drops at dusk, that is the dragon coming home, not interference.`;

// A branched conversation: the first reply was regenerated, so "m2-abandoned"
// stays in chat_messages but is not on the active chain.
const stamp = (minute) => new Date(Date.UTC(2026, 10, 30, 9, 15 + minute)).toISOString();
const text = (t) => [{ type: 'text', text: t }];

function conversationFor(summary) {
  const first = summary.uuid === uuid(1);
  const messages = first
    ? [
      { uuid: 'm1', parent_message_uuid: ORG, sender: 'human', created_at: stamp(0),
        content: text('Our castle Wi-Fi dies whenever the dragon lands on the north tower. How do I dragon-proof it?') },
      { uuid: 'm2-abandoned', parent_message_uuid: 'm1', sender: 'assistant', created_at: stamp(1),
        content: text('ABANDONED-BRANCH: have you tried asking the dragon to leave?') },
      { uuid: 'm2', parent_message_uuid: 'm1', sender: 'assistant', created_at: stamp(2),
        content: [
          { type: 'thinking', thinking: 'HIDDEN-THINKING: consider scale reflectivity.' },
          { type: 'tool_use', name: 'web_search', input: { query: 'HIDDEN-TOOL-INPUT' } },
          { type: 'tool_result', name: 'web_search', content: [{ type: 'text', text: 'HIDDEN-TOOL-RESULT' }] },
          ...text(DRAGON_REPLY),
        ] },
      { uuid: 'm3', parent_message_uuid: 'm2', sender: 'human', created_at: stamp(6),
        content: text('The dragon wants the guest password. Is `hunter2` too weak?') },
      { uuid: 'm4', parent_message_uuid: 'm3', sender: 'assistant', created_at: stamp(7),
        content: text('For a creature that can read minds, yes. Use a passphrase of four unrelated words and rotate it every full moon.') },
    ]
    : [
      { uuid: 'a1', parent_message_uuid: ORG, sender: 'human', created_at: summary.created_at,
        content: text(`Help me with: ${summary.name}.`) },
      { uuid: 'a2', parent_message_uuid: 'a1', sender: 'assistant', created_at: summary.created_at,
        content: text(`Here is a first pass at **${summary.name}**.\n\n- step one\n- step two\n- step three`) },
    ];
  if (STRESS_BYTES) {
    const last = messages[messages.length - 1];
    messages.push({ uuid: 'padding', parent_message_uuid: last.uuid, sender: 'assistant', created_at: last.created_at,
      content: text(randomBytes(Math.ceil(STRESS_BYTES * 3 / 4)).toString('base64')) });
  }
  return {
    ...summary,
    summary: '',
    current_leaf_message_uuid: messages[messages.length - 1].uuid,
    chat_messages: messages,
  };
}

// ------------------------------------------------------------ fake claude.ai

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const requests = [];
let conversationDelayMs = 0;

async function fakeClaude(route) {
  const url = new URL(route.request().url());
  requests.push(`${route.request().method()} ${url.pathname}`);
  const json = (body) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });

  if (url.pathname === '/api/organizations') return json([{ uuid: ORG, capabilities: ['chat'] }]);

  if (url.pathname === `/api/organizations/${ORG}/chat_conversations_v2`) {
    const offset = Number(url.searchParams.get('offset'));
    const limit = Number(url.searchParams.get('limit'));
    return json({ data: summaries.slice(offset, offset + limit), has_more: offset + limit < summaries.length });
  }

  const one = url.pathname.match(/\/chat_conversations\/([0-9a-f-]{36})$/);
  if (one) {
    await sleep(conversationDelayMs);
    const summary = summaries.find((s) => s.uuid === one[1]);
    return summary ? json(conversationFor(summary)) : route.fulfill({ status: 404, body: 'not found' });
  }

  if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, body: 'not found' });
  return route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><title>placeholder</title><p>Local placeholder for claude.ai (never shown in a screenshot).',
  });
}

// ------------------------------------------------------------ run

const work = mkdtempSync(join(tmpdir(), 'claude-export-shots-'));
const downloads = join(work, 'downloads');
mkdirSync(downloads);

const context = await chromium.launchPersistentContext(join(work, 'profile'), {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  viewport: { width: 320, height: 420 },
  deviceScaleFactor: 2,
  colorScheme: 'light',
  acceptDownloads: true,
  downloadsPath: downloads,
  env: { ...process.env, TZ: 'UTC' },
});

const report = { browser: context.browser()?.version() ?? null };
try {
  await context.route('https://claude.ai/**', fakeClaude);

  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).host;

  // The claude.ai tab the exports run against.
  const chatUrl = `https://claude.ai/chat/${uuid(1)}`;
  const chat = context.pages()[0] ?? await context.newPage();
  await chat.goto(chatUrl);
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({}))[0].id);

  // The real popup, opened as a tab.
  const popup = await context.newPage();
  await popup.addInitScript(({ id, url }) => {
    if (globalThis.chrome?.tabs) chrome.tabs.query = async () => [{ id, url }];
  }, { id: tabId, url: chatUrl });
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);

  const shot = async (name) => {
    await popup.mouse.move(0, 0); // no hover state in the picture
    await popup.locator(':focus').evaluateAll((els) => els.forEach((el) => el.blur()));
    await popup.screenshot({ path: join(outDir, name), fullPage: true });
    return name;
  };
  const visible = (selector) => popup.locator(selector).isVisible();

  await popup.locator('#export-current:not([disabled])').waitFor();
  await popup.getByLabel('HTML').check();
  report.shots = [await shot('popup-ready.png')];

  // Single conversation, through the real worker.
  await popup.locator('#export-current').click();
  await popup.locator('#outcome.success').waitFor();
  report.single = await popup.locator('#outcome-text').textContent();
  await popup.locator('#dismiss').click();
  await popup.locator('#outcome').waitFor({ state: 'hidden' });

  // Whole archive. Responses are slowed so the progress state can be captured.
  conversationDelayMs = 150;
  await popup.getByLabel('Raw JSON').check();
  await popup.locator('#export-all').click();
  await popup.waitForFunction(() => {
    const m = document.getElementById('progress-label').textContent.match(/(\d+) of (\d+)/);
    return m && Number(m[1]) >= 19;
  });
  report.progress = await popup.locator('#progress-label').textContent();
  report.shots.push(await shot('popup-progress.png'));

  await popup.locator('#outcome.success').waitFor({ timeout: 120000 });
  report.archive = await popup.locator('#outcome-text').textContent();
  report.progressHiddenWhenDone = !(await visible('#progress'));
  report.shots.push(await shot('popup-done.png'));

  // Wait for Chromium to finish writing, then ask it where it would have put
  // the files. (Playwright redirects the bytes into its own folder under
  // generated names, but the requested paths are still recorded.)
  for (let i = 0; i < 50; i += 1) {
    const pending = await worker.evaluate(async () =>
      (await chrome.downloads.search({})).filter((d) => d.state === 'in_progress').length);
    if (!pending) break;
    await sleep(200);
  }
  report.downloadTargets = await worker.evaluate(async () =>
    (await chrome.downloads.search({})).map((d) => `${d.state} ${d.mime} ${d.fileSize}b`));
  report.apiCalls = {
    total: requests.length,
    paths: [...new Set(requests.map((r) => r.replace(/[0-9a-f-]{36}$/, '<uuid>')))],
  };
} finally {
  await context.close();
}

// ------------------------------------------------------------ check the output

// Playwright stores downloads under generated names, so identify them by content.
const saved = readdirSync(downloads).map((name) => ({ name, bytes: readFileSync(join(downloads, name)) }));
const zipFile = saved.find((f) => f.bytes[0] === 0x50 && f.bytes[1] === 0x4b);
report.downloads = saved.length;

if (zipFile) {
  const zipPath = join(work, 'export.zip');
  writeFileSync(zipPath, zipFile.bytes);
  const listing = JSON.parse(execFileSync('python3', ['-c', `
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
z.extractall(sys.argv[2])
print(json.dumps(sorted(z.namelist())))
`, zipPath, join(work, 'unzipped')], { encoding: 'utf8' }));

  const count = (dir) => listing.filter((n) => n.startsWith(`${dir}/`)).length;
  report.zip = {
    bytes: zipFile.bytes.length,
    entries: listing.length,
    perFormat: { markdown: count('markdown'), text: count('text'), html: count('html'), json: count('json') },
    sample: listing.filter((n) => n.includes('dragon-proofing')),
  };

  const stem = '2026-11-30-dragon-proofing-the-castle-wi-fi';
  const md = readFileSync(join(work, 'unzipped/markdown', `${stem}.md`), 'utf8');
  const raw = readFileSync(join(work, 'unzipped/json', `${stem}.json`), 'utf8');
  report.branchCheck = {
    transcriptOmitsAbandonedBranch: !md.includes('ABANDONED-BRANCH'),
    transcriptOmitsThinkingAndTools: !/HIDDEN-(THINKING|TOOL)/.test(md),
    rawJsonKeepsEverything: raw.includes('ABANDONED-BRANCH') && raw.includes('HIDDEN-THINKING'),
  };

  // The exported HTML transcript, exactly as the extension wrote it.
  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
    await page.goto(pathToFileURL(join(work, 'unzipped/html', `${stem}.html`)).href);
    await page.screenshot({ path: join(outDir, 'export-html.png') });
    report.shots.push('export-html.png');
  } finally {
    await browser.close();
  }
}

rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify(report, null, 2));
if (!zipFile) {
  console.error('The archive download was not found; screenshots of the output were skipped.');
  process.exit(1);
}
