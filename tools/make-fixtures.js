// Derives test fixtures from a captured HAR. The rules live in anonymise.js and
// work as an allow-list: ids are hashed, text is replaced with filler,
// citations, URLs, account ids, tool names and file details become
// placeholders, timestamps are renumbered, and any field the anonymiser does
// not recognise is replaced too. What is kept is the shape: the message tree,
// block types, counts, text lengths and the order of events.
//
//   node tools/make-fixtures.js some.har          # rebuild fixtures from a capture
//   node tools/make-fixtures.js --rescrub         # re-apply the idempotent pass to fixtures/*.json
//   node tools/make-fixtures.js --rescrub a.json  # ...or to the files named
//
// --rescrub exists for when the anonymiser gains a rule and the original
// capture is no longer around. It is only for files that have been through
// the full scrub before: it cannot hash ids, because it cannot tell a real id
// from a hashed one.
//
// Run `npm test` afterwards and read the diff before committing:
// test/fixtures.test.js checks every string and number in fixtures/ with a
// second, independent list of what is allowed.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { scrubConversation, neutralise } from './anonymise.js';

const args = process.argv.slice(2);

if (args[0] === '--rescrub') {
  const files = args.length > 1
    ? args.slice(1)
    : readdirSync('fixtures').filter((f) => f.endsWith('.json')).sort().map((f) => `fixtures/${f}`);
  for (const file of files) {
    const before = readFileSync(file, 'utf8');
    const after = JSON.stringify(neutralise(JSON.parse(before)), null, 2);
    if (after !== before) writeFileSync(file, after);
    console.log(`${file}: ${after === before ? 'already clean' : 'rewritten'}`);
  }
} else if (args[0]) {
  const har = JSON.parse(readFileSync(args[0], 'utf8'));
  const convs = [];
  for (const e of har.log.entries) {
    const u = e.request.url;
    if (!u.includes('/chat_conversations/') || u.includes('composer') || !u.includes('tree=True')) continue;
    let t = e.response.content.text;
    if (!t) continue;
    if (e.response.content.encoding === 'base64') t = Buffer.from(t, 'base64').toString('utf8');
    convs.push(JSON.parse(t));
  }

  const branched = convs.reduce((a, b) => (b.chat_messages.length > a.chat_messages.length ? b : a));
  writeFileSync('fixtures/branched.json',
    JSON.stringify(scrubConversation(branched, 'Branched conversation'), null, 2));

  const withFiles = convs.find((c) => c.chat_messages.some((m) => (m.files || []).length));
  if (withFiles && withFiles !== branched) {
    writeFileSync('fixtures/with-files.json',
      JSON.stringify(scrubConversation(withFiles, 'Conversation with attachments'), null, 2));
  }

  console.log('conversations in HAR:', convs.length);
  console.log('branched.json: messages =', branched.chat_messages.length);
} else {
  console.error('usage: node tools/make-fixtures.js <capture.har> | --rescrub [fixture.json ...]');
  process.exit(1);
}
