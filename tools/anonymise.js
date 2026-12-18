// Anonymiser for conversation payloads that become test fixtures.
//
// The rule is an allow-list, not a block-list: a value survives only if it is
// known to be harmless. Everything else is replaced, including fields this
// file has never heard of, so a new field in a future capture cannot slip
// through unnoticed.
//
// Two layers:
//
//   scrubConversation  for a raw capture. Hashes every id, replaces prose,
//                      thinking and tool input/output, renames attachments,
//                      and then runs neutralise.
//   neutralise         replaces what still describes the outside world or the
//                      person: web-search citations (title, url, site), other
//                      absolute URLs, the account id in attachment paths, tool
//                      and integration names, image colours and sizes, and
//                      every timestamp. It finishes with the allow-list pass:
//                      any string that is not filler, a placeholder, a hashed
//                      id, a synthetic timestamp or a listed enum value
//                      becomes filler, and any number outside a short list of
//                      structural keys becomes 0.
//
// neutralise is idempotent: placeholders are numbered by first appearance and
// timestamps by rank, so running it over an already-neutralised conversation
// changes nothing. That is what lets it be applied to committed fixtures whose
// source capture is gone. It is not a substitute for scrubConversation on a
// raw capture: it cannot tell a real id from a hashed one.
//
// What survives, by design: the message tree, block types and order, the
// number of messages, blocks, citations and attachments, text lengths,
// citation index ranges, the order of timestamps (not their values or gaps),
// boolean flags and the enum values listed in ENUMS.
//
// If a new capture has a legitimate new enum value (say a new stop_reason), it
// comes out as filler. Add the value to ENUMS on purpose; do not loosen the
// rule.

import { createHash } from 'node:crypto';

const WORDS = ('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod '
  + 'tempor incididunt ut labore et dolore magna aliqua enim minim veniam quis').split(' ');

export const PLACEHOLDER_ORG = '00000000-0000-4000-a000-000000000000';
export const PLACEHOLDER_DOMAIN = 'example.com';

// The only conversation titles a fixture may carry.
export const FIXTURE_NAMES = ['Branched conversation', 'Conversation with attachments'];

// Timestamps are renumbered onto this grid: the earliest becomes the anchor,
// the next distinct one a step later, and so on.
export const TIMESTAMP_ANCHOR = Date.UTC(2026, 0, 1);
export const TIMESTAMP_STEP_MS = 60_000;

// Values that describe the person's files and are of no use to a test.
export const CONSTANTS = {
  primary_color: '808080',
  image_width: 640,
  image_height: 480,
  page_count: 1,
  token_count: 1000,
};

// Numbers that are structure, not content.
const NUMERIC_KEYS = new Set(['index', 'start_index', 'end_index', ...Object.keys(CONSTANTS)]);

// Closed vocabularies of the API, as seen so far. Keyed by field name.
export const ENUMS = {
  type: ['text', 'thinking', 'tool_use', 'tool_result', 'redacted', 'webpage_metadata'],
  sender: ['human', 'assistant'],
  stop_reason: ['end_turn', 'user_canceled'],
  input_mode: ['text'],
  file_kind: ['image', 'document'],
  file_variant: ['original', 'preview', 'thumbnail'],
  icon_name: ['globe', 'file', 'commandLine', 'edit', 'commandLinePrompt', 'bookText'],
  tool_origin: ['first_party'],
  citations_grouping_mode: ['combine', 'paragraph_end'],
  output_format_category: ['other', 'none', 'md'],
  effective_thinking_mode: ['auto'],
  thinking_mode: ['auto'],
  tool_search_mode: ['auto'],
  effort_level: ['high'],
  platform: ['CLAUDE_AI'],
  model: ['claude-opus-5'],
  name: FIXTURE_NAMES,
};

