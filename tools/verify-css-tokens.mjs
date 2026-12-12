#!/usr/bin/env node
// verify-css-tokens.mjs — static guard for the --oria-* design token registry.
//
// Scans every .css/.tsx/.ts file under src/ for `var(--oria-…)` references and
// fails (exit 1) when a referenced token has no definition anywhere in the scan
// set. Definitions are `--oria-name:` declarations (CSS rules or TS style keys).
// Run: node tools/verify-css-tokens.mjs
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIR = path.join(ROOT, 'src');
const EXTENSIONS = new Set(['.css', '.tsx', '.ts']);

const DEFINITION_RE = /(?:^|[\s{'";])(--oria-[a-zA-Z0-9-]+)['"]?\s*:/gm;
const REFERENCE_RE = /var\(\s*(--oria-[a-zA-Z0-9-]+)/g;

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (EXTENSIONS.has(path.extname(entry.name))) yield full;
  }
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

/** Returns [{ name, locations: ['src/…:line', …] }] for referenced-but-undefined tokens. */
export function findUndefinedTokens() {
  const defined = new Set();
  const references = new Map();
  for (const file of walk(SCAN_DIR)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(DEFINITION_RE)) defined.add(match[1]);
    for (const match of text.matchAll(REFERENCE_RE)) {
      const rel = path.relative(ROOT, file);
      const locations = references.get(match[1]) ?? [];
      locations.push(`${rel}:${lineAt(text, match.index)}`);
      references.set(match[1], locations);
    }
  }
  return [...references.entries()]
    .filter(([name]) => !defined.has(name))
    .map(([name, locations]) => ({ name, locations }));
}

function main() {
  const missing = findUndefinedTokens();
  if (missing.length > 0) {
    console.error(`verify-css-tokens: ${missing.length} undefined --oria-* token(s):`);
    for (const { name, locations } of missing) {
      const shown = locations.slice(0, 5).join(', ');
      const more = locations.length > 5 ? ` (+${locations.length - 5} more)` : '';
      console.error(`  ${name} referenced at ${shown}${more}`);
    }
    process.exitCode = 1;
  } else {
    console.log('verify-css-tokens: OK — every var(--oria-*) reference has a definition.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
