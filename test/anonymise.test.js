import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  neutralise, scrubConversation, isAllowedString, filler, PLACEHOLDER_ORG, FIXTURE_NAMES,
} from '../tools/anonymise.js';
import { auditConversation } from './fixture-audit.js';

const NAME = FIXTURE_NAMES[0];

// Invented data throughout: the sites, titles and ids below are made up.
const citation = (uuid, url, title, domain, siteName) => ({
  uuid,
  title,
  url,
  metadata: {
    type: 'webpage_metadata',
    site_domain: domain,
    favicon_url: `https://icons.invalid/s2/favicons?sz=64&domain=${domain}`,
    site_name: siteName,
  },
  origin_tool_name: 'web_search',
  sources: [{ title, url, icon_url: `https://icons.invalid/s2/favicons?sz=64&domain=${domain}`, source: siteName, uuid }],
  start_index: 3,
  end_index: 9,
});

const raw = () => ({
  uuid: 'c0000000-0000-0000-0000-000000000001',
  name: 'Where to buy a kettle',
  summary: 'Kettle shopping',
  current_leaf_message_uuid: 'm2',
  chat_messages: [
    {
      uuid: 'm1',
      parent_message_uuid: 'root',
      sender: 'human',
      text: '',
      content: [{ type: 'text', text: 'Where can I buy a kettle?' }],
      files: [{
        uuid: 'f1',
        file_uuid: 'f1',
        file_name: 'receipt.jpg',
        preview_url: '/api/a1111111-1111-4111-8111-111111111111/files/f1/preview',
        thumbnail_asset: { url: '/api/a1111111-1111-4111-8111-111111111111/files/f1/thumbnail', file_variant: 'thumbnail' },
      }],
    },
    {
      uuid: 'm2',
      parent_message_uuid: 'm1',
      sender: 'assistant',
      text: '',
      content: [
        { type: 'tool_use', id: 't1', name: 'web_fetch', input: { url: 'https://www.kettle-barn.invalid/' },
          integration_icon_url: 'https://icons.invalid/s2/favicons?sz=64&domain=kettle-barn.invalid' },
        {
          type: 'text',
          text: 'Try Kettle Barn or Teapot World.',
          citations: [
            citation('u1', 'https://www.kettle-barn.invalid/kettles', 'Kettles | Kettle Barn', 'kettle-barn.invalid', 'Kettle Barn'),
            citation('u2', 'https://www.kettle-barn.invalid/sale', 'Sale | Kettle Barn', 'kettle-barn.invalid', 'Kettle Barn'),
            citation('u3', 'https://teapot-world.invalid/q/kettle', 'Kettle - Teapot World', 'teapot-world.invalid', 'Teapot World'),
          ],
        },
      ],
      files: [],
    },
  ],
});

test('replaces citation titles, urls and site details with placeholders', () => {
  const out = scrubConversation(raw(), NAME);
  const text = JSON.stringify(out);

  assert.doesNotMatch(text, /kettle|teapot|icons\.invalid/i);

  const [a, b, c] = out.chat_messages[1].content[1].citations;
  assert.match(a.url, /^https:\/\/site-\d+\.example\.com\/page-\d+$/);
  assert.match(a.title, /^Example page \d+$/);
  assert.match(a.metadata.site_domain, /^site-\d+\.example\.com$/);
  assert.match(a.metadata.site_name, /^Example Site \d+$/);
  assert.match(a.metadata.favicon_url, /^https:\/\/site-\d+\.example\.com\/favicon\.ico$/);
  assert.equal(a.sources[0].url, a.url);
  assert.equal(a.sources[0].title, a.title);
  assert.equal(a.sources[0].uuid, a.uuid);

  // Two pages of one site stay on one site; a different site stays different.
  assert.equal(a.metadata.site_domain, b.metadata.site_domain);
  assert.notEqual(a.url, b.url);
  assert.notEqual(a.metadata.site_domain, c.metadata.site_domain);
  assert.equal(new Set([a.uuid, b.uuid, c.uuid]).size, 3);
});

test('keeps the shape tests rely on: counts, index ranges and non-url fields', () => {
  const out = scrubConversation(raw(), NAME);
  const block = out.chat_messages[1].content[1];
  assert.equal(block.citations.length, 3);
  for (const c of block.citations) {
    assert.equal(c.start_index, 3);
    assert.equal(c.end_index, 9);
    assert.match(c.origin_tool_name, /^tool_\d+$/);
    assert.equal(c.metadata.type, 'webpage_metadata');
    assert.equal(c.sources.length, 1);
  }
});

