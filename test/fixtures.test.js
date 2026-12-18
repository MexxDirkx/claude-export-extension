import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { neutralise, PLACEHOLDER_ORG } from '../tools/anonymise.js';
import { auditConversation } from './fixture-audit.js';

// Guards the committed fixtures: they were derived from a real capture, so
// nothing in them may point back at a real site, a real account or a real
// moment in time.

const dir = new URL('../fixtures/', import.meta.url);
const fixtures = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  .map((name) => ({ name, json: JSON.parse(readFileSync(new URL(name, dir), 'utf8')) }));

const strings = (value, out = []) => {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out));
  return out;
};

const citations = (conversation) => conversation.chat_messages
  .flatMap((m) => m.content ?? [])
  .flatMap((b) => b.citations ?? []);

test('there are fixtures to guard', () => {
  assert.ok(fixtures.length >= 2);
  assert.ok(fixtures.some(({ json }) => citations(json).length > 0), 'expected at least one fixture with citations');
});

for (const { name, json } of fixtures) {
  test(`${name}: every string is filler, a placeholder, a hashed id, a renumbered timestamp or an enum value`, () => {
    assert.deepEqual(auditConversation(json), []);
  });

  test(`${name}: every absolute url is on example.com`, () => {
    const hosts = new Set();
    for (const s of strings(json)) {
      for (const [, host] of s.matchAll(/https?:\/\/([^/\s"'?#]+)/gi)) hosts.add(host.toLowerCase());
    }
    const real = [...hosts].filter((h) => h !== 'example.com' && !h.endsWith('.example.com'));
    assert.deepEqual(real, []);
  });

  test(`${name}: citations carry only placeholder titles and sites`, () => {
    for (const c of citations(json)) {
      assert.match(c.title, /^Example page \d+$/);
      assert.match(c.metadata.site_domain, /^site-\d+\.example\.com$/);
      assert.match(c.metadata.site_name, /^Example Site \d+$/);
      for (const s of c.sources ?? []) {
        assert.match(s.title, /^Example page \d+$/);
        assert.match(s.source, /^Example Site \d+$/);
      }
    }
  });

  test(`${name}: attachment paths carry the placeholder account id`, () => {
    const paths = strings(json).filter((s) => /^\/api\/[^/]+\/files\//.test(s));
    for (const p of paths) assert.ok(p.startsWith(`/api/${PLACEHOLDER_ORG}/files/`), p);
  });

  test(`${name}: is up to date with the anonymiser`, () => {
    assert.deepEqual(neutralise(json), json);
  });
}
