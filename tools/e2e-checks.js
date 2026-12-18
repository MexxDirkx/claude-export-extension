// End-to-end checks of the parts tools/screenshots.js cannot reach: the real
// toolbar popup, the activeTab grant, on-demand injection of the content
// script, a conversation that fails, and a service worker that is stopped in
// the middle of an export.
//
//   npm install --no-save playwright-core
//   npx playwright-core install chromium
//   node tools/e2e-checks.js
//
// Prints a JSON report and exits with 1 if any check fails.
//
// What is real: the extension, unpacked and unmodified, and its real toolbar
// popup. The popup is opened the way a click on the toolbar button opens it
// (the DevTools protocol command Extensions.triggerAction), so chrome.tabs
// and the activeTab grant are the browser's own; nothing in the extension is
// stubbed.
//
// What is faked: claude.ai. Every request to https://claude.ai/ is answered
// locally with invented conversations, so no account is needed and nothing is
// sent to the real site. These checks therefore say nothing about whether the
// live site still answers the way the fake does.
//
// playwright-core is not a dependency of the extension. Set PLAYWRIGHT_CORE to
// the module's entry file to use a copy installed elsewhere.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const playwright = await import(process.env.PLAYWRIGHT_CORE
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_CORE)).href
  : 'playwright-core');
const chromium = playwright.chromium ?? playwright.default.chromium;

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ invented data

const ORG = '00000000-0000-4000-a000-000000000000';
const uuid = (n) => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
const TOTAL = 12;
const CHAT_URL = `https://claude.ai/chat/${uuid(1)}`;

const summaries = Array.from({ length: TOTAL }, (_, i) => ({
  uuid: uuid(i + 1),
  name: `Invented chat ${i + 1}`,
  summary: 'INVENTED-LIST-SUMMARY',
  created_at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
}));

// ------------------------------------------------------------ one browser per check

