import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neutralise, scrubConversation, PLACEHOLDER_ORG } from '../tools/anonymise.js';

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
  const out = scrubConversation(raw(), 'Fixture');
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
  const out = scrubConversation(raw(), 'Fixture');
  const block = out.chat_messages[1].content[1];
  assert.equal(block.citations.length, 3);
  for (const c of block.citations) {
    assert.equal(c.start_index, 3);
    assert.equal(c.end_index, 9);
    assert.equal(c.origin_tool_name, 'web_search');
    assert.equal(c.metadata.type, 'webpage_metadata');
    assert.equal(c.sources.length, 1);
  }
});

test('replaces the account id in attachment paths and points them at the anonymised file id', () => {
  const out = scrubConversation(raw(), 'Fixture');
  const [file] = out.chat_messages[0].files;
  assert.equal(file.preview_url, `/api/${PLACEHOLDER_ORG}/files/${file.file_uuid}/preview`);
  assert.equal(file.thumbnail_asset.url, `/api/${PLACEHOLDER_ORG}/files/${file.file_uuid}/thumbnail`);
  assert.doesNotMatch(JSON.stringify(out), /a1111111/);
});

test('replaces stray absolute urls outside citations', () => {
  const out = scrubConversation(raw(), 'Fixture');
  const tool = out.chat_messages[1].content[0];
  assert.match(tool.integration_icon_url, /^https:\/\/site-\d+\.example\.com\/favicon\.ico$/);
  // The fetched site and its later citations share one placeholder site.
  assert.equal(new URL(tool.integration_icon_url).hostname,
    out.chat_messages[1].content[1].citations[0].metadata.site_domain);
});

test('neutralise is idempotent', () => {
  const once = neutralise(raw());
  assert.deepEqual(neutralise(once), once);
  const scrubbed = scrubConversation(raw(), 'Fixture');
  assert.deepEqual(neutralise(scrubbed), scrubbed);
});

test('neutralise does not mutate its input', () => {
  const input = raw();
  const snapshot = JSON.stringify(input);
  neutralise(input);
  assert.equal(JSON.stringify(input), snapshot);
});