export const idFor = (real) => {
  const h = createHash('sha256').update(String(real)).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

// Deterministic filler of roughly the same length as the original.
export const filler = (real) => {
  if (typeof real !== 'string' || real === '') return real;
  const seed = parseInt(createHash('sha256').update(real).digest('hex').slice(0, 8), 16);
  const words = [];
  let n = seed;
  let len = 0;
  while (len < real.length) {
    n = (n * 1103515245 + 12345) >>> 0;
    const w = WORDS[n % WORDS.length];
    words.push(w);
    len += w.length + 1;
  }
  return words.join(' ').slice(0, Math.max(real.length, 1));
};

// True for anything filler() can produce: filler words separated by single
// spaces, the last one possibly cut short.
export const isFiller = (value) => {
  const tokens = value.split(' ');
  const last = tokens.pop();
  return tokens.every((t) => WORDS.includes(t)) && WORDS.some((w) => w.startsWith(last));
};

// ------------------------------------------------------------ shapes

const ABSOLUTE_URL = /^https?:\/\//i;
const FILE_PATH = /^\/api\/[^/]+\/files\/([^/]+)(\/.*)?$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
const ID_KEY = /(^|_)(uuid|id)$/;
const PLAIN_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

// What idFor and the citation numbering produce.
const HASHED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/;
const SYNTHETIC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000000Z$/;
const SITE = `site-\\d+\\.${PLACEHOLDER_DOMAIN.replace('.', '\\.')}`;
const PLACEHOLDER_URL = new RegExp(`^https://${SITE}/(page-\\d+|favicon\\.ico)$`);
const PLACEHOLDER_PATH = new RegExp(`^/api/${PLACEHOLDER_ORG}/files/[0-9a-f-]{36}(/[a-z_]+)?$`);

// Per-field placeholder shapes. A field not listed here may only hold filler,
// a listed enum value, or one of the shapes accepted for every field below.
const PLACEHOLDERS = {
  site_domain: new RegExp(`^${SITE}$`),
  site_name: /^Example Site \d+$/,
  source: /^Example Site \d+$/,
  title: /^Example page \d+$/,
  file_name: /^attachment-\d+(\.[a-z0-9]{1,5})?$/,
  name: /^tool_\d+$/,
  origin_tool_name: /^tool_\d+$/,
  integration_name: /^Integration \d+$/,
  primary_color: new RegExp(`^${CONSTANTS.primary_color}$`),
};

// The allow-list itself. Exported so the rule can be tested directly.
export function isAllowedString(key, value) {
  if (value === '' || value === 'redacted') return true;
  if (isFiller(value)) return true;
  if (ID_KEY.test(key)) return HASHED_ID.test(value);
  if (SYNTHETIC_TIMESTAMP.test(value)) return true;
  if (PLACEHOLDER_URL.test(value) || PLACEHOLDER_PATH.test(value)) return true;
  if (PLACEHOLDERS[key]?.test(value)) return true;
  return Boolean(ENUMS[key]?.includes(value));
}

// ------------------------------------------------------------ neutralise

// Hands out stable numbers in order of first appearance.
const counter = () => {
  const seen = new Map();
  return (key) => {
    if (!seen.has(key)) seen.set(key, seen.size + 1);
    return seen.get(key);
  };
};

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};

// Favicon services carry the real site in a query parameter, not in the host.
const faviconTarget = (url) => {
  try {
    const u = new URL(url);
    return (u.searchParams.get('domain') ?? u.searchParams.get('domain_url') ?? '')
      .replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '').toLowerCase();
  } catch {
    return '';
  }
};

const isToolBlock = (value) => value.type === 'tool_use' || value.type === 'tool_result';