async function withBrowser({ installLater = false }, run) {
  const work = mkdtempSync(join(tmpdir(), 'claude-export-e2e-'));
  const downloads = join(work, 'downloads');
  mkdirSync(downloads);

  // Chromium keeps unpacked extensions disabled unless developer mode is on.
  mkdirSync(join(work, 'profile', 'Default'), { recursive: true });
  writeFileSync(join(work, 'profile', 'Default', 'Preferences'),
    JSON.stringify({ extensions: { ui: { developer_mode: true } } }));

  const fake = { delayMs: 0, failing: new Set(), requests: [] };
  const context = await chromium.launchPersistentContext(join(work, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [
      '--enable-unsafe-extension-debugging', // lets the protocol install the extension and click its button
      ...(installLater ? [] : [`--disable-extensions-except=${root}`, `--load-extension=${root}`]),
    ],
    ignoreDefaultArgs: ['--disable-extensions'],
    acceptDownloads: true,
    downloadsPath: downloads,
  });

  try {
    await context.route('https://claude.ai/**', async (route) => {
      const url = new URL(route.request().url());
      fake.requests.push({ method: route.request().method(), path: url.pathname });
      const json = (body) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });

      if (url.pathname === '/api/organizations') return json([{ uuid: ORG, capabilities: ['chat'] }]);
      if (url.pathname === `/api/organizations/${ORG}/chat_conversations_v2`) {
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        return json({ data: summaries.slice(offset, offset + limit), has_more: offset + limit < TOTAL });
      }
      const one = url.pathname.match(/\/chat_conversations\/([0-9a-f-]{36})$/);
      if (one) {
        await sleep(fake.delayMs);
        const summary = summaries.find((s) => s.uuid === one[1]);
        if (!summary || fake.failing.has(one[1])) return route.fulfill({ status: 404, body: 'not found' });
        return json({
          ...summary,
          current_leaf_message_uuid: 'b',
          chat_messages: [
            { uuid: 'a', parent_message_uuid: ORG, sender: 'human', created_at: summary.created_at, content: [{ type: 'text', text: 'hi' }] },
            { uuid: 'b', parent_message_uuid: 'a', sender: 'assistant', created_at: summary.created_at, content: [{ type: 'text', text: 'hello' }] },
          ],
        });
      }
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, body: 'not found' });
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>placeholder</title><p>Local placeholder for claude.ai.' });
    });

    const browser = context.browser();
    const cdp = await browser.newBrowserCDPSession();
    const chat = context.pages()[0] ?? await context.newPage();
    await chat.goto(CHAT_URL);

    let extensionId;
    if (installLater) {
      extensionId = (await cdp.send('Extensions.loadUnpacked', { path: root })).id;
      await sleep(1500);
    } else {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      extensionId = new URL(worker.url()).host;
    }

    // Opens the real toolbar popup on the claude.ai tab and returns a way to
    // run script inside it. Playwright does not expose popups as pages, so
    // this talks to the popup's target over the protocol directly.
    const openPopup = async () => {
      const tabs = (await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })).targetInfos;
      const tab = tabs.find((t) => t.url.startsWith('https://claude.ai/'));
      await cdp.send('Extensions.triggerAction', { id: extensionId, targetId: tab.targetId });

      let target;
      for (let i = 0; i < 40 && !target; i += 1) {
        await sleep(250);
        target = (await cdp.send('Target.getTargets', { filter: [{ type: 'page' }] })).targetInfos
          .find((t) => t.url.includes('/src/popup/popup.html'));
      }
      if (!target) throw new Error('The toolbar popup did not open.');

      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
      const pending = new Map();
      let lastId = 0;
      cdp.on('Target.receivedMessageFromTarget', (event) => {
        if (event.sessionId !== sessionId) return;
        const message = JSON.parse(event.message);
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      });

      const evaluate = async (expression) => {
        const reply = await new Promise((done) => {
          lastId += 1;
          pending.set(lastId, done);
          cdp.send('Target.sendMessageToTarget', {
            sessionId,
            message: JSON.stringify({ id: lastId, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }),
          }).catch((error) => done({ error: { message: error.message } }));
        });
        if (reply.error) throw new Error(reply.error.message);
        if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? 'popup script failed');
        return reply.result.result.value;
      };

      await sleep(800); // the popup's own start-up: formats, tab query, state
      return {
        evaluate,
        click: (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`),
        close: () => cdp.send('Target.closeTarget', { targetId: target.targetId }).catch(() => {}),
        view: () => evaluate(`(async () => {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          const el = (id) => document.getElementById(id);
          return {
            tabUrl: tab?.url ?? null,
            exportCurrentDisabled: el('export-current').disabled,
            exportAllDisabled: el('export-all').disabled,
            progressShown: !el('progress').hidden,
            progressLabel: el('progress-label').textContent,
            outcomeShown: !el('outcome').hidden,
            outcomeClass: el('outcome').className,
            outcomeText: el('outcome-text').textContent,
            stored: (await chrome.storage.session.get('job')).job ?? null,
          };
        })()`),
      };
    };

    const until = async (popup, test, what, timeoutMs = 60000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const view = await popup.view();
        if (test(view)) return view;
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
        await sleep(250);
      }
    };
    const outcome = (popup) => until(popup, (v) => v.outcomeShown, 'the export to finish');

    const savedFiles = async () => {
      await sleep(1500); // let Chromium finish writing
      return readdirSync(downloads).map((name) => readFileSync(join(downloads, name)));
    };

    const stopServiceWorker = async () => {
      const session = await context.newCDPSession(chat);
      await session.send('ServiceWorker.enable');
      await session.send('ServiceWorker.stopAllWorkers');
      await sleep(1500);
    };

    const reloadExtension = async () => {
      await context.serviceWorkers()[0].evaluate(() => chrome.runtime.reload()).catch(() => {});
      await sleep(2500);
    };

    return await run({
      fake, work, version: browser.version(), openPopup, outcome, until, savedFiles, stopServiceWorker, reloadExtension,
    });
  } finally {
    await context.close();
    rmSync(work, { recursive: true, force: true });
  }
}

const apiCalls = (fake) => fake.requests.filter((r) => r.path.startsWith('/api/'));
const apiShape = (fake) => ({
  count: apiCalls(fake).length,
  methods: [...new Set(apiCalls(fake).map((r) => r.method))],
  paths: [...new Set(apiCalls(fake).map((r) => r.path.replace(/[0-9a-f-]{36}$/, '<uuid>')))].sort(),
});

function readZip(bytes, work) {
  const path = join(work, 'export.zip');
  writeFileSync(path, bytes);
  return JSON.parse(execFileSync('python3', ['-c', `
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
names = z.namelist()
print(json.dumps({
  "entries": len(names),
  "years": sorted({i.date_time[0] for i in z.infolist()}),
  "errors": z.read("export-errors.txt").decode() if "export-errors.txt" in names else None,
}))
`, path], { encoding: 'utf8' }));
}

// ------------------------------------------------------------ the checks

const checks = [];
const check = (name, options, run) => checks.push({ name, options, run });

// The tab is open before the extension exists, so it has no content script.
// The export only works if the toolbar click grants activeTab and the worker
// injects the script itself.
check('real popup on a tab that was open before the extension was installed', { installLater: true }, async (t) => {
  const callsBefore = apiCalls(t.fake).length;
  const popup = await t.openPopup();
  const start = await popup.view();

  await popup.click('export-current');
  const single = await t.outcome(popup);
  await popup.click('dismiss');
  await popup.click('export-all');
  const archive = await t.outcome(popup);
  const files = await t.savedFiles();
  const zip = readZip(files.find((b) => b[0] === 0x50 && b[1] === 0x4b), t.work);
  const api = apiShape(t.fake);

  return {
    callsBefore,
    tabUrlReadWithoutTabsPermission: start.tabUrl === CHAT_URL,
    buttonsEnabled: !start.exportCurrentDisabled && !start.exportAllDisabled,
    single: single.outcomeText,
    archive: archive.outcomeText,
    filesSaved: files.length,
    zip,
    api,
    pass: callsBefore === 0
      && start.tabUrl === CHAT_URL
      && !start.exportCurrentDisabled
      && /^Exported “Invented chat 1” as 2 files\.$/.test(single.outcomeText)
      && archive.outcomeText.startsWith(`Exported ${TOTAL} of ${TOTAL} conversations`)
      && files.length === 3
      && zip.entries === TOTAL * 2
      && zip.years.length === 1 && zip.years[0] === new Date().getFullYear()
      // one organisation lookup, one single export, one list page, one request per conversation
      && api.count === TOTAL + 3
      && api.methods.join() === 'GET'
      && api.paths.length === 3,
  };
});

// After a reload (and after an update) the tab still holds the old content
// script, which can no longer talk to the extension.
check('real popup on a tab left over from before the extension was reloaded', {}, async (t) => {
  await t.reloadExtension();
  const popup = await t.openPopup();
  await popup.click('export-current');
  const single = await t.outcome(popup);
  return {
    single: single.outcomeText,
    apiCalls: apiCalls(t.fake).length,
    pass: single.outcomeClass.includes('success') && apiCalls(t.fake).length === 2,
  };
});

check('a conversation that fails is reported without the account id or the request path', {}, async (t) => {
  t.fake.failing.add(uuid(3));
  const popup = await t.openPopup();
  await popup.click('export-all');
  const done = await t.outcome(popup);
  const stored = JSON.stringify(done.stored);
  const zip = readZip((await t.savedFiles()).find((b) => b[0] === 0x50), t.work);
  const [failure] = done.stored.failures;

  return {
    popup: done.outcomeText,
    storedFailure: failure,
    errorsFile: zip.errors,
    pass: done.outcomeText.includes(`Exported ${TOTAL - 1} of ${TOTAL}`)
      && done.outcomeText.includes('1 failed')
      && Object.keys(failure.item).sort().join() === 'name,uuid'
      && !stored.includes(ORG) && !stored.includes('/api/') && !stored.includes('INVENTED-LIST-SUMMARY')
      && zip.errors.includes('Invented chat 3')
      && !zip.errors.includes(ORG) && !zip.errors.includes('/api/'),
  };
});

check('an export interrupted by the service worker stopping can be dismissed and run again', {}, async (t) => {
  t.fake.delayMs = 4000;
  let popup = await t.openPopup();
  await popup.click('export-all');
  await t.until(popup, (v) => /^Exporting/.test(v.progressLabel), 'the export to start');
  await popup.close();
  await t.stopServiceWorker();

  popup = await t.openPopup();
  const after = await popup.view();
  t.fake.delayMs = 0;
  await popup.click('dismiss');
  await t.until(popup, (v) => !v.outcomeShown && !v.exportAllDisabled, 'the popup to be ready again', 5000);
  await popup.click('export-all');
  const again = await t.outcome(popup);

  return {
    afterStop: { outcome: after.outcomeText, progressShown: after.progressShown, exportAllDisabled: after.exportAllDisabled },
    secondRun: again.outcomeText,
    pass: after.outcomeShown && after.outcomeClass.includes('error') && /interrupted/.test(after.outcomeText)
      && !after.progressShown && !after.exportAllDisabled
      && again.outcomeText.startsWith(`Exported ${TOTAL} of ${TOTAL} conversations`),
  };
});

// ------------------------------------------------------------ run

const report = { browser: null, checks: [] };
for (const { name, options, run } of checks) {
  let result;
  try {
    result = await withBrowser(options, async (t) => {
      report.browser = t.version;
      return run(t);
    });
  } catch (error) {
    result = { pass: false, error: error?.message ?? String(error) };
  }
  report.checks.push({ name, ...result });
}

console.log(JSON.stringify(report, null, 2));
const failed = report.checks.filter((c) => !c.pass);
if (failed.length) {
  console.error(`${failed.length} of ${report.checks.length} checks failed.`);
  process.exit(1);
}
console.error(`${report.checks.length} of ${report.checks.length} checks passed.`);
process.exit(0);
