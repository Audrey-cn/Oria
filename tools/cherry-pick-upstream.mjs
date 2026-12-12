#!/usr/bin/env node
/** Preview and import upstream commits without modifying the pinned runtime boundary. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as hygiene from './verify-brand-hygiene.mjs';

const MODULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CONFIG = JSON.parse(fs.readFileSync(path.join(MODULE_ROOT, 'config/cherry-pick.pathmap.json'), 'utf8'));
export const BRAND_MANIFEST = JSON.parse(fs.readFileSync(path.join(MODULE_ROOT, 'config/brand.manifest.json'), 'utf8'));
const FIXED_PROTECTED = ['runtime/oria-engine/', 'tools/import-oria-core-runtime.mjs', 'tools/verify-oria-core-source.mjs'];

function splitPatchPath(value, diffPrefix = true) {
  if (typeof value !== 'string' || !value || /[\0\r\n]/u.test(value)) throw new Error('Expected a safe relative patch path');
  let normalized = value.replaceAll('\\', '/');
  const prefix = diffPrefix && /^[ab]\//u.test(normalized) ? normalized.slice(0, 2) : '';
  if (prefix) normalized = normalized.slice(2);
  if (normalized.startsWith('/') || /^[A-Za-z]:/u.test(normalized)) throw new Error(`Absolute patch path rejected: ${value}`);
  const parts = normalized.split('/').filter((part) => part && part !== '.');
  if (!parts.length || parts.some((part) => part === '..' || part.toLowerCase() === '.git')) throw new Error(`Unsafe patch path rejected: ${value}`);
  return { prefix, name: parts.join('/') };
}

function boundaryMatch(name, root) {
  const clean = root.replace(/\/$/u, '');
  return name === clean || name.startsWith(`${clean}/`);
}

export function isProtectedRuntimePath(filePath, config = DEFAULT_CONFIG) {
  const { name } = splitPatchPath(filePath);
  return [...FIXED_PROTECTED, ...(config.protectedRuntimePaths ?? [])].some((entry) => boundaryMatch(name, splitPatchPath(entry).name));
}

/** Pure path remapping: normalized slashes, diff prefixes, longest directory boundary. */
export function remapPatchPath(filePath, config = DEFAULT_CONFIG) {
  const { prefix, name } = splitPatchPath(filePath);
  if (isProtectedRuntimePath(name, config)) return prefix + name;
  const mappings = (config.pathMappings ?? []).map((entry) => ({ from: splitPatchPath(entry.from).name, to: splitPatchPath(entry.to).name }));
  const match = mappings.filter((entry) => boundaryMatch(name, entry.from)).sort((a, b) => b.from.length - a.from.length)[0];
  if (!match) return prefix + name;
  const destination = match.to + name.slice(match.from.length);
  // A custom mapping must not route ordinary source into the pinned boundary.
  if (isProtectedRuntimePath(destination, config)) return prefix + name;
  return prefix + splitPatchPath(destination).name;
}

/** Pure visible-text scan. lineOffset is zero based; returned lines/columns are one based. */
export function scanTextForBrandLeaks(text, options = {}) {
  const { filePath = 'README.md', lineOffset = 0 } = options;
  if (isProtectedRuntimePath(filePath, options.config ?? DEFAULT_CONFIG)) return [];
  return hygiene.scanUserFacingBrandLeaks(String(text), filePath, { lineOffset });
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

function lineForOffset(starts, offset) {
  let lo = 0;
  let hi = starts.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid;
  }
  return lo + 1;
}

/**
 * Pure conservative scrub, restricted to scanner-approved visible leaks.
 * Optional addedLines (Set<number>) further limits replacement to changed hunk lines.
 */