test('replaces the account id in attachment paths and points them at the anonymised file id', () => {
  const out = scrubConversation(raw(), NAME);
  const [file] = out.chat_messages[0].files;
  assert.equal(file.preview_url, `/api/${PLACEHOLDER_ORG}/files/${file.file_uuid}/preview`);
  assert.equal(file.thumbnail_asset.url, `/api/${PLACEHOLDER_ORG}/files/${file.file_uuid}/thumbnail`);
  assert.doesNotMatch(JSON.stringify(out), /a1111111/);
});

test('replaces stray absolute urls outside citations', () => {
  const out = scrubConversation(raw(), NAME);
  const tool = out.chat_messages[1].content[0];
  assert.match(tool.integration_icon_url, /^https:\/\/site-\d+\.example\.com\/favicon\.ico$/);
  // The fetched site and its later citations share one placeholder site.
  assert.equal(new URL(tool.integration_icon_url).hostname,
    out.chat_messages[1].content[1].citations[0].metadata.site_domain);
});

test('neutralise is idempotent', () => {
  const once = neutralise(raw());
  assert.deepEqual(neutralise(once), once);
  const scrubbed = scrubConversation(raw(), NAME);
  assert.deepEqual(neutralise(scrubbed), scrubbed);
});

test('neutralise does not mutate its input', () => {
  const input = raw();
  const snapshot = JSON.stringify(input);
  neutralise(input);
  assert.equal(JSON.stringify(input), snapshot);
});

// ------------------------------------------------------------ allow-list

// A capture with a marker in every place a real one could hide: fields the
// anonymiser knows, fields it has never heard of, numbers, and key names.
const MARK = 'ZZREAL';
const hostile = () => ({
  uuid: 'c9',
  name: `${MARK} title`,
  summary: `${MARK} summary`,
  created_at: '2031-03-04T05:06:07.123456Z',
  updated_at: '2031-03-09T10:11:12.654321Z',
  current_leaf_message_uuid: 'm1',
  project_uuid: `${MARK}-project-id`,
  project: { uuid: 'p1', name: `${MARK} project` },
  model: `${MARK}-model`,
  [`${MARK} key with spaces`]: true,
  chat_messages: [{
    uuid: 'm1',
    parent_message_uuid: 'root',
    sender: 'human',
    stop_reason: `${MARK}_reason`,
    created_at: '2031-03-04T05:06:07.123456Z',
    updated_at: '2031-03-04T05:06:07.123457Z',
    text: `${MARK} text`,
    attachments: [{ id: `${MARK}-att`, file_name: `${MARK}.txt`, file_size: 4242, file_type: 'txt', extracted_content: `${MARK} pasted document` }],
    sync_sources: [{ type: 'gdrive', title: `${MARK} doc`, config: { uri: `${MARK}://doc` } }],
    files_v2: [{ file_uuid: `${MARK}-fu`, file_name: `${MARK}.final.PNG` }],
    files: [
      { uuid: 'f1', file_uuid: 'fu1', file_name: `${MARK}`, created_by: `${MARK} user`,
        created_at: '2031-03-05T00:00:00Z',
        thumbnail_url: `/api/${MARK}-org/files/${MARK}-file/thumbnail`,
        thumbnail_asset: { url: `/api/${MARK}-org/files/${MARK}-file/thumbnail`, primary_color: 'a1b2c3', image_width: 1179, image_height: 2556 },
        document_asset: { page_count: 37, token_count: 91234 },
        geo: { lat: 52.37, lon: 4.89 } },
    ],
    content: [
      { type: 'text', text: `see https://inline.${MARK}.test/x`, start_timestamp: '2031-03-04T05:06:08Z', stop_timestamp: '2031-03-04T05:06:09+00:00',
        citations: [{
          uuid: 'cu1', title: `${MARK} cite`, url: `https://www.${MARK}.test/item?q=${MARK}`, cited_text: `${MARK} quote`,
          origin_tool_name: `${MARK}_search`, start_index: 2, end_index: 5,
          metadata: { type: 'webpage_metadata', site_domain: `${MARK}.test`, site_name: MARK, favicon_url: `https://icons.invalid/f?domain=${MARK}.test`, description: `${MARK} desc` },
          sources: [{ uuid: 'su1', title: `${MARK} src`, url: `https://${MARK}.test/item`, source: MARK, icon_url: `https://icons.invalid/f?domain=${MARK}.test`, snippet: `${MARK} snippet` }],
        }] },
      { type: 'tool_use', id: 'toolu_1', name: `${MARK}Server:${MARK}_tool`, input: { q: MARK }, message: `${MARK} msg`,
        integration_name: `${MARK} Connector`, integration_icon_url: `https://${MARK}.test/icon.png`, icon_name: `${MARK}Icon`,
        display_content: { text: MARK }, context: { title: `${MARK} ctx` }, approval_key: `${MARK}key` },
      { type: 'tool_result', tool_use_id: 'toolu_1', name: `${MARK}Server:${MARK}_tool`, content: [{ type: 'text', text: MARK }],
        structured_content: { a: MARK }, display_content: { type: 'rich_link', link: { title: MARK, url: `https://${MARK}.test` } }, meta: { title: MARK } },
      { type: 'thinking', thinking: `${MARK} thought`, summaries: [{ summary: `${MARK} summary` }], signature: `${MARK}sig==` },
    ],
  }],
});

