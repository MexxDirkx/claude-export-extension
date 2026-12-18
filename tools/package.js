// Builds the archive to upload to the Chrome Web Store (or to hand to someone
// who wants to load the extension without cloning the repo).
//
//   node tools/package.js [output-dir]      # default: out/
//
// Only what the browser needs goes in: the manifest, the icons, src/ and the
// licence. Tests, tools, fixtures and docs stay out. The archive is written
// with the extension's own ZIP writer, so there is nothing to install.

import { readFileSync, writeFileSync, readdirSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createZip } from '../src/core/zip.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = resolve(process.argv[2] ?? join(root, 'out'));

const INCLUDE = ['manifest.json', 'LICENSE', 'icons', 'src'];

function walk(relative) {
  const absolute = join(root, relative);
  if (statSync(absolute).isFile()) return [relative];
  return readdirSync(absolute).sort().flatMap((name) => walk(`${relative}/${name}`));
}

const names = INCLUDE.flatMap(walk);
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));

// Everything the manifest points at has to be inside the archive.
const referenced = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
  ...(manifest.content_scripts ?? []).flatMap((script) => script.js ?? []),
].filter(Boolean);
const missing = referenced.filter((name) => !names.includes(name));
if (missing.length) {
  console.error(`manifest.json refers to files that are not packaged: ${missing.join(', ')}`);
  process.exit(1);
}

const bytes = await createZip(names.map((name) => ({ name, data: new Uint8Array(readFileSync(join(root, name))) })));

mkdirSync(outDir, { recursive: true });
const file = join(outDir, `claude-conversation-exporter-${manifest.version}.zip`);
writeFileSync(file, bytes);

console.log(`${file}  (${names.length} files, ${(bytes.length / 1024).toFixed(1)} KB)`);
for (const name of names) console.log(`  ${name}`);
