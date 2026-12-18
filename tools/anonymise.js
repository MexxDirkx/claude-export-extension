// Anonymiser for conversation payloads that become test fixtures.
//
// Two layers:
//
//   scrubConversation  replaces everything a person wrote or read (prose,
//                      thinking, tool input/output, names, ids) and then runs
//                      neutralise.
//   neutralise         replaces what is left that still points at the outside
//                      world: web-search citations (title, url, site), favicon
//                      and other absolute URLs, and the account id embedded in
//                      attachment paths.
//
// neutralise is idempotent: placeholders are numbered by first appearance, so
// running it over an already-neutralised conversation changes nothing. That is
// what lets it be applied to committed fixtures whose source capture is gone.
//
// Structure is preserved throughout: the message tree, block types, citation
// counts and index ranges, attachment counts and timestamps all survive, so
// tests still run against real payload shapes.

import { createHash } from 'node:crypto';

const WORDS = ('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod '
  + 'tempor incididunt ut labore et dolore magna aliqua enim minim veniam quis').split(' ');

export const PLACEHOLDER_ORG = '00000000-0000-4000-a000-000000000000';
export const PLACEHOLDER_DOMAIN = 'example.com';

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

// ------------------------------------------------------------ neutralise

const ABSOLUTE_URL = /^https?:\/\//i;
const FILE_PATH = /^\/api\/[^/]+\/files\/([^/]+)(\/.*)?$/;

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

function createNeutraliser() {
  const siteNo = counter();
  const pageNo = counter();
  const refNo = counter();

  const siteDomain = (site) => `site-${siteNo(site || 'unknown')}.${PLACEHOLDER_DOMAIN}`;
  const siteName = (site) => `Example Site ${siteNo(site || 'unknown')}`;
  const pageUrl = (url, site) => `https://${siteDomain(site ?? hostOf(url))}/page-${pageNo(url)}`;
  const pageTitle = (url) => `Example page ${pageNo(url)}`;
  const iconUrl = (site) => `https://${siteDomain(site)}/favicon.ico`;
  const refId = (uuid) => `00000000-0000-4000-a000-${String(refNo(uuid)).padStart(12, '0')}`;

  // An icon URL names its site either in a query parameter (favicon services)
  // or, once neutralised, in its own host.
  const iconSite = (url) => faviconTarget(url) || hostOf(url);

  function citation(c) {
    // Keyed by the URL's host first, so a citation and its sources (which
    // repeat the same URL) always land on the same placeholder site.
    const site = hostOf(c.url)
      || String(c.metadata?.site_domain ?? '').replace(/^www\./, '').toLowerCase();
    const out = { ...c };

    if (typeof c.uuid === 'string') out.uuid = refId(c.uuid);
    if (typeof c.url === 'string') out.url = pageUrl(c.url, site);
    if (typeof c.title === 'string') out.title = pageTitle(c.url ?? c.title);

    if (c.metadata && typeof c.metadata === 'object') {
      out.metadata = { ...c.metadata };
      if ('site_domain' in c.metadata) out.metadata.site_domain = siteDomain(site);
      if ('site_name' in c.metadata) out.metadata.site_name = siteName(site);
      if ('favicon_url' in c.metadata) out.metadata.favicon_url = iconUrl(site);
    }

    if (Array.isArray(c.sources)) {
      out.sources = c.sources.map((s) => {
        const sourceSite = hostOf(s.url) || site;
        const src = { ...s };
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
      return value;
    }
    if (Array.isArray(value)) {
      if (key === 'citations') {
        return value.map((c) => (c && typeof c === 'object' ? citation(c) : c));
      }
      return value.map((v) => walk(v, key, fileUuid));
    }
    if (value && typeof value === 'object') {
      const scope = typeof value.file_uuid === 'string' ? value.file_uuid : fileUuid;
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k, scope)]));
    }
    return value;
  }

  return walk;
}

export function neutralise(conversation) {
  return createNeutraliser()(conversation);
}

// ------------------------------------------------------------ full scrub

const scrubBlock = (b) => {
  const out = { ...b };
  if (typeof out.text === 'string') out.text = filler(out.text);
  if (typeof out.thinking === 'string') out.thinking = filler(out.thinking);
  if (typeof out.message === 'string') out.message = filler(out.message);
  if (Array.isArray(out.summaries)) out.summaries = out.summaries.map((s) => ({ ...s, summary: filler(s.summary) }));
  if (out.input) out.input = { redacted: true };
  if (out.display_content) out.display_content = { type: 'text', text: 'redacted' };
  if (out.content) out.content = Array.isArray(out.content) ? [{ type: 'redacted' }] : 'redacted';
  if (out.structured_content) delete out.structured_content;
  if (out.id) out.id = idFor(out.id);
  if (out.tool_use_id) out.tool_use_id = idFor(out.tool_use_id);
  return out;
};

export const scrubConversation = (c, name) => neutralise({
  ...c,
  uuid: idFor(c.uuid),
  name,
  summary: '',
  current_leaf_message_uuid: c.current_leaf_message_uuid ? idFor(c.current_leaf_message_uuid) : null,
  chat_messages: (c.chat_messages || []).map((m) => ({
    ...m,
    uuid: idFor(m.uuid),
    parent_message_uuid: m.parent_message_uuid ? idFor(m.parent_message_uuid) : m.parent_message_uuid,
    text: filler(m.text),
    content: (m.content || []).map(scrubBlock),
    files: (m.files || []).map((f, i) => ({
      ...f,
      uuid: idFor(f.uuid),
      file_uuid: idFor(f.file_uuid),
      file_name: `attachment-${i + 1}${(f.file_name || '').replace(/^.*(\.[^.]+)$/, '$1')}`,
    })),
  })),
});
