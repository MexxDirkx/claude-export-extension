# Claude Conversation Exporter

A Chrome (Manifest V3) extension that saves your claude.ai conversations as
**Markdown**, **plain text**, **HTML** and **raw JSON** — one conversation at a
time, or your whole archive as a single ZIP.

What sets it apart:

- **Branch-aware.** A claude.ai conversation is a tree: every edited prompt and
  regenerated reply leaves its old branch behind. The exporter follows the
  branch you are actually looking at, so a transcript never has abandoned
  drafts mixed into it. The raw JSON export still keeps every branch.
- **Whole-archive ZIP.** One click pages through every conversation in your
  account and saves them all, in every format you ticked, as one archive. It
  keeps going if you close the popup, retries when rate-limited, and lists
  anything it could not fetch instead of silently skipping it.
- **Minimal permissions.** No host permissions and no `tabs` or `cookies`
  permission. Its content script runs on `claude.ai` and nowhere else.
- **Nothing leaves your browser.** No server, no account, no analytics. The
  extension talks to claude.ai from inside your own tab and writes files to your
  Downloads folder. See [Privacy](#privacy).
- **Open source, small, no build step.** MIT-licensed plain JavaScript that the
  browser runs as it is, with one vendored dependency and 93 tests.

Unofficial: this project is not affiliated with, endorsed by or supported by
Anthropic. See [Limits](#limits), and [What has been tested](#what-has-been-tested)
for what has and has not been run.

## Screenshots

<table>
<tr>
<td><img src="docs/screenshots/popup-ready.png" width="300" alt="The popup on a conversation: format checkboxes for Markdown, Plain text, HTML and Raw JSON, and the buttons Export this conversation and Export all conversations."></td>
<td><img src="docs/screenshots/popup-progress.png" width="300" alt="The popup during a whole-archive export, showing a progress bar and the text Exporting — 21 of 48 with a Cancel link."></td>
<td><img src="docs/screenshots/popup-done.png" width="300" alt="The popup after a whole-archive export: Exported 48 of 48 conversations."></td>
</tr>
</table>

An exported HTML transcript, as the extension wrote it:

<img src="docs/screenshots/export-html.png" width="800" alt="An exported HTML transcript titled Dragon-proofing the castle Wi-Fi, showing the conversation title, date, message count, a You message and a Claude reply with a heading, a numbered list and a table.">

These are captures of the real extension running in Chromium against invented
conversations; [`tools/screenshots.js`](tools/screenshots.js) regenerates them
and explains exactly what is real and what is stubbed.

## Install

**Chrome Web Store:** not published yet. <!-- TODO: replace with the store link once the listing is live. -->

**From source:**

1. Download or clone this repository.
2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Choose **Load unpacked** and select the repository folder.
5. Open [claude.ai](https://claude.ai) and click the extension icon.

There is no build step: the extension runs the sources as they are.

The manifest asks for Chrome 116 or later, the version that introduced
`runtime.getContexts()`, the newest API the extension calls. That number comes
from Chrome's documentation, not from a test run on Chrome 116. Edge and other
Chromium-based browsers have the same APIs and should work, but have not been
tried.

### What has been tested

- **Run:** the unit and integration tests, and the whole extension in
  Chromium 156 — the real toolbar popup, a single export, a whole-archive
  export, a failing conversation, a tab that was open before the extension was
  installed, a tab left over from before the extension was reloaded, and the
  service worker being stopped in the middle of an export
  (`tools/screenshots.js` and `tools/e2e-checks.js`). In every one of those
  runs claude.ai was replaced by local, invented responses.
- **Not run:** an export against the real claude.ai with a real account. The
  invented responses have the shape of real ones captured in August and
  September 2026. If the site has changed since, the first sign will be an
  error in the popup. Any Chrome version other than 156, and any other
  browser.

## Using it

Open claude.ai, click the extension icon, tick the formats you want, then either:

- **Export this conversation** — available when the tab is on a conversation
  (`claude.ai/chat/…`). Saves one loose file per format into
  `Downloads/claude-exports/`.
- **Export all conversations** — pages through your whole conversation list and
  saves `Downloads/claude-exports/claude-export-YYYY-MM-DD.zip`.

The archive is laid out format-first, so you can take just the format you want:

```
markdown/2026-11-30-dragon-proofing-the-castle-wi-fi.md
text/2026-11-30-dragon-proofing-the-castle-wi-fi.txt
html/2026-11-30-dragon-proofing-the-castle-wi-fi.html
json/2026-11-30-dragon-proofing-the-castle-wi-fi.json
export-errors.txt        (only if something failed)
```

Files are named after the conversation's creation date and title. Two
conversations with the same date and title get `-2`, `-3`, … rather than
overwriting each other, and a title with no usable characters falls back to the
start of the conversation id.

During a whole-archive export:

- Keep the claude.ai tab open: requests are made from inside it.
- You can close the popup. The toolbar badge shows progress and the popup
  picks the job back up when you reopen it. **Cancel** stops it.
- The export runs in the extension's service worker and is held in memory. If
  the browser stops that worker before the export is done (it may do so to a
  worker it considers idle), the export is lost. The popup then says it was
  interrupted, and you can start it again.
- Three conversations are fetched at a time. Rate-limit and server errors are
  retried with exponential backoff (up to four attempts each).
- A conversation that still fails does not stop the rest. It is listed in
  `export-errors.txt` inside the archive, and the popup tells you how many
  failed.

## Formats

| Format | What you get |
|---|---|
| Markdown (`.md`) | A transcript with the title, date, message count, model and a link back to the conversation, then each message under a bold **You** / **Claude** label with its timestamp. Message text is kept as the Markdown it already was. |
| Plain text (`.txt`) | The same transcript with rendering-only syntax flattened: code fences and heading, bold, italic and inline-code markers are dropped, and links become `text (url)`. Code itself is kept. |
| HTML (`.html`) | One self-contained page with embedded CSS, light and dark themes, and no scripts. Raw HTML inside a message is escaped rather than emitted, and link and image URLs are limited to `http(s)`, `mailto` and relative ones. |
| Raw JSON (`.json`) | The conversation exactly as the claude.ai API returned it, pretty-printed. |

**What is in a transcript.** Human and assistant prose. Extended thinking, tool
calls (web searches, code execution, file edits) and tool results are left out
of Markdown, plain text and HTML so that transcripts stay readable. The raw JSON
keeps all of it, so nothing is lost if you tick that format too.

**What is not exported.** Uploaded files, images and other attachments are not
downloaded. The raw JSON contains the references to them that the API returned,
not their contents.

**Branches.** The exporter starts at the conversation's
`current_leaf_message_uuid` and walks parent links up to the first message, so
only the branch currently shown on claude.ai is written. One real conversation
used as a test fixture stores 374 messages, of which 362 are on the active
branch; the other 12 are edit and regenerate leftovers and do not appear in its
transcript. If a conversation comes back without a usable leaf id, messages are
exported in the order the API returned them.

Timestamps inside a transcript are written in your browser's local time zone.
The date in a file name is the UTC date.

## Privacy

Checked against the code in this repository:

- **Network.** The only requests the extension makes are `GET`s from its
  content script to claude.ai itself, inside your own tab, with your existing
  login:
  - `/api/organizations` — to learn which organisation id to use
  - `/api/organizations/{org}/chat_conversations_v2` — the conversation list
  - `/api/organizations/{org}/chat_conversations/{id}` — one conversation

  It contacts no other host. There is no telemetry, no analytics, no remote
  configuration and no remotely loaded code.

  Each request carries the headers `accept`, `content-type` and
  `anthropic-client-platform: web_claude_ai`. The last one is what the
  claude.ai page itself sends, so these requests present themselves to
  claude.ai as coming from its web client. See [Limits](#limits).
- **Cookies.** It has no `cookies` permission. Your session cookie is attached
  to those requests by the browser because they come from the claude.ai page;
  the extension does not store or send it anywhere. The content script reads
  the page's cookie string only to pick out `lastActiveOrg`, the id of the
  organisation you last used.
- **Storage.** Your format choice is kept in `chrome.storage.local`. The state
  of the current export — progress counts, the title of the conversation just
  exported, and for each conversation that failed its title, its id and the
  error text — is kept in `chrome.storage.session`, which the browser holds in
  memory and clears when it closes. The error text names the HTTP status, not
  the request address, so your organisation id is not in it. Message contents
  are not stored by the extension.
- **`export-errors.txt`.** If conversations fail during a whole-archive
  export, this file in the ZIP lists their titles, ids and errors. Take the
  titles and ids out before you attach it to a bug report.
- **Output.** Exports are ordinary files in `Downloads/claude-exports/`. They
  contain whatever your conversations contain, so treat them accordingly.
- **Opening an HTML export.** The page embeds its own CSS and has no scripts,
  but if a message contains an image that points at a web address, your browser
  will load that image from that address when you open the file.

**Permissions**

| Permission | Why |
|---|---|
| `downloads` | Save the exported files and the ZIP. |
| `offscreen` | Turn the export into a `blob:` URL that can be downloaded; a Manifest V3 service worker cannot do that itself. |
| `storage` | Remember your format choice, and keep export progress while the popup is closed. |
| `activeTab` | Read the address of the tab you clicked the extension on, to tell whether it is a claude.ai conversation and which one. |
| `scripting` | Add the content script to a claude.ai tab that was already open when the extension was installed. Used together with `activeTab`, so only on the tab you invoke it on. |
| Content script on `https://claude.ai/*` | Make the API requests above from the page, so they are same-origin. |

## Limits

- **Unofficial and unsupported.** The extension reads your conversations
  through the same web endpoints the claude.ai page uses, and sends the same
  `anthropic-client-platform: web_claude_ai` header the page sends. Those
  endpoints are undocumented and can change without notice; if they do,
  exports will fail until the extension is updated. Whether scripted access of
  this kind suits you under the terms you agreed to with Anthropic is for you
  to judge.
- **Not yet run against the live site.** See
  [What has been tested](#what-has-been-tested).
- **Archive size.** The ZIP writer does not implement ZIP64, so an archive is
  capped at 65,535 files and 4 GB. The whole archive is also built in memory
  before it is saved.
- **Attachments** are not downloaded (see above).

## How it works

| Piece | Job |
|---|---|
| `src/content/` | The only code that calls the claude.ai API. Runs in the page, so requests are same-origin. |
| `src/background/` | Owns the export job: paging, concurrency, retries, downloads. Keeps going when the popup closes. |
| `src/offscreen/` | Turns text or bytes into a `blob:` URL — MV3 service workers have no `URL.createObjectURL`. |
| `src/popup/` | A view over the worker's job state. |
| `src/core/` | Pure functions: thread building, renderers, ZIP writer, retry, pool, paging. No `chrome.*`, no DOM, no network — all unit-tested. |

API calls are relayed through the content script on purpose. A `fetch` from the
service worker is treated as cross-site, so the `SameSite` session cookie would
be dropped and every request would come back unauthorized.

Extension messages are JSON and capped at 64 MiB each, so the finished ZIP is
handed from the service worker to the offscreen document as base64 parts rather
than as raw bytes.

## Development

```bash
npm test                                  # 93 unit + integration tests
npm run package                           # out/claude-conversation-exporter-<version>.zip
node tools/make-fixtures.js some.har      # regenerate anonymised fixtures from a capture
node tools/make-fixtures.js --rescrub     # re-apply the anonymiser to fixtures/*.json
node tools/replay-har.js some.har out/    # replay real captures into a real ZIP
node tools/screenshots.js                 # end-to-end run in Chromium + screenshots
node tools/e2e-checks.js                  # end-to-end checks through the real toolbar popup
```

The tests use Node's built-in runner and need no packages installed (developed
on Node 22). The ZIP tests read archives back with `python3`'s `zipfile`, an
independent implementation, so that needs to be on your `PATH`.

`tools/screenshots.js` loads the unpacked extension in Chromium through
Playwright, answers claude.ai requests locally with invented conversations, and
drives a single export and a whole-archive export through the real service
worker. It then checks the downloaded ZIP and that abandoned branches, thinking
and tool blocks are absent from the transcript. It needs `playwright-core`,
which is deliberately not a dependency of the extension; the header of the file
has the two commands.

`tools/e2e-checks.js` covers what that script cannot: it opens the real
toolbar popup the way a click does, so the `activeTab` grant and the on-demand
injection of the content script are exercised. It checks a tab that was open
before the extension was installed, a tab left over from before a reload, a
conversation that fails, and a service worker stopped in the middle of an
export. claude.ai is faked there too.

`npm run package` writes the archive for the Chrome Web Store: `manifest.json`,
`LICENSE`, `icons/` and `src/` (which includes marked's licence), and nothing
else.

Fixtures under `fixtures/` are derived from a real capture, so that branch
handling is tested against a real conversation's shape. The anonymiser
(`tools/anonymise.js`) works as an allow-list: a value is kept only if it is
known to be harmless, and everything else is replaced, including fields it has
never seen.

- Replaced: all text (by filler of the same length), every id (by a hash),
  web-search citations and all URLs (by `example.com` placeholders), the
  account id in attachment paths, attachment names, tool and integration
  names, image sizes and colours, and every timestamp (renumbered in order,
  one minute apart, from 2026-01-01).
- Kept: the message tree, which blocks each message has and in what order, how
  many messages, citations and attachments there are, how long each text is,
  the order in which things happened, boolean settings flags, and API
  vocabulary such as `human`/`assistant` and the model id.

`test/fixtures.test.js` checks every string and number in the fixtures against
a second list of allowed shapes, written separately from the anonymiser, and
fails if anything else turns up.

## Licence

[MIT](LICENSE).

Third-party code: `src/vendor/marked.esm.js` is [marked](https://github.com/markedjs/marked)
18.0.11, unmodified, under the MIT licence. Its licence text is in
[`src/vendor/marked.LICENSE`](src/vendor/marked.LICENSE) and ships in the
packaged extension. It renders Markdown to HTML for the HTML export.
