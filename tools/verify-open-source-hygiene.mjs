#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Scan tracked files and new, non-ignored files so the gate also works before staging.
const SCAN_ROOTS = ['src', 'electron', 'tools', 'tests'];
const NEUTRAL_HOME_NAMES = new Set([
  'example',
  'test',
  'user',
  'username',
  'alice',
  'bob',
  'john',
  'dev',
  'developer',
  'private-user',
  'u',
  'x',
  'xxx',
  'public',
  'default',
  'shared',
  'preview',
]);

const anthropicFixture = (suffix) => `sk-ant-${suffix}`;
const githubFixture = (suffix) => `ghp_${suffix}`;
const githubPatFixture = (suffix) => `github_pat_${suffix}`;

// Exact fake values, scoped to existing tests. New fixtures should use the inline
// // oss-hygiene: allow-fixture marker on the same line in a unit-test file.
// Neither mechanism exempts home paths or legacy references.
const SECRET_FIXTURES = new Map([
  [
    'tests/unit/redact-secrets.test.ts',
    new Set([
      anthropicFixture('api03-AbCdEf0123456789ZyXwVuTs'),
      anthropicFixture('AbCdEf0123456789ZyXwVuTs'),
      githubFixture('0123456789abcdefABCDEF0123456789xy'),
      githubPatFixture('11ABCDEFG_0123456789abcdefABCDEF0123456789abcdef'),
    ]),
  ],
  ['tests/unit/progress-popover.test.ts', new Set([githubFixture('supersecretvalue')])],
  ['tests/unit/mcp-source-parse.test.ts', new Set([githubPatFixture('secret')])],
  // Provider request authentication uses a deliberately fake API key.
  ['tests/unit/newcc-model-anthropic.test.ts', new Set([anthropicFixture('test')])],
]);

const normalizePath = (file) => file.replaceAll('\\', '/');

/** Pure scope predicate; paths are repository-relative, without traversal. */
export function shouldScanPath(file) {
  const normalized = normalizePath(file);
  return (
    !normalized.split('/').some((part) => part === '.' || part === '..') &&
    SCAN_ROOTS.some((root) => normalized.startsWith(`${root}/`))
  );
}

/** Pure text scanner. Diagnostics deliberately omit matched values and source lines. */
export function scanSource(file, source) {
  file = normalizePath(file);
  if (!shouldScanPath(file) || source.includes('\0')) return [];
  const diagnostics = [];
  const activeSource = file.startsWith('src/') || file.startsWith('electron/');
  const unitTest = /^tests\/unit\/.*\.test\.[cm]?[jt]sx?$/.test(file);

  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const add = (match, rule, message) =>
      diagnostics.push({
        file,
        line: index + 1,
        column: match.index + 1,
        rule,
        message,
      });
    // Match POSIX, Windows, file URLs, and backslashes escaped in source literals.
    // Require a non-path-segment boundary before POSIX /Users/ so REST API routes
    // like /api/users/0 or contact/users/me do not false-positive as macOS home dirs.
    const homes = /(?:(?<![\p{L}\p{N}_.-])\/Users\/|[A-Z]:[\\/]+Users[\\/]+)([\p{L}\p{N}_.@-]+)/giu;
    for (const match of line.matchAll(homes)) {
      if (!/^\.+$/.test(match[1]) && !NEUTRAL_HOME_NAMES.has(match[1].toLowerCase())) {
        add(
          match,
          'personal-home',
          'Replace the personal home path with a portable path or neutral fixture.'
        );
      }
    }

    const allowInlineFixture = unitTest && /\/\/\s*oss-hygiene: allow-fixture\b/.test(line);
    const secrets = /\b(?:sk-ant-[A-Za-z0-9_-]+|ghp_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g;
    for (const match of line.matchAll(secrets)) {
      if (!allowInlineFixture && !SECRET_FIXTURES.get(file)?.has(match[0])) {
        add(
          match,
          'secret-token',
          'Remove the secret-like token; mark intentional unit-test fixtures explicitly.'
        );
      }
    }

    if (activeSource) {
      for (const match of line.matchAll(/\bKunAgent\b|references[\\/]+Kun\b/g)) {
        add(match, 'legacy-reference', 'Retire the legacy upstream reference from active source.');
      }
    }
  }
  return diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
}

/** Pure batch scanner, sorted independently of filesystem or caller ordering. */
export function scanFiles(files) {
  return [...files]
    .sort((a, b) =>
      normalizePath(a.file) < normalizePath(b.file)
        ? -1
        : normalizePath(a.file) > normalizePath(b.file)
          ? 1
          : 0
    )
    .flatMap(({ file, source }) => scanSource(file, source));
}

export function formatDiagnostic({ file, line, column, rule, message }) {
  return `${file}:${line}:${column}: [${rule}] ${message}`;
}

/** Read only: Git supplies the owned worktree inventory; never follow symlinks. */
export function verifyRepository(root) {
  const inventory = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...SCAN_ROOTS],
    { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  const files = [];
  for (const file of [...new Set(inventory.split('\0').filter(shouldScanPath))].sort()) {
    const absolute = resolve(root, file);
    let stat;
    try {
      stat = lstatSync(absolute);
    } catch (error) {
      // A tracked file deleted in the working tree has no source left to scan.
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!stat.isFile()) continue;
    const data = readFileSync(absolute);
    if (data.includes(0)) continue;
    files.push({ file, source: data.toString('utf8') });
  }
  return { scannedFiles: files.length, diagnostics: scanFiles(files) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const { scannedFiles, diagnostics } = verifyRepository(root);
    if (diagnostics.length) {
      for (const diagnostic of diagnostics) console.error(formatDiagnostic(diagnostic));
      console.error(
        `Open-source hygiene failed: ${diagnostics.length} violation(s) in ${scannedFiles} files.`
      );
      process.exitCode = 1;
    } else {
      console.log(`Open-source hygiene passed: ${scannedFiles} files scanned.`);
    }
  } catch (error) {
    console.error(`Open-source hygiene could not scan the repository: ${error.message}`);
    process.exitCode = 1;
  }
}
