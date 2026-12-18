// Independent check of what an anonymised conversation may contain.
//
// Deliberately not built from tools/anonymise.js: the patterns are written out
// again here, so a mistake in the anonymiser's own allow-list cannot hide
// itself. Every string must be one of: empty, lorem filler, the literal
// "redacted", a hashed id, a synthetic timestamp, a placeholder, or a value
// from a fixed enum. Every number must sit under a structural key.

const FILLER_WORDS = ('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod '
  + 'tempor incididunt ut labore et dolore magna aliqua enim minim veniam quis').split(' ');

const isFiller = (value) => {
  const tokens = value.split(' ');
  const last = tokens.pop();
  return tokens.every((t) => FILLER_WORDS.includes(t)) && FILLER_WORDS.some((w) => w.startsWith(last));
};

const ORG = '00000000-0000-4000-a000-000000000000';
const HASHED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/;

// Timestamps are renumbered: whole minutes counted up from 2026-01-01T00:00Z.
const GRID_START = Date.UTC(2026, 0, 1);
const GRID_STEP = 60_000;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000000Z$/;

// uuid, file_uuid, parent_message_uuid, id, tool_use_id, ... : hashed ids only.
const ANY_ID_KEY = /(^|_)(uuid|id)$/;

const BY_KEY = {
  created_at: TIMESTAMP,
  updated_at: TIMESTAMP,
  start_timestamp: TIMESTAMP,
  stop_timestamp: TIMESTAMP,

  url: new RegExp(`^(https://site-\\d+\\.example\\.com/page-\\d+|/api/${ORG}/files/[0-9a-f-]{36}/[a-z_]+)$`),
  preview_url: new RegExp(`^/api/${ORG}/files/[0-9a-f-]{36}/[a-z_]+$`),
  thumbnail_url: new RegExp(`^/api/${ORG}/files/[0-9a-f-]{36}/[a-z_]+$`),
  favicon_url: /^https:\/\/site-\d+\.example\.com\/favicon\.ico$/,
  icon_url: /^https:\/\/site-\d+\.example\.com\/favicon\.ico$/,
  integration_icon_url: /^https:\/\/site-\d+\.example\.com\/favicon\.ico$/,
  site_domain: /^site-\d+\.example\.com$/,
  site_name: /^Example Site \d+$/,
  source: /^Example Site \d+$/,
  title: /^Example page \d+$/,

  file_name: /^attachment-\d+(\.[a-z0-9]{1,5})?$/,
  name: /^(tool_\d+|Branched conversation|Conversation with attachments)$/,
  origin_tool_name: /^tool_\d+$/,
  integration_name: /^Integration \d+$/,
  primary_color: /^808080$/,

  type: /^(text|thinking|tool_use|tool_result|redacted|webpage_metadata)$/,
  sender: /^(human|assistant)$/,
  stop_reason: /^(end_turn|user_canceled)$/,
  input_mode: /^text$/,
  file_kind: /^(image|document)$/,
  file_variant: /^(original|preview|thumbnail)$/,
  icon_name: /^(globe|file|commandLine|edit|commandLinePrompt|bookText)$/,
  tool_origin: /^first_party$/,
  citations_grouping_mode: /^(combine|paragraph_end)$/,
  output_format_category: /^(other|none|md)$/,
  effective_thinking_mode: /^auto$/,
  thinking_mode: /^auto$/,
  tool_search_mode: /^auto$/,
  effort_level: /^high$/,
  platform: /^CLAUDE_AI$/,
  model: /^claude-opus-5$/,
};

// Numbers: a few describe files and are pinned to one value, a few are
// structure and may be anything, and every other number must be 0.
const FIXED_NUMBERS = { image_width: 640, image_height: 480, page_count: 1, token_count: 1000 };
const FREE_NUMBERS = new Set(['index', 'start_index', 'end_index']);

// Returns a list of problems; an empty list means the conversation is clean.
// Values are left out of the messages on purpose: a failure in CI must not
// print the very thing that should not have been there.
export function auditConversation(conversation) {
  const problems = [];
  const stamps = new Set();

  const walk = (value, key, path) => {
    if (typeof value === 'string') {
      if (value === '' || value === 'redacted' || isFiller(value)) return;
      if (ANY_ID_KEY.test(key)) {
        if (!HASHED_ID.test(value)) problems.push(`${path}: not a hashed id`);
      } else if (!BY_KEY[key]) problems.push(`${path}: unexpected text (${value.length} characters)`);
      else if (!BY_KEY[key].test(value)) problems.push(`${path}: not a placeholder for "${key}" (${value.length} characters)`);
      else if (BY_KEY[key] === TIMESTAMP) stamps.add(value);
    } else if (typeof value === 'number') {
      if (key in FIXED_NUMBERS) {
        if (value !== FIXED_NUMBERS[key]) problems.push(`${path}: "${key}" is not the fixed value`);
      } else if (!FREE_NUMBERS.has(key) && value !== 0) {
        problems.push(`${path}: unexpected number`);
      }
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, key, `${path}[${i}]`));
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k)) problems.push(`${path}: unexpected key name`);
        walk(v, k, `${path}.${k}`);
      }
    }
  };
  walk(conversation, '', '$');

  // The timestamps must be exactly the grid 0..n-1: no real instant fits that
  // by accident, and it proves gaps and dates are gone.
  const minutes = [...stamps].map((s) => (Date.parse(s) - GRID_START) / GRID_STEP).sort((a, b) => a - b);
  if (minutes.some((m, i) => m !== i)) problems.push('$: timestamps are not the renumbered grid');

  return problems;
}