export function scrubBrandText(text, options = {}) {
  const { filePath = 'README.md', scope = 'user-facing', config = DEFAULT_CONFIG, addedLines } = options;
  if (isProtectedRuntimePath(filePath, config)) return text;
  const original = String(text);
  const starts = lineStarts(original);
  const leakOffsets = new Set(scanTextForBrandLeaks(original, { filePath, config }).map((leak) => (starts[leak.line - 1] ?? -1) + leak.column - 1));
  // Source ranges preserve imports, keys, identifiers, code fences and provider IDs.
  const ranges = typeof hygiene.getUserFacingTextRanges === 'function'
    ? hygiene.getUserFacingTextRanges(original, filePath)
    : [{ start: 0, end: original.length }];
  const edits = [];
  for (const rule of config.brandReplacements ?? []) {
    const actualScope = /\.(?:md|mdx|rst|txt)$/iu.test(filePath) ? 'docs' : scope;
    if (rule.scope !== 'all' && rule.scope !== actualScope) continue;
    const expression = new RegExp(rule.pattern, (rule.flags ?? '').replaceAll('y', '').replaceAll('g', '') + 'g');
    for (const match of original.matchAll(expression)) {
      const start = match.index;
      const end = start + match[0].length;
      if (!match[0] || !leakOffsets.has(start) || !ranges.some((range) => start >= range.start && end <= range.end)) continue;
      if (addedLines && (!addedLines.has(lineForOffset(starts, start)) || !addedLines.has(lineForOffset(starts, end - 1)))) continue;
      // Never rename a technical token even if a permissive scanner flags it.
      if (/[\w/@-]/u.test(original[start - 1] ?? '') || /[\w/@-]/u.test(original[end] ?? '')) continue;
      if (edits.some((edit) => start < edit.end && end > edit.start)) continue;
      const replacement = config === DEFAULT_CONFIG
        ? ({ Oria: BRAND_MANIFEST.brandName, 'Oria Core': BRAND_MANIFEST.engineDisplayName?.en }[rule.replacement] ?? rule.replacement)
        : rule.replacement;
      edits.push({ start, end, replacement: match[0].replace(new RegExp(rule.pattern, (rule.flags ?? '').replaceAll('y', '')), replacement) });
    }
  }
  let result = original;
  for (const edit of edits.sort((a, b) => b.start - a.start)) result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  return result;
}

function markdown(value) { return String(value ?? '').replaceAll('`', "'").replace(/[\r\n]/gu, ' '); }

/** Report data: {mode,revision,commits,files,protectedTouches,remaps,leaks,stat,error,conflicts}. */
export function buildCherryPickReport(data = {}) {
  const files = data.files ?? data.touchedFiles ?? [];
  const protectedTouches = data.protectedTouches ?? [];
  const leaks = data.leaks ?? [];
  return [
    '# Upstream cherry-pick report', '',
    `Mode: ${markdown(data.mode ?? 'preview')}. Revision: \`${markdown(data.revision)}\`.`,
    `Status: ${data.error ? 'needs review' : 'completed'}. Commits: ${(data.commits ?? []).map(markdown).join(', ') || 'none'}.`,
    ...(data.error ? ['', `Failure: ${markdown(data.error)}`] : []),
    '', `Touched files (${files.length}):`, ...files.map((file) => `- \`${markdown(file)}\``),
    '', `Protected runtime touches (${protectedTouches.length}; never remapped or scrubbed):`, ...protectedTouches.map((file) => `- \`${markdown(file)}\``),
    '', 'Path remaps:', ...(data.remaps ?? []).map((entry) => `- \`${markdown(entry.from)}\` → \`${markdown(entry.to)}\``),
    '', `Added-line brand leaks (${leaks.length}):`, ...leaks.map((leak) => `- \`${markdown(leak.file)}:${leak.line}:${leak.column}\` — ${markdown(leak.term)}: ${markdown(leak.excerpt)}`),
    ...(data.conflicts?.length ? ['', 'Conflicts retained for review:', ...data.conflicts.map((file) => `- \`${markdown(file)}\``)] : []),
    ...(data.stat ? ['', 'Diff stat:', '```text', String(data.stat).replaceAll('```', "'''").trimEnd(), '```'] : []),
    '', 'Recommended next commands:', '- `git status --short`', '- `git diff HEAD --stat`', '- `git diff HEAD`',
    ...(data.conflicts?.length ? ['- Resolve conflicts, then `git add -- <resolved-paths>` and inspect `git status` before continuing.'] : []),
    '- `node tools/verify-brand-hygiene.mjs --report`',
    '- Run the affected module tests before committing.', '',
  ].join('\n');
}