function createNeutraliser() {
  const siteNo = counter();
  const pageNo = counter();
  const refNo = counter();
  const toolNo = counter();
  const integrationNo = counter();

  const siteDomain = (site) => `site-${siteNo(site || 'unknown')}.${PLACEHOLDER_DOMAIN}`;
  const siteName = (site) => `Example Site ${siteNo(site || 'unknown')}`;
  const pageUrl = (url, site) => `https://${siteDomain(site ?? hostOf(url))}/page-${pageNo(url)}`;
  const pageTitle = (url) => `Example page ${pageNo(url)}`;
  const iconUrl = (site) => `https://${siteDomain(site)}/favicon.ico`;
  const refId = (uuid) => `00000000-0000-4000-a000-${String(refNo(uuid)).padStart(12, '0')}`;
  const toolName = (name) => `tool_${toolNo(name)}`;
  const integrationName = (name) => `Integration ${integrationNo(name)}`;

  // An icon URL names its site either in a query parameter (favicon services)
  // or, once neutralised, in its own host.
  const iconSite = (url) => faviconTarget(url) || hostOf(url);

  // The fields of a citation that are replaced as a set. Anything else in it
  // goes through the ordinary walk.
  const rest = (object, handled, fileUuid) => Object.fromEntries(Object.entries(object)
    .map(([k, v]) => [k, handled.includes(k) ? v : walk(v, k, fileUuid)]));

  function citation(c, fileUuid) {
    // Keyed by the URL's host first, so a citation and its sources (which
    // repeat the same URL) always land on the same placeholder site.
    const site = hostOf(c.url)
      || String(c.metadata?.site_domain ?? '').replace(/^www\./, '').toLowerCase();
    const out = rest(c, ['uuid', 'url', 'title', 'origin_tool_name', 'metadata', 'sources'], fileUuid);

    if (typeof c.uuid === 'string') out.uuid = refId(c.uuid);
    if (typeof c.url === 'string') out.url = pageUrl(c.url, site);
    if (typeof c.title === 'string') out.title = pageTitle(c.url ?? c.title);
    if (typeof c.origin_tool_name === 'string') out.origin_tool_name = toolName(c.origin_tool_name);

    if (c.metadata && typeof c.metadata === 'object') {
      out.metadata = rest(c.metadata, ['site_domain', 'site_name', 'favicon_url'], fileUuid);
      if ('site_domain' in c.metadata) out.metadata.site_domain = siteDomain(site);
      if ('site_name' in c.metadata) out.metadata.site_name = siteName(site);
      if ('favicon_url' in c.metadata) out.metadata.favicon_url = iconUrl(site);
    }

    if (Array.isArray(c.sources)) {
      out.sources = c.sources.map((s) => {
        if (!s || typeof s !== 'object') return s;
        const sourceSite = hostOf(s.url) || site;
        const src = rest(s, ['uuid', 'url', 'title', 'source', 'icon_url'], fileUuid);
        if (typeof s.uuid === 'string') src.uuid = refId(s.uuid);
        if (typeof s.url === 'string') src.url = pageUrl(s.url, sourceSite);
        if (typeof s.title === 'string') src.title = pageTitle(s.url ?? s.title);
        if (typeof s.source === 'string') src.source = siteName(sourceSite);
        if (typeof s.icon_url === 'string') src.icon_url = iconUrl(sourceSite);
        return src;
      });
    }
    return out;
  }

  // Attachment paths look like /api/<account id>/files/<file id>/<variant>.
  // The account id is replaced outright; the file id is replaced with the
  // (already anonymised) id of the file entry the path belongs to.
  const filePath = (value, fileUuid) => {
    const m = value.match(FILE_PATH);
    if (!m) return value;
    return `/api/${PLACEHOLDER_ORG}/files/${fileUuid ?? m[1]}${m[2] ?? ''}`;
  };

  function walk(value, key, fileUuid) {
    if (typeof value === 'string') {
      if (FILE_PATH.test(value)) return filePath(value, fileUuid);
      if (ABSOLUTE_URL.test(value)) {
        return /icon/i.test(key ?? '') ? iconUrl(iconSite(value)) : pageUrl(value);
      }
      if (key === 'integration_name') return integrationName(value);
      if (key in CONSTANTS) return CONSTANTS[key];
      return value;
    }
    if (typeof value === 'number') return key in CONSTANTS ? CONSTANTS[key] : value;
    if (Array.isArray(value)) {
      if (key === 'citations') {
        return value.map((c) => (c && typeof c === 'object' ? citation(c, fileUuid) : walk(c, key, fileUuid)));
      }
      return value.map((v) => walk(v, key, fileUuid));
    }
    if (value && typeof value === 'object') {
      const scope = typeof value.file_uuid === 'string' ? value.file_uuid : fileUuid;
      const tool = isToolBlock(value);
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [
        k,
        tool && k === 'name' && typeof v === 'string' ? toolName(v) : walk(v, k, scope),
      ]));
    }
    return value;
  }

  return walk;
}

