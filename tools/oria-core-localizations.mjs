import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import { isOriaCoreGeneratedPath } from './oria-core-generated-paths.mjs';

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const GIT_OBJECT_ID_PATTERN = /^[a-f0-9]{40}$/;
const RUNTIME_TREE_V2_DOMAIN = Buffer.from('NEW_CC_HERMES_RUNTIME_TREE_V2', 'ascii');
const REGULAR_FILE_ENTRY_KIND = Buffer.from([0x01]);

function unsigned32BitBuffer(value, field) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`${field} exceeds the unsigned 32-bit encoding limit`);
  }
  const buffer = Buffer.allocUnsafe(4);
  buffer.writeUInt32BE(value);
  return buffer;
}

function unsigned64BitBuffer(value) {
  const buffer = Buffer.allocUnsafe(8);
  buffer.writeBigUInt64BE(value);
  return buffer;
}

function record(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be an object`);
  }
  return value;
}

function exactKeys(value, keys, field) {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!expected.has(key)) throw new Error(`${field}.${key} is not allowed`);
  }
  for (const key of keys) {
    if (!(key in value)) throw new Error(`${field}.${key} is required`);
  }
}

function string(value, field) {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  return value;
}

function sha256(value, field) {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new Error(`${field} must be a lowercase SHA-256 digest`);
  }
  return value;
}

function relativePath(value, field, { allowGenerated = false } = {}) {
  const candidate = string(value, field);
  const segments = candidate.split('/');
  if (
    !candidate ||
    candidate.includes('\\') ||
    path.posix.isAbsolute(candidate) ||
    path.posix.normalize(candidate) !== candidate ||
    segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`${field} must be a normalized relative POSIX path`);
  }
  if (!allowGenerated && isOriaCoreGeneratedPath(candidate)) {
    throw new Error(`${field} must not reference a generated Oria Core path`);
  }
  return candidate;
}

function reasonId(value, reasons, field) {
  const id = string(value, field);
  if (!Object.hasOwn(reasons, id) || !reasons[id].trim()) {
    throw new Error(`${field} references unknown or empty reason ID ${id}`);
  }
  return id;
}

function parseModified(value, index, reasons) {
  const field = `modified[${index}]`;
  const item = record(value, field);
  exactKeys(item, ['path', 'upstreamSha256', 'currentSha256', 'reason'], field);
  return {
    path: relativePath(item.path, `${field}.path`),
    upstreamSha256: sha256(item.upstreamSha256, `${field}.upstreamSha256`),
    currentSha256: sha256(item.currentSha256, `${field}.currentSha256`),
    reason: reasonId(item.reason, reasons, `${field}.reason`),
  };
}

function parseAdded(value, index, reasons) {
  const field = `added[${index}]`;
  const item = record(value, field);
  exactKeys(item, ['path', 'currentSha256', 'executable', 'reason'], field);
  if (typeof item.executable !== 'boolean') {
    throw new Error(`${field}.executable must be a boolean`);
  }
  return {
    path: relativePath(item.path, `${field}.path`),
    currentSha256: sha256(item.currentSha256, `${field}.currentSha256`),
    executable: item.executable,
    reason: reasonId(item.reason, reasons, `${field}.reason`),
  };
}

function parseDeleted(value, index, reasons) {
  const field = `deleted[${index}]`;
  const item = record(value, field);
  exactKeys(item, ['path', 'upstreamSha256', 'reason'], field);
  return {
    path: relativePath(item.path, `${field}.path`),
    upstreamSha256: sha256(item.upstreamSha256, `${field}.upstreamSha256`),
    reason: reasonId(item.reason, reasons, `${field}.reason`),
  };
}

function array(value, field) {
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  return value;
}

export function parseOriaCoreLocalizations(value) {
  const root = record(value, '$');
  exactKeys(root, ['schemaVersion', 'baseCommit', 'reasons', 'modified', 'added', 'deleted'], '$');
  if (root.schemaVersion !== 2) throw new Error('schemaVersion must equal 2');
  if (typeof root.baseCommit !== 'string' || !GIT_OBJECT_ID_PATTERN.test(root.baseCommit)) {
    throw new Error('baseCommit must be a 40-character lowercase Git object ID');
  }

  const rawReasons = record(root.reasons, 'reasons');
  const reasons = {};
  for (const [id, explanation] of Object.entries(rawReasons)) {
    if (!id.trim() || typeof explanation !== 'string' || !explanation.trim()) {
      throw new Error(`reasons.${id || '<empty>'} must be a non-empty explanation`);
    }
    reasons[id] = explanation;
  }

  const modified = array(root.modified, 'modified').map((item, index) =>
    parseModified(item, index, reasons)
  );
  const added = array(root.added, 'added').map((item, index) => parseAdded(item, index, reasons));
  const deleted = array(root.deleted, 'deleted').map((item, index) =>
    parseDeleted(item, index, reasons)
  );

  const seen = new Set();
  for (const item of [...modified, ...added, ...deleted]) {
    if (seen.has(item.path)) throw new Error(`duplicate localization path: ${item.path}`);
    seen.add(item.path);
  }

  return {
    schemaVersion: 2,
    baseCommit: root.baseCommit,
    reasons,
    modified,
    added,
    deleted,
  };
}

async function listAuditedFiles(root, current = root) {
  const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolutePath = path.join(current, entry.name);
    const relative = path.relative(root, absolutePath).split(path.sep).join('/');
    if (isOriaCoreGeneratedPath(relative)) continue;
    if (entry.isDirectory()) files.push(...(await listAuditedFiles(root, absolutePath)));
    else files.push(relative);
  }
  return files.sort();
}

export async function inspectOriaCoreRegularFile(root, relative) {
  const absolutePath = path.join(root, relative);
  const stat = await lstat(absolutePath);
  if (stat.isSymbolicLink()) {
    throw new Error(`${relative}: symbolic links are unsupported in audited Oria Core source`);
  }
  if (!stat.isFile()) {
    throw new Error(`${relative}: audited Oria Core entries must be regular files`);
  }
  const content = await readFile(absolutePath);
  return {
    content,
    sha256: createHash('sha256').update(content).digest('hex'),
    executable: Boolean(stat.mode & 0o111),
  };
}

export async function computeRuntimeTreeDigest(root, paths, options = {}) {
  const digest = createHash('sha256');
  const seen = new Set();
  const entries = [];
  for (const candidate of paths) {
    const relative = relativePath(candidate, 'runtime tree path');
    if (seen.has(relative)) throw new Error(`duplicate runtime tree path: ${relative}`);
    seen.add(relative);
    const pathBytes = Buffer.from(relative, 'utf8');
    entries.push({ relative, pathBytes });
  }
  entries.sort((left, right) => Buffer.compare(left.pathBytes, right.pathBytes));

  digest.update(RUNTIME_TREE_V2_DOMAIN);
  digest.update(Buffer.from([0x00]));
  for (const entry of entries) {
    const file = await inspectOriaCoreRegularFile(root, entry.relative);
    const executable = options.resolveExecutable
      ? options.resolveExecutable(entry.relative, file)
      : file.executable;
    digest.update(unsigned32BitBuffer(entry.pathBytes.byteLength, `${entry.relative} path length`));
    digest.update(entry.pathBytes);
    digest.update(REGULAR_FILE_ENTRY_KIND);
    digest.update(Buffer.from([executable ? 0x01 : 0x00]));
    digest.update(unsigned64BitBuffer(BigInt(file.content.byteLength)));
    digest.update(file.content);
  }
  return digest.digest('hex');
}

function parseUpstreamRecords(upstream) {
  const root = record(upstream, 'upstream');
  if (typeof root.baseCommit !== 'string' || !GIT_OBJECT_ID_PATTERN.test(root.baseCommit)) {
    throw new Error('upstream.baseCommit must be a 40-character lowercase Git object ID');
  }
  const records = new Map();
  for (const [index, rawRecord] of array(root.files, 'upstream.files').entries()) {
    const item = record(rawRecord, `upstream.files[${index}]`);
    const itemPath = relativePath(item.path, `upstream.files[${index}].path`, {
      allowGenerated: true,
    });
    if (isOriaCoreGeneratedPath(itemPath)) continue;
    if (records.has(itemPath)) throw new Error(`duplicate upstream path: ${itemPath}`);
    if (typeof item.executable !== 'boolean') {
      throw new Error(`upstream.files[${index}].executable must be a boolean`);
    }
    records.set(itemPath, {
      path: itemPath,
      sha256: sha256(item.sha256, `upstream.files[${index}].sha256`),
      executable: item.executable,
    });
  }
  return { baseCommit: root.baseCommit, records };
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label} mismatch: expected ${expected}, received ${actual}`);
  }
}