function git(root, args, options = {}) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.allowFailure) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.stdout).trim()}`);
  return result;
}

function resolveCommits(root, revision) {
  if (!revision || revision.startsWith('-') || /[\s\0]/u.test(revision) || revision.includes(':/')) throw new Error('Unsafe or missing revision; use a commit SHA or revision range');
  if (revision.includes('..')) {
    const endpoints = revision.split(/\.{2,3}/u);
    if (endpoints.length !== 2 || endpoints.some((part) => !part || part.startsWith('-'))) throw new Error('A revision range needs two safe endpoints');
    for (const endpoint of endpoints) git(root, ['rev-parse', '--verify', '--end-of-options', `${endpoint}^{commit}`]);
    const commits = git(root, ['rev-list', '--reverse', '--topo-order', revision, '--']).stdout.trim().split('\n').filter(Boolean);
    if (!commits.length) throw new Error('Revision range contains no commits');
    return commits;
  }
  return [git(root, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]).stdout.trim()];
}

function assertSafeFilesystemPath(root, relative) {
  const name = splitPatchPath(relative, false).name;
  const absolute = path.resolve(root, name);
  if (!absolute.startsWith(`${root}${path.sep}`)) throw new Error(`Path escapes repository: ${relative}`);
  let cursor = root;
  for (const part of name.split('/')) {
    cursor = path.join(cursor, part);
    try { if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error(`Symlink path rejected: ${relative}`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return absolute;
}

function incomingFiles(root, commits) {
  return [...new Set(commits.flatMap((commit) => git(root, ['diff-tree', '--root', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', commit, '--']).stdout.split('\0').filter(Boolean)))];
}

function provenLocalRenames(root, commits) {
  const renames = new Map();
  if (!commits.length) return renames;
  const base = git(root, ['merge-base', 'HEAD', commits[0]], { allowFailure: true });
  if (base.status !== 0) return renames;
  // Only Git's own merge-base rename relationship authorizes an existing target.
  // cherry-pick then performs its regular three-way merge, preserving local edits.
  const entries = git(root, ['diff', '--name-status', '-z', '--no-ext-diff', '--no-textconv', '--find-renames', base.stdout.trim(), 'HEAD', '--']).stdout.split('\0');
  for (let index = 0; index < entries.length && entries[index];) {
    const status = entries[index++];
    const from = entries[index++];
    if (/^[RC]/u.test(status)) {
      const to = entries[index++];
      if (status.startsWith('R')) renames.set(from, to);
    }
  }
  return renames;
}

function preflight(root, files, commits, config) {
  const destinations = new Map();
  const remaps = [];
  const localRenames = provenLocalRenames(root, commits);
  for (const file of files) {
    assertSafeFilesystemPath(root, file);
    const to = remapPatchPath(`b/${file}`, config).slice(2);
    const destination = assertSafeFilesystemPath(root, to);
    const folded = to.toLocaleLowerCase('en-US');
    if (destinations.has(folded) && destinations.get(folded) !== file) throw new Error(`Path mapping collision at ${to}`);
    destinations.set(folded, file);
    if (file !== to) {
      if (fs.existsSync(destination) && (localRenames.get(file) !== to || fs.existsSync(assertSafeFilesystemPath(root, file)))) {
        throw new Error(`Path mapping collision: ${to} exists without a proven Git rename from ${file}; refusing to overwrite unrelated contents`);
      }
      remaps.push({ from: file, to });
    }
    // A commit may introduce symlink ancestors even when the checkout has none.
    const ancestors = file.split('/').map((_, index, parts) => parts.slice(0, index + 1).join('/'));
    for (const commit of commits) {
      const entries = git(root, ['ls-tree', '-z', commit, '--', ...ancestors]).stdout.split('\0');
      if (entries.some((entry) => entry.startsWith('120000 '))) throw new Error(`Incoming symlink rejected: ${file}`);
    }
  }
  return remaps;
}

function addedLineNumbers(diff) {
  const lines = new Set();
  let current = 0;
  let hunk = false;
  for (const line of diff.split('\n')) {
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
    if (match) { current = Number(match[1]); hunk = true; continue; }
    if (!hunk || line.startsWith('\\')) continue;
    if (line.startsWith('+')) { lines.add(current); current += 1; }
    else if (!line.startsWith('-')) current += 1;
  }
  return lines;
}

function inspectChanges(root, config, scrub = false) {
  const files = git(root, ['diff', 'HEAD', '--name-only', '--no-renames', '-z', '--']).stdout.split('\0').filter(Boolean);
  const leaks = [];
  for (const file of files) {
    const absolute = assertSafeFilesystemPath(root, file);
    if (isProtectedRuntimePath(file, config) || !fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) continue;
    const bytes = fs.readFileSync(absolute);
    if (bytes.includes(0)) continue;
    const addedLines = addedLineNumbers(git(root, ['diff', 'HEAD', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=0', '--', file]).stdout);
    let text = bytes.toString('utf8');
    if (scrub) {
      const next = scrubBrandText(text, { filePath: file, config, addedLines });
      if (next !== text) { fs.writeFileSync(absolute, next); git(root, ['add', '--', file]); text = next; }
    }
    leaks.push(...scanTextForBrandLeaks(text, { filePath: file, config }).filter((leak) => addedLines.has(leak.line)));
  }
  return { files, leaks };
}

function resolveUnchangedMappedDeletions(root, commit, remaps) {
  const deleted = new Set(git(root, ['diff-tree', '--root', '--no-commit-id', '--name-only', '--diff-filter=D', '--no-renames', '-r', '-z', commit, '--']).stdout.split('\0').filter(Boolean));
  const conflicts = git(root, ['diff', '--name-only', '--diff-filter=U', '-z', '--']).stdout.split('\0').filter(Boolean);
  let resolved = 0;
  for (const file of conflicts) {
    if (!remaps.some((entry) => entry.to === file && deleted.has(entry.from))) continue;
    const absolute = assertSafeFilesystemPath(root, file);
    const stages = git(root, ['ls-files', '--unmerged', '-z', '--', file]).stdout.split('\0').filter(Boolean).map((entry) => /^(\d+) ([0-9a-f]+) ([123])\t/u.exec(entry));
    const base = stages.find((entry) => entry?.[3] === '1');
    const local = stages.find((entry) => entry?.[3] === '2');
    // A rename/delete is safe only when the local blob and mode are unchanged
    // from the merge base, and the worktree still has exactly that same blob.
    if (stages.length !== 2 || !base || !local || base[1] !== local[1] || base[2] !== local[2] || !fs.existsSync(absolute)) continue;
    if (git(root, ['hash-object', '--', file]).stdout.trim() !== local[2]) continue;
    git(root, ['rm', '--', file]);
    resolved += 1;
  }
  return resolved > 0 && !git(root, ['diff', '--name-only', '--diff-filter=U', '-z', '--']).stdout;
}

function writeReport(root, reportPath, report, changedFiles) {
  const absolute = path.resolve(root, reportPath);
  if (!/\.md$/iu.test(absolute)) throw new Error('Report output must use a .md extension');
  const relative = path.relative(root, absolute).replaceAll(path.sep, '/');
  if (!relative.startsWith('../') && !path.isAbsolute(relative)) {
    assertSafeFilesystemPath(root, relative);
    if (isProtectedRuntimePath(relative) || changedFiles.includes(relative)) throw new Error('Report cannot overwrite a protected or changed source path');
    if (git(root, ['ls-files', '--error-unmatch', '--', relative], { allowFailure: true }).status === 0) throw new Error('Report cannot overwrite a tracked path');
  }
  // Validate every existing parent, including explicit absolute output outside the repo.
  let cursor = path.parse(absolute).root;
  for (const part of absolute.slice(cursor.length).split(path.sep)) {
    cursor = path.join(cursor, part);
    try { if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error('Report output cannot traverse symlinks'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, report, { flag: 'wx' });
}

const HELP = `Usage: node tools/cherry-pick-upstream.mjs --commit <sha|range> [--dry-run | --apply] [--scrub] [--report <new-file.md>]