// Replaces every timestamp with its rank on a fixed grid. Order and equality
// survive; dates, times of day and the gaps between events do not.
function renumberTimestamps(conversation) {
  const found = new Set();
  const collect = (value) => {
    if (typeof value === 'string') {
      if (TIMESTAMP.test(value)) found.add(value);
    } else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  };
  collect(conversation);

  const ordered = [...found].sort((a, b) => (Date.parse(a) - Date.parse(b)) || (a < b ? -1 : 1));
  const synthetic = new Map(ordered.map((stamp, rank) => [
    stamp,
    new Date(TIMESTAMP_ANCHOR + rank * TIMESTAMP_STEP_MS).toISOString().replace('.000Z', '.000000Z'),
  ]));

  const replace = (value) => {
    if (typeof value === 'string') return synthetic.get(value) ?? value;
    if (Array.isArray(value)) return value.map(replace);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v)]));
    }
    return value;
  };
  return replace(conversation);
}

// The allow-list pass. Whatever the earlier steps did not turn into something
// recognisably harmless is replaced here.
function enforceAllowList(conversation) {
  const keyNo = counter();
  const safeKey = (key) => (PLAIN_KEY.test(key) ? key : `key_${keyNo(key)}`);

  const walk = (value, key) => {
    if (typeof value === 'string') return isAllowedString(key, value) ? value : filler(value);
    if (typeof value === 'number') return NUMERIC_KEYS.has(key) ? value : 0;
    if (Array.isArray(value)) return value.map((v) => walk(v, key));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [safeKey(k), walk(v, k)]));
    }
    return value;
  };
  return walk(conversation, '');
}

export function neutralise(conversation) {
  return enforceAllowList(renumberTimestamps(createNeutraliser()(conversation)));
}

// ------------------------------------------------------------ full scrub

// Keeps a short, plain extension and nothing else of the real file name.
const attachmentName = (file, i) => {
  const real = String(file.file_name ?? file.name ?? '');
  const ext = real.match(/\.([A-Za-z0-9]{1,5})$/);
  return `attachment-${i + 1}${ext ? `.${ext[1].toLowerCase()}` : ''}`;
};

const renameFiles = (list) => (Array.isArray(list)
  ? list.map((f, i) => (f && typeof f === 'object' ? { ...f, file_name: attachmentName(f, i) } : f))
  : list);

const scrubBlock = (b) => {
  if (!b || typeof b !== 'object') return b;
  const out = { ...b };
  if (typeof out.text === 'string') out.text = filler(out.text);
  if (typeof out.thinking === 'string') out.thinking = filler(out.thinking);
  if (typeof out.message === 'string') out.message = filler(out.message);
  if (Array.isArray(out.summaries)) out.summaries = out.summaries.map((s) => ({ ...s, summary: filler(s.summary) }));
  if (out.input) out.input = { redacted: true };
  if (out.display_content) out.display_content = { type: 'text', text: 'redacted' };
  if (out.content) out.content = Array.isArray(out.content) ? [{ type: 'redacted' }] : 'redacted';
  if (out.structured_content) delete out.structured_content;
  return out;
};

// Every id, wherever it sits, is replaced by a hash of itself. The same real
// id always gives the same hash, so parent links and the leaf pointer still
// line up.
const hashIds = (value, key) => {
  if (typeof value === 'string') return ID_KEY.test(key) && value !== '' ? idFor(value) : value;
  if (Array.isArray(value)) return value.map((v) => hashIds(v, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hashIds(v, k)]));
  }
  return value;
};

export function scrubConversation(c, name) {
  if (!FIXTURE_NAMES.includes(name)) {
    throw new Error(`"${name}" is not a fixture name. Add it to FIXTURE_NAMES in tools/anonymise.js first.`);
  }
  return neutralise(hashIds({
    ...c,
    name,
    summary: '',
    chat_messages: (c.chat_messages || []).map((m) => ({
      ...m,
      text: filler(m.text),
      content: (m.content || []).map(scrubBlock),
      files: renameFiles(m.files || []),
      ...('files_v2' in m ? { files_v2: renameFiles(m.files_v2) } : {}),
      ...('attachments' in m ? { attachments: renameFiles(m.attachments) } : {}),
    })),
  }, ''));
}
