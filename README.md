# Claude Conversation Exporter

Chrome extension that saves your claude.ai conversations as Markdown, plain text, HTML or JSON. One conversation at a time, or all of them in one ZIP.

<img src="docs/screenshots/popup-ready.png" width="300" alt="The popup with the format checkboxes and the two export buttons"> <img src="docs/screenshots/popup-done.png" width="300" alt="The popup after exporting 48 of 48 conversations">

If you edited a prompt or regenerated a reply, Claude keeps the old version too. The export only has the branch you see on screen. Tick JSON if you want everything.

## Install

It's not in the Chrome Web Store yet. You need Chrome 116 or newer. Edge should work but I haven't tried it.

1. Download or clone this repo.
2. Open `chrome://extensions` and turn on Developer mode.
3. Click Load unpacked and pick this folder.

## Use

Open claude.ai, click the extension icon, tick the formats you want and click Export this conversation or Export all conversations. The files end up in `Downloads/claude-exports/`.

When you export everything, keep the claude.ai tab open. You can close the popup. If some conversations fail, they're listed in `export-errors.txt` in the ZIP.

## Good to know

- Uploaded files and images aren't downloaded.
- Thinking, tool calls and web searches are only in the JSON.
- It's only been tested against a fake claude.ai so far, not with a real account. If it breaks, open an issue with the error, but leave out titles and ids.
- It uses the same undocumented endpoints as the claude.ai page, so it can stop working when they change. Check for yourself if that's fine under Anthropic's terms.

## Privacy

It only talks to claude.ai, from your own tab with your own login. The requests carry the same client header the website sends. There's no server and no tracking, and your messages aren't stored by the extension, only in the files you save. It has no access to other sites. It reads one claude.ai cookie, to see which organisation you're using.

If a message has an image from the web in it, your browser loads that image when you open the HTML export.

## Development

No build step. The tests need Node 22 and `python3`.

```
npm test
npm run package
```

`tools/screenshots.js` and `tools/e2e-checks.js` run the extension in a real browser. How to run them is at the top of each file.

MIT licensed, see [LICENSE](LICENSE). Uses [marked](https://github.com/markedjs/marked) for the HTML export. Not affiliated with Anthropic.