export async function verifyLocalizedOriaCoreTree({
  sourceRoot,
  upstream,
  localizations,
  modeAuthoritative = true,
}) {
  const parsed = parseOriaCoreLocalizations(localizations);
  const parsedUpstream = parseUpstreamRecords(upstream);
  assertEqual(parsed.baseCommit, parsedUpstream.baseCommit, 'localization base commit');

  const modified = new Map(parsed.modified.map((item) => [item.path, item]));
  const added = new Map(parsed.added.map((item) => [item.path, item]));
  const deleted = new Map(parsed.deleted.map((item) => [item.path, item]));

  for (const item of parsed.modified) {
    const source = parsedUpstream.records.get(item.path);
    if (!source)
      throw new Error(`Modified localization references unknown upstream path: ${item.path}`);
    assertEqual(item.upstreamSha256, source.sha256, `${item.path} upstream digest`);
  }
  for (const item of parsed.deleted) {
    const source = parsedUpstream.records.get(item.path);
    if (!source)
      throw new Error(`Deleted localization references unknown upstream path: ${item.path}`);
    assertEqual(item.upstreamSha256, source.sha256, `${item.path} upstream digest`);
  }
  for (const item of parsed.added) {
    if (parsedUpstream.records.has(item.path)) {
      throw new Error(`Added localization already exists upstream: ${item.path}`);
    }
  }

  const actualPaths = await listAuditedFiles(sourceRoot);
  for (const relative of actualPaths) {
    await inspectOriaCoreRegularFile(sourceRoot, relative);
  }
  const actualSet = new Set(actualPaths);
  const expectedPaths = new Set(
    [...parsedUpstream.records.keys()].filter((relative) => !deleted.has(relative))
  );
  for (const relative of added.keys()) expectedPaths.add(relative);

  for (const relative of actualPaths) {
    if (!expectedPaths.has(relative))
      throw new Error(`Unlisted file in localized Oria Core source: ${relative}`);
  }
  for (const relative of expectedPaths) {
    if (!actualSet.has(relative))
      throw new Error(`Missing localized Oria Core source file: ${relative}`);
  }

  const resolveExecutable = (relative, current) => {
    if (modeAuthoritative) return current.executable;
    if (added.has(relative)) return added.get(relative).executable;
    return parsedUpstream.records.get(relative)?.executable ?? current.executable;
  };
  for (const [relative, source] of parsedUpstream.records) {
    if (deleted.has(relative)) continue;
    const current = await inspectOriaCoreRegularFile(sourceRoot, relative);
    const localization = modified.get(relative);
    assertEqual(
      current.sha256,
      localization?.currentSha256 ?? source.sha256,
      `${relative} source digest`
    );
    assertEqual(
      resolveExecutable(relative, current),
      source.executable,
      `${relative} executable mode`
    );
  }
  for (const [relative, localization] of added) {
    const current = await inspectOriaCoreRegularFile(sourceRoot, relative);
    assertEqual(current.sha256, localization.currentSha256, `${relative} source digest`);
    assertEqual(
      resolveExecutable(relative, current),
      localization.executable,
      `${relative} executable mode`
    );
  }

  return {
    runtimeSourceSha256: await computeRuntimeTreeDigest(sourceRoot, actualPaths, {
      resolveExecutable,
    }),
    counts: {
      modified: parsed.modified.length,
      added: parsed.added.length,
      deleted: parsed.deleted.length,
    },
  };
}