Default mode previews git show/diff stats without index or tree changes.
--apply    Require a clean checkout; cherry-pick --no-commit, then safely remap paths.
--scrub    With --apply only, scrub visible branding on added changed hunk lines.
--report   Write a new Markdown report; existing files are never overwritten.
Conflicts and applied changes remain in the checkout for explicit review.
`;

export function main(argv = process.argv.slice(2), options = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { process.stdout.write(HELP); return 0; }
  const settings = { dryRun: false, apply: false, scrub: false };
  let root = options.rootDir ?? process.cwd();
  const data = { mode: 'preview', commits: [], files: [], protectedTouches: [], remaps: [], leaks: [] };
  let code = 0;
  try {
    for (let i = 0; i < argv.length; i += 1) {
      const flag = argv[i];
      if (flag === '--commit' || flag === '--report') {
        const value = argv[++i];
        if (!value || value.startsWith('-')) throw new Error(`${flag} requires a value`);
        const key = flag === '--commit' ? 'revision' : 'report';
        if (settings[key]) throw new Error(`Repeated option: ${flag}`);
        settings[key] = value;
      } else if (flag === '--dry-run') settings.dryRun = true;
      else if (flag === '--apply') settings.apply = true;
      else if (flag === '--scrub') settings.scrub = true;
      else throw new Error(`Unknown option: ${flag}`);
    }
    if (settings.dryRun && settings.apply) throw new Error('--dry-run and --apply are mutually exclusive');
    if (settings.scrub && !settings.apply) throw new Error('--scrub requires --apply');
    if (!settings.revision) throw new Error('--commit <sha|range> is required');
    root = git(root, ['rev-parse', '--show-toplevel']).stdout.trim();
    data.mode = settings.apply ? (settings.scrub ? 'apply and scrub' : 'apply') : 'dry-run';
    data.revision = settings.revision;
    data.commits = resolveCommits(root, settings.revision);
    data.files = incomingFiles(root, data.commits);
    data.protectedTouches = data.files.filter((file) => isProtectedRuntimePath(file));
    data.stat = data.commits.map((commit) => git(root, ['show', '--format=short', '--stat', '--oneline', commit, '--']).stdout).join('\n');
    if (settings.apply) {
      if (git(root, ['status', '--porcelain=v1', '--untracked-files=all']).stdout) throw new Error('Apply requires a clean working tree and index, including untracked files');
      data.remaps = preflight(root, data.files, data.commits, DEFAULT_CONFIG);
      for (const commit of data.commits) {
        const cherry = git(root, ['cherry-pick', '--no-commit', commit], { allowFailure: true });
        if (cherry.status !== 0) {
          if (resolveUnchangedMappedDeletions(root, commit, data.remaps)) {
            // --quit only clears the completed conflict operation's metadata;
            // it preserves the staged no-commit result and never changes HEAD.
            git(root, ['cherry-pick', '--quit']);
            continue;
          }
          data.conflicts = git(root, ['diff', '--name-only', '--diff-filter=U', '-z', '--']).stdout.split('\0').filter(Boolean);
          Object.assign(data, inspectChanges(root, DEFAULT_CONFIG, false));
          data.stat = git(root, ['diff', 'HEAD', '--stat', '--']).stdout;
          throw new Error(`Cherry-pick stopped; changes and conflicts retained. ${(cherry.stderr || cherry.stdout).trim()}`);
        }
      }
      // Validate the full move plan again before the first mutation.
      preflight(root, data.remaps.map((entry) => entry.from).filter((file) => fs.existsSync(assertSafeFilesystemPath(root, file))), [], DEFAULT_CONFIG);
      for (const { from, to } of data.remaps) {
        if (!fs.existsSync(assertSafeFilesystemPath(root, from))) continue;
        fs.mkdirSync(path.dirname(assertSafeFilesystemPath(root, to)), { recursive: true });
        git(root, ['mv', '--', from, to]);
      }
      Object.assign(data, inspectChanges(root, DEFAULT_CONFIG, settings.scrub));
      data.stat = git(root, ['diff', 'HEAD', '--stat', '--']).stdout;
    } else {
      data.remaps = data.files.map((from) => ({ from, to: remapPatchPath(`b/${from}`).slice(2) })).filter((entry) => entry.from !== entry.to);
      // Dry-run leak locations come from only added lines in each incoming commit.
      for (const commit of data.commits) {
        const commitFiles = incomingFiles(root, [commit]);
        for (const file of commitFiles) {
          if (isProtectedRuntimePath(file)) continue;
          const shown = git(root, ['show', `${commit}:${file}`], { allowFailure: true });
          if (shown.status !== 0 || shown.stdout.includes('\0')) continue;
          const diff = git(root, ['show', '--format=', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=0', commit, '--', file]).stdout;
          const addedLines = addedLineNumbers(diff);
          data.leaks.push(...scanTextForBrandLeaks(shown.stdout, { filePath: file }).filter((leak) => addedLines.has(leak.line)));
        }
      }
    }
  } catch (error) { data.error = error.message; code = 1; }
  const report = buildCherryPickReport(data);
  process.stdout.write(report);
  if (settings.report) {
    try { writeReport(root, settings.report, report, data.files); }
    catch (error) { process.stderr.write(`Report failed: ${error.message}\n`); code = 1; }
  }
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