test('nothing from a capture survives outside the allow-list', () => {
  const out = scrubConversation(hostile(), NAME);
  const text = JSON.stringify(out);

  assert.doesNotMatch(text, new RegExp(MARK, 'i'));
  assert.doesNotMatch(text, /2031|4242|1179|2556|91234|52\.37|4\.89|a1b2c3|toolu_|icons\.invalid/);
  assert.deepEqual(auditConversation(out), []);
});

test('the structure a test needs is still there', () => {
  const out = scrubConversation(hostile(), NAME);
  const [m] = out.chat_messages;

  assert.equal(out.current_leaf_message_uuid, m.uuid);
  assert.deepEqual(m.content.map((b) => b.type), ['text', 'tool_use', 'tool_result', 'thinking']);
  assert.equal(m.content[1].id, m.content[2].tool_use_id);
  assert.equal(m.content[1].name, m.content[2].name);
  assert.match(m.content[1].name, /^tool_\d+$/);
  assert.match(m.content[1].integration_name, /^Integration \d+$/);
  assert.equal(m.sender, 'human');
  assert.equal(m.files.length, 1);
  assert.equal(m.attachments.length, 1);
  assert.equal(m.content[0].citations[0].start_index, 2);
  assert.equal(m.content[0].citations[0].end_index, 5);
});

test('attachment names keep a short extension and nothing else', () => {
  const [m] = scrubConversation(hostile(), NAME).chat_messages;
  assert.equal(m.files[0].file_name, 'attachment-1');       // no extension: none invented
  assert.equal(m.files_v2[0].file_name, 'attachment-1.png');
  assert.equal(m.attachments[0].file_name, 'attachment-1.txt');
});

test('timestamps are renumbered: order and equality kept, dates and gaps gone', () => {
  const out = scrubConversation(hostile(), NAME);
  const [m] = out.chat_messages;

  assert.equal(out.created_at, '2026-01-01T00:00:00.000000Z');
  assert.equal(m.created_at, out.created_at);                       // equal before, equal after
  assert.equal(m.updated_at, '2026-01-01T00:01:00.000000Z');        // one microsecond later: next step
  assert.equal(m.content[0].start_timestamp, '2026-01-01T00:02:00.000000Z');
  assert.equal(m.content[0].stop_timestamp, '2026-01-01T00:03:00.000000Z');
  assert.equal(m.files[0].created_at, '2026-01-01T00:04:00.000000Z');
  assert.equal(out.updated_at, '2026-01-01T00:05:00.000000Z');      // five days later: still one step
});

test('an enum value that is not on the list comes out as filler', () => {
  const [m] = scrubConversation(hostile(), NAME).chat_messages;
  assert.equal(m.stop_reason, filler(`${MARK}_reason`));
  assert.equal(m.content[1].icon_name, filler(`${MARK}Icon`));
});

test('the allow-list accepts placeholders only under the right key', () => {
  assert.ok(isAllowedString('sender', 'human'));
  assert.ok(!isAllowedString('text', 'human'));
  assert.ok(isAllowedString('name', 'tool_3'));
  assert.ok(!isAllowedString('name', 'web_search'));
  assert.ok(isAllowedString('text', 'lorem ipsum dol'));
  assert.ok(!isAllowedString('text', 'lorem ipsum dolphin'));
  assert.ok(!isAllowedString('uuid', '11111111-2222-3333-8444-555555555555'));
  assert.ok(!isAllowedString('created_at', '2026-08-14T09:31:22.123456Z'));
  assert.ok(!isAllowedString('url', 'https://example.org/'));
});

test('a fixture name has to be on the list', () => {
  assert.throws(() => scrubConversation(hostile(), 'My real chat title'), /not a fixture name/);
});

test('neutralise alone also leaves nothing readable behind', () => {
  const out = neutralise(hostile());
  assert.doesNotMatch(JSON.stringify(out), new RegExp(MARK, 'i'));
  assert.deepEqual(neutralise(out), out);
});
