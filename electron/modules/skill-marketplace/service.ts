import { app, BrowserWindow } from 'electron';
import { createHash, randomUUID } from 'crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'path';
import { tmpdir } from 'os';
import { Buffer } from 'buffer';
import https from 'https';
import { safeExtractZip } from '../../shared/safe-zip-extract';
import { open as openZipFile, type Entry as ZipEntry } from 'yauzl';
import { clearSkillCache, SKILL_DISABLED_MARKER } from '../skill-injector';
import { scanSkillSecurity } from '../skill-security';
import { resolveNewCCOriaCoreInstance } from '../oria-engine/instance';
import { loadOriaCoreInstanceSelection } from '../oria-engine/instance-selection';
import type { OriaCoreHostEvent } from '../oria-engine/service-types';
import { windowRegistryService } from '../window-registry';
import { formatTimestamp } from '../../shared';
import type {
  InstalledSkillRecord,
  SkillInstallRequest,
  SkillInstallResult,
  SkillLocalInstallRequest,
  SkillMarketplaceDetail,
  SkillMarketplaceItem,
  SkillMarketplaceQuery,
  SkillMarketplaceSource,
  SkillSecurityReport,
} from './types';

const SKILLHUB_API_BASE = 'https://api.skillhub.cn';
const DEFAULT_PAGE_SIZE = 24;
const MAX_INSTALL_BYTES = 25 * 1024 * 1024;
const MAX_INSTALL_FILES = 1_000;
const REGISTRY_FILE = 'skill-installs.json';
const ENGINE_MIRROR_OWNER = '.oria-marketplace-mirror';
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const TRUSTED_SKILLHUB_HOST = /(^|\.)skillhub\.cn$/i;
const TRUSTED_SKILLHUB_ASSET_HOST = 'skillhub-1388575217.cos.accelerate.myqcloud.com';
const SKILLHUB_REQUEST_TIMEOUT_MS = 20_000;
const SKILLHUB_MAX_REDIRECTS = 5;

export class SkillRegistryReadError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SkillRegistryReadError';
  }
}

export interface SkillMarketplaceLifecycleHooks {
  beforeRegistryCommit?: () => void;
}

interface SkillHubListResponse {
  code: number;
  data?: {
    total?: number;
    skills?: SkillHubListSkill[];
  };
  message?: string;
}

interface SkillHubListSkill {
  category?: string;
  description?: string;
  description_zh?: string;
  downloads?: number;
  homepage?: string;
  iconUrl?: string | null;
  installs?: number;
  labels?: Record<string, string> | null;
  name?: string;
  ownerName?: string;
  score?: number;
  slug?: string;
  source?: string;
  stars?: number;
  updated_at?: number;
  version?: string;
}

interface SkillHubDetailResponse {
  latestVersion?: {
    changelog?: string;
    version?: string;
  };
  owner?: {
    displayName?: string;
    handle?: string;
  };
  securityReports?: Record<
    string,
    {
      reportUrl?: string;
      status?: string;
      statusText?: string;
    }
  >;
  skill?: {
    category?: string;
    displayName?: string;
    iconUrl?: string | null;
    labels?: Record<string, string> | null;
    slug?: string;
    source?: string;
    stats?: {
      downloads?: number;
      installs?: number;
      stars?: number;
    };
    summary?: string;
    summary_zh?: string;
    tags?: Record<string, string>;
    updatedAt?: number;
  };
}

interface SkillHubFilesResponse {
  count?: number;
  files?: Array<{
    path: string;
    sha256?: string;
    size?: number;
  }>;
}

export interface SkillMarketplaceTransport {
  getJson<T>(url: string): Promise<T>;
  getBuffer(url: string): Promise<Buffer>;
}

function skillsRoot(): string {
  return join(app.getPath('userData'), 'skills');
}

function registryPath(): string {
  return join(skillsRoot(), REGISTRY_FILE);
}

function ensureDir(pathname: string): void {
  if (!existsSync(pathname)) {
    mkdirSync(pathname, { recursive: true });
  }
}

interface ManagedSkillsRoot {
  logicalPath: string;
  realPath: string;
}

function managedSkillsRoot(create: boolean): ManagedSkillsRoot {
  const logicalPath = resolve(skillsRoot());
  if (create) ensureDir(logicalPath);
  if (!existsSync(logicalPath)) {
    return { logicalPath, realPath: logicalPath };
  }

  const rootStat = lstatSync(logicalPath);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new SkillRegistryReadError(
      `Managed skill root must be a real directory, not a link or special file: ${logicalPath}`
    );
  }
  const realParent = realpathSync(dirname(logicalPath));
  const realPath = realpathSync(logicalPath);
  if (resolve(realPath) !== resolve(realParent, basename(logicalPath))) {
    throw new SkillRegistryReadError(`Managed skill root escapes user data: ${logicalPath}`);
  }
  return { logicalPath, realPath };
}

function assertRegistryFileOwnership(filePath: string, root: ManagedSkillsRoot): void {
  if (!existsSync(filePath)) return;
  const fileStat = lstatSync(filePath);
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    throw new SkillRegistryReadError(
      `Skill install registry must be a real file inside the managed root: ${filePath}`
    );
  }
  if (resolve(realpathSync(filePath)) !== resolve(root.realPath, REGISTRY_FILE)) {
    throw new SkillRegistryReadError(
      `Skill install registry escapes the managed root: ${filePath}`
    );
  }
}

function now(): string {
  return new Date().toISOString();
}

function normalizeSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeInstalledRecord(item: InstalledSkillRecord): InstalledSkillRecord {
  return {
    ...item,
    enabled: item.enabled !== false,
  };
}

function assertManagedRecordTarget(record: InstalledSkillRecord, root: ManagedSkillsRoot): string {
  const slug = record.slug;
  if (!slug || slug !== normalizeSlug(slug)) {
    throw new SkillRegistryReadError(`Skill registry contains an unsafe slug: ${String(slug)}`);
  }
  if (!isAbsolute(record.path)) {
    throw new SkillRegistryReadError(`Skill registry path must be absolute for "${slug}".`);
  }
  const expectedPath = resolve(root.logicalPath, slug);
  if (resolve(record.path) !== expectedPath) {
    throw new SkillRegistryReadError(
      `Skill registry path for "${slug}" is outside its managed target.`
    );
  }
  const relativeTarget = relative(root.logicalPath, expectedPath);
  if (!relativeTarget || relativeTarget.startsWith('..') || isAbsolute(relativeTarget)) {
    throw new SkillRegistryReadError(
      `Skill registry target escapes the managed root: ${record.path}`
    );
  }
  if (!existsSync(expectedPath)) return expectedPath;

  const targetStat = lstatSync(expectedPath);
  if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
    throw new SkillRegistryReadError(
      `Managed skill target for "${slug}" must be a real directory, not a link or special file.`
    );
  }
  if (resolve(realpathSync(expectedPath)) !== resolve(root.realPath, slug)) {
    throw new SkillRegistryReadError(`Managed skill target for "${slug}" escapes its root.`);
  }
  return expectedPath;
}

function validateRegistryRecords(parsed: unknown, root: ManagedSkillsRoot): InstalledSkillRecord[] {
  if (!Array.isArray(parsed)) {
    throw new SkillRegistryReadError(
      `Skill install registry must contain an array: ${registryPath()}`
    );
  }
  const records = parsed.map((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new SkillRegistryReadError(`Skill registry record ${index} must be an object.`);
    }
    const candidate = item as InstalledSkillRecord;
    if (typeof candidate.slug !== 'string' || typeof candidate.path !== 'string') {
      throw new SkillRegistryReadError(
        `Skill registry record ${index} is missing a slug or managed path.`
      );
    }
    if (candidate.source !== 'skillhub' && candidate.source !== 'local') {
      throw new SkillRegistryReadError(
        `Skill registry record "${candidate.slug}" has an invalid source.`
      );
    }
    if (!['global', 'workspace', 'session'].includes(candidate.scope)) {
      throw new SkillRegistryReadError(
        `Skill registry record "${candidate.slug}" has an invalid scope.`
      );
    }
    if (candidate.enabled !== undefined && typeof candidate.enabled !== 'boolean') {
      throw new SkillRegistryReadError(
        `Skill registry record "${candidate.slug}" has an invalid enabled state.`
      );
    }
    if (candidate.sourcePath !== undefined && typeof candidate.sourcePath !== 'string') {
      throw new SkillRegistryReadError(
        `Skill registry record "${candidate.slug}" has an invalid source path.`
      );
    }
    if (
      candidate.securityVerdict !== undefined &&
      !['safe', 'review', 'block'].includes(candidate.securityVerdict)
    ) {
      throw new SkillRegistryReadError(
        `Skill registry record "${candidate.slug}" has an invalid security verdict.`
      );
    }
    const normalized = normalizeInstalledRecord(candidate);
    assertManagedRecordTarget(normalized, root);
    return normalized;
  });
  if (new Set(records.map((record) => record.slug)).size !== records.length) {
    throw new SkillRegistryReadError('Skill registry contains duplicate slugs.');
  }
  return records;
}

function readRegistry(): InstalledSkillRecord[] {
  const filePath = registryPath();
  try {
    const root = managedSkillsRoot(false);
    if (!existsSync(filePath)) return [];
    assertRegistryFileOwnership(filePath, root);
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as unknown;
    return validateRegistryRecords(parsed, root);
  } catch (error) {
    if (error instanceof SkillRegistryReadError) throw error;
    throw new SkillRegistryReadError(`Unable to read skill install registry: ${filePath}`, {
      cause: error,
    });
  }
}

function writeRegistry(records: InstalledSkillRecord[]): void {
  const root = managedSkillsRoot(true);
  validateRegistryRecords(records, root);
  const target = registryPath();
  assertRegistryFileOwnership(target, root);
  const temporary = join(skillsRoot(), `.skill-installs-${randomUUID()}.tmp`);
  const backup = join(skillsRoot(), `.skill-installs-${randomUUID()}.backup`);
  let hadPrevious = false;
  try {
    writeFileSync(temporary, JSON.stringify(records, null, 2), {
      encoding: 'utf-8',
      flag: 'wx',
      mode: 0o600,
    });
    if (process.platform !== 'win32') chmodSync(temporary, 0o600);
    hadPrevious = existsSync(target);
    if (hadPrevious) renameSync(target, backup);
    try {
      renameSync(temporary, target);
    } catch (error) {
      if (hadPrevious && existsSync(backup)) renameSync(backup, target);
      throw error;
    }
    if (existsSync(backup)) {
      try {
        rmSync(backup, { force: true });
      } catch {
        // Registry commit succeeded; a stale backup is safe to clean later.
      }
    }
  } finally {
    if (existsSync(temporary)) rmSync(temporary, { force: true });
  }
}

function findInstalledRecord(
  slug: string,
  records = readRegistry()
): InstalledSkillRecord | undefined {
  const normalized = normalizeSlug(slug);
  return records.find((record) => record.slug === normalized && existsSync(record.path));
}

function isSkillInstalled(slug: string, records = readRegistry()): boolean {
  const normalized = normalizeSlug(slug);
  return Boolean(
    findInstalledRecord(normalized, records) ||
    existsSync(join(skillsRoot(), normalized, 'SKILL.md'))
  );
}

function requiresApiKey(labels?: Record<string, string> | null): boolean {
  return labels?.requires_api_key === 'true';
}

function mapListSkill(
  skill: SkillHubListSkill,
  installedRecord?: InstalledSkillRecord,
  unmanagedInstalled = false
): SkillMarketplaceItem {
  const slug = normalizeSlug(skill.slug ?? skill.name ?? '');
  return {
    id: slug,
    slug,
    name: skill.name ?? slug,
    description: skill.description_zh || skill.description || '',
    category: skill.category || 'uncategorized',
    source: skill.source || 'skillhub',
    author: skill.ownerName || 'SkillHub',
    version: skill.version || 'latest',
    downloads: skill.downloads ?? 0,
    installs: skill.installs ?? 0,
    stars: skill.stars ?? 0,
    score: skill.score ?? 0,
    requiresApiKey: requiresApiKey(skill.labels),
    iconUrl: skill.iconUrl ?? null,
    homepage: skill.homepage,
    updatedAt: formatTimestamp(skill.updated_at),
    installed: Boolean(installedRecord || unmanagedInstalled),
    installedVersion: installedRecord?.version,
    updateAvailable: Boolean(
      installedRecord &&
      isConcreteVersion(skill.version) &&
      installedRecord.version !== skill.version?.trim()
    ),
  };
}

function mapSecurityReports(
  reports: SkillHubDetailResponse['securityReports']
): SkillSecurityReport[] {
  if (!reports) return [];
  return Object.entries(reports).map(([vendor, report]) => ({
    vendor,
    status: report.status || 'unknown',
    statusText: report.statusText || 'Unknown',
    reportUrl: report.reportUrl,
  }));
}

function mapDetail(
  slug: string,
  detail: SkillHubDetailResponse,
  installedRecord?: InstalledSkillRecord,
  unmanagedInstalled = false
): SkillMarketplaceDetail {
  const skill = detail.skill ?? {};
  const latestVersion = detail.latestVersion?.version || skill.tags?.latest || 'latest';
  return {
    id: normalizeSlug(skill.slug ?? slug),
    slug: normalizeSlug(skill.slug ?? slug),
    name: skill.displayName || slug,
    description: skill.summary_zh || skill.summary || '',
    summary: skill.summary_zh || skill.summary || '',
    category: skill.category || 'uncategorized',
    source: skill.source || 'skillhub',
    author: detail.owner?.displayName || 'SkillHub',
    ownerHandle: detail.owner?.handle,
    version: latestVersion,
    latestVersion,
    releaseNote: detail.latestVersion?.changelog,
    downloads: skill.stats?.downloads ?? 0,
    installs: skill.stats?.installs ?? 0,
    stars: skill.stats?.stars ?? 0,
    score: 0,
    requiresApiKey: requiresApiKey(skill.labels),
    iconUrl: skill.iconUrl ?? null,
    updatedAt: formatTimestamp(skill.updatedAt),
    installed: Boolean(installedRecord || unmanagedInstalled),
    installedVersion: installedRecord?.version,
    updateAvailable: Boolean(
      installedRecord &&
      isConcreteVersion(latestVersion) &&
      installedRecord.version !== latestVersion
    ),
    securityReports: mapSecurityReports(detail.securityReports),
  };
}

function isConcreteVersion(value: string | undefined): value is string {
  return Boolean(value?.trim() && value.trim().toLowerCase() !== 'latest');
}

function resolveInstallVersion(
  requestedVersion: string | undefined,
  detail: SkillMarketplaceDetail
): string | undefined {
  if (isConcreteVersion(requestedVersion)) return requestedVersion.trim();
  return [detail.latestVersion, detail.version].find(isConcreteVersion)?.trim();
}

function buildSkillHubListUrl(query: SkillMarketplaceQuery): string {
  const url = new URL('/api/skills', SKILLHUB_API_BASE);
  url.searchParams.set('page', String(Math.max(1, query.page ?? 1)));
  url.searchParams.set(
    'pageSize',
    String(Math.min(Math.max(query.pageSize ?? DEFAULT_PAGE_SIZE, 1), 50))
  );
  if (query.keyword?.trim()) url.searchParams.set('keyword', query.keyword.trim());
  if (query.category?.trim() && query.category !== 'all') {
    url.searchParams.set('category', query.category.trim());
  }
  if (query.sortBy) url.searchParams.set('sortBy', query.sortBy);
  if (query.order) url.searchParams.set('order', query.order);
  return url.toString();
}

function skillHubDetailUrl(slug: string): string {
  return `${SKILLHUB_API_BASE}/api/v1/skills/${encodeURIComponent(slug)}`;
}

function skillHubFilesUrl(slug: string, version: string): string {
  return `${SKILLHUB_API_BASE}/api/v1/skills/${encodeURIComponent(slug)}/files?version=${encodeURIComponent(version)}`;
}

function skillHubFileUrl(slug: string, version: string, filePath: string): string {
  return `${SKILLHUB_API_BASE}/api/v1/skills/${encodeURIComponent(slug)}/file?path=${encodeURIComponent(filePath)}&version=${encodeURIComponent(version)}`;
}

function safeRelativePath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/').filter(Boolean);
  if (
    parts.length === 0 ||
    parts.some(
      (part) => part === '..' || part === '.' || part.includes('\0') || part.includes(':')
    ) ||
    normalized.startsWith('../')
  ) {
    throw new Error(`Unsafe skill file path: ${filePath}`);
  }
  return parts.join('/');
}

type ArchiveEntryMetadata = Pick<
  ZipEntry,
  | 'fileName'
  | 'uncompressedSize'
  | 'compressedSize'
  | 'externalFileAttributes'
  | 'versionMadeBy'
  | 'generalPurposeBitFlag'
>;

function safeArchiveEntryPath(fileName: string): string {
  if (
    !fileName ||
    fileName.includes('\0') ||
    fileName.includes('\\') ||
    fileName.startsWith('/') ||
    /^[a-z]:/i.test(fileName)
  ) {
    throw new Error(`Unsafe skill archive path: ${fileName}`);
  }
  const withoutDirectorySuffix = fileName.endsWith('/') ? fileName.slice(0, -1) : fileName;
  const parts = withoutDirectorySuffix.split('/');
  if (parts.length === 0 || parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`Unsafe skill archive path: ${fileName}`);
  }
  return parts.join('/');
}

function createArchiveEntryGuard(): (entry: ArchiveEntryMetadata) => void {
  let entryCount = 0;
  let totalUncompressedBytes = 0;
  const seenPaths = new Set<string>();

  return (entry) => {
    entryCount += 1;
    if (entryCount > MAX_INSTALL_FILES) {
      throw new Error(`Local skill archive contains more than ${MAX_INSTALL_FILES} entries.`);
    }
    if (
      !Number.isSafeInteger(entry.uncompressedSize) ||
      entry.uncompressedSize < 0 ||
      !Number.isSafeInteger(entry.compressedSize) ||
      entry.compressedSize < 0
    ) {
      throw new Error(`Local skill archive entry has an invalid size: ${entry.fileName}`);
    }
    totalUncompressedBytes += entry.uncompressedSize;
    if (totalUncompressedBytes > MAX_INSTALL_BYTES) {
      throw new Error(`Local skill archive exceeds ${MAX_INSTALL_BYTES} bytes.`);
    }
    if ((entry.generalPurposeBitFlag & 0x1) !== 0) {
      throw new Error(`Encrypted local skill archives are not supported: ${entry.fileName}`);
    }

    const safePath = safeArchiveEntryPath(entry.fileName);
    if (seenPaths.has(safePath)) {
      throw new Error(`Local skill archive contains a duplicate path: ${entry.fileName}`);
    }
    seenPaths.add(safePath);

    const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
    const fileType = mode & 0o170000;
    const madeBy = (entry.versionMadeBy >>> 8) & 0xff;
    const isDirectory =
      entry.fileName.endsWith('/') ||
      fileType === 0o040000 ||
      (madeBy === 0 && entry.externalFileAttributes === 16);
    if (fileType === 0o120000) {
      throw new Error(`Local skill archives cannot contain a symbolic link: ${entry.fileName}`);
    }
    if (fileType !== 0 && fileType !== 0o100000 && !isDirectory) {
      throw new Error(`Local skill archives cannot contain a special file: ${entry.fileName}`);
    }
  };
}

function preflightSkillArchive(archivePath: string): Promise<void> {
  return new Promise((resolvePreflight, rejectPreflight) => {
    openZipFile(
      archivePath,
      {
        autoClose: true,
        lazyEntries: true,
        decodeStrings: true,
        validateEntrySizes: true,
        strictFileNames: true,
      },
      (openError, zipFile) => {
        if (openError || !zipFile) {
          rejectPreflight(openError ?? new Error('Unable to open local skill archive.'));
          return;
        }
        const guard = createArchiveEntryGuard();
        let settled = false;
        const fail = (error: unknown) => {
          if (settled) return;
          settled = true;
          zipFile.close();
          rejectPreflight(error);
        };
        zipFile.on('error', fail);
        zipFile.on('entry', (entry: ZipEntry) => {
          try {
            guard(entry);
            zipFile.readEntry();
          } catch (error) {
            fail(error);
          }
        });
        zipFile.on('end', () => {
          if (settled) return;
          settled = true;
          resolvePreflight();
        });
        zipFile.readEntry();
      }
    );
  });
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function countFiles(rootDir: string): number {
  let count = 0;
  const walk = (dir: string) => {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else {
        count += 1;
      }
    }
  };
  walk(rootDir);
  return count;
}

function validateLocalPackageTree(rootDir: string): void {
  const canonicalRoot = realpathSync(rootDir);
  let totalBytes = 0;
  let fileCount = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const fullPath = join(dir, entry.name);
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Local skill packages cannot contain a symbolic link: ${fullPath}`);
      }
      const canonicalParent = realpathSync(dirname(fullPath));
      const relativeParent = canonicalParent.slice(canonicalRoot.length);
      if (
        canonicalParent !== canonicalRoot &&
        !relativeParent.startsWith('/') &&
        !relativeParent.startsWith('\\')
      ) {
        throw new Error(`Local skill package path escapes its root: ${fullPath}`);
      }
      if (stat.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!stat.isFile()) {
        throw new Error(`Local skill packages may contain only regular files: ${fullPath}`);
      }
      if (entry.name === SKILL_DISABLED_MARKER) continue;
      fileCount += 1;
      totalBytes += stat.size;
      if (fileCount > MAX_INSTALL_FILES) {
        throw new Error(`Local skill package exceeds ${MAX_INSTALL_FILES} files.`);
      }
      if (totalBytes > MAX_INSTALL_BYTES) {
        throw new Error(`Local skill package exceeds ${MAX_INSTALL_BYTES} bytes.`);
      }
    }
  };
  walk(canonicalRoot);
}

function readSkillFrontmatter(skillMdPath: string): Record<string, string> {
  const content = readFileSync(skillMdPath, 'utf-8');
  const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!match) return {};
  const frontmatter: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const sep = line.indexOf(':');
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    const value = line
      .slice(sep + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    if (key) frontmatter[key] = value;
  }
  return frontmatter;
}

function validateAgentSkillMetadata(
  skillMdPath: string,
  expectedDirectoryName: string
): Record<string, string> {
  const frontmatter = readSkillFrontmatter(skillMdPath);
  const name = frontmatter.name ?? '';
  const description = frontmatter.description ?? '';
  const compatibility = frontmatter.compatibility;
  const validName =
    name.length >= 1 && name.length <= 64 && /^(?!-)(?!.*--)[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
  if (!validName) {
    throw new Error(
      'Skill metadata violates the Agent Skills specification: name must be 1-64 lowercase letters, numbers, or hyphens.'
    );
  }
  if (name !== expectedDirectoryName) {
    throw new Error(
      `Skill metadata violates the Agent Skills specification: name "${name}" must match parent directory "${expectedDirectoryName}".`
    );
  }
  if (description.length < 1 || description.length > 1_024) {
    throw new Error(
      'Skill metadata violates the Agent Skills specification: description must be 1-1024 characters.'
    );
  }
  if (compatibility !== undefined && (compatibility.length < 1 || compatibility.length > 500)) {
    throw new Error(
      'Skill metadata violates the Agent Skills specification: compatibility must be 1-500 characters when provided.'
    );
  }
  return frontmatter;
}

function findSkillPackageRoot(rootPath: string): { rootDir: string; skillMdPath: string } {
  const stat = statSync(rootPath);
  if (stat.isFile()) {
    if (basename(rootPath).toLowerCase() !== 'skill.md') {
      throw new Error('Selected file must be SKILL.md or a .zip skill package.');
    }
    return { rootDir: dirname(rootPath), skillMdPath: rootPath };
  }

  const directSkill = join(rootPath, 'SKILL.md');
  if (existsSync(directSkill)) {
    return { rootDir: rootPath, skillMdPath: directSkill };
  }

  const childDirs = readdirSync(rootPath, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory()
  );
  for (const child of childDirs) {
    const nestedSkill = join(rootPath, child.name, 'SKILL.md');
    if (existsSync(nestedSkill)) {
      return { rootDir: join(rootPath, child.name), skillMdPath: nestedSkill };
    }
  }

  throw new Error('Selected package does not contain SKILL.md.');
}

function copySkillPackage(sourceRoot: string, targetRoot: string): number {
  validateLocalPackageTree(sourceRoot);
  ensureDir(dirname(targetRoot));
  cpSync(sourceRoot, targetRoot, {
    recursive: true,
    filter: (source) => {
      const name = basename(source);
      return (
        name !== '.git' &&
        name !== 'node_modules' &&
        name !== SKILL_DISABLED_MARKER &&
        name !== ENGINE_MIRROR_OWNER
      );
    },
  });
  return countFiles(targetRoot);
}

export async function resolveActiveOriaCoreProfileHome(
  userDataPath: string
): Promise<string | null> {
  return (await resolveOriaCoreProfileLocation(userDataPath))?.home ?? null;
}

// Resolve path and identity together so an active-profile change cannot redirect a scoped write.
export async function resolveOriaCoreProfileLocation(
  userDataPath: string,
  requestedProfile?: string | null
): Promise<{ home: string; profile: string } | null> {
  const { home } = await loadOriaCoreInstanceSelection(
    resolveNewCCOriaCoreInstance({ userDataPath })
  );
  // Instance startup owns creation of the managed engine home.
  if (!lstatSync(home, { throwIfNoEntry: false })?.isDirectory()) return null;
  const selection = join(home, 'active_profile');
  const selected =
    requestedProfile === undefined ? lstatSync(selection, { throwIfNoEntry: false }) : undefined;
  if (selected && (!selected.isFile() || selected.size > 4096)) {
    throw new Error('Invalid active Oria Core profile selection');
  }
  const profile =
    requestedProfile === undefined
      ? (selected && readFileSync(selection, 'utf8').trim()) || 'default'
      : (requestedProfile ?? 'default');
  if (profile === 'default') return { home, profile };
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(profile)) {
    throw new Error('Invalid active Oria Core profile');
  }
  const profiles = join(home, 'profiles');
  const profileHome = join(profiles, profile);
  if (
    !lstatSync(profiles, { throwIfNoEntry: false })?.isDirectory() ||
    !lstatSync(profileHome, { throwIfNoEntry: false })?.isDirectory()
  ) {
    return null;
  }
  return { home: profileHome, profile };
}

export function invalidateDesktopEngineSkills(): void {
  for (const window of BrowserWindow?.getAllWindows() ?? []) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
    const ownerId = window.webContents.id;
    if (windowRegistryService.getByWebContentsId(ownerId)?.type !== 'main') continue;
    try {
      window.webContents.send('oria-engine:event', {
        ownerId,
        receivedAt: Date.now(),
        type: 'tool.complete',
        payload: { tool: 'skill_manage' },
      } satisfies OriaCoreHostEvent);
    } catch {
      // The window can close while the update is being published.
    }
  }
}

async function syncEngineSkill(record: InstalledSkillRecord, enabled: boolean): Promise<void> {
  try {
    const userDataPath = app.getPath('userData');
    const home = await resolveActiveOriaCoreProfileHome(userDataPath);
    if (!home) return;
    const root = resolve(home, 'skills');
    if (enabled) ensureDir(root);
    const rootStat = lstatSync(root, { throwIfNoEntry: false });
    if (!rootStat) return;
    if (!rootStat.isDirectory()) throw new Error('Unsafe engine skills directory');
    if (realpathSync(root) === realpathSync(skillsRoot())) return;

    const destination = join(root, record.slug);
    const existing = lstatSync(destination, { throwIfNoEntry: false });
    // Only a mirror created by this desktop installation can be replaced or removed.
    const owner = resolve(realpathSync(userDataPath), 'skills', record.slug);
    if (existing) {
      if (!existing.isDirectory()) return;
      const marker = join(destination, ENGINE_MIRROR_OWNER);
      const markerStat = lstatSync(marker, { throwIfNoEntry: false });
      if (!markerStat?.isFile() || readFileSync(marker, 'utf8') !== owner) return;
    } else if (!enabled) {
      return;
    }

    // Prepare the entire package outside the engine's recursive skill scanner.
    const staging = mkdtempSync(join(dirname(root), '.skill-marketplace-'));
    const next = join(staging, 'next');
    const backup = join(staging, 'previous');
    try {
      if (enabled) {
        if (!lstatSync(join(record.path, 'SKILL.md')).isFile()) {
          throw new Error('Invalid marketplace skill entry point');
        }
        copySkillPackage(record.path, next);
        writeFileSync(join(next, ENGINE_MIRROR_OWNER), owner, { mode: 0o600, flag: 'wx' });
      }
      if (existing) renameSync(destination, backup);
      if (enabled) renameSync(next, destination);
    } catch (error) {
      if (existsSync(backup)) renameSync(backup, destination);
      rmSync(staging, { force: true, recursive: true });
      throw error;
    }
    rmSync(staging, { force: true, recursive: true });
    invalidateDesktopEngineSkills();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    console.warn('[SkillMarketplace] Engine skill sync failed.', code ?? record.slug);
  }
}

let engineSkillSync = Promise.resolve();
function queueEngineSkillSync(record: InstalledSkillRecord, enabled: boolean): Promise<void> {
  engineSkillSync = engineSkillSync.then(() => syncEngineSkill(record, enabled));
  return engineSkillSync;
}

function validateRedirectUrl(location: string, currentUrl: string): URL {
  const next = new URL(location, currentUrl);
  if (next.protocol !== 'https:') {
    throw new Error(`Skill downloads may redirect only over HTTPS: ${next.toString()}`);
  }
  if (
    !TRUSTED_SKILLHUB_HOST.test(next.hostname) &&
    next.hostname.toLowerCase() !== TRUSTED_SKILLHUB_ASSET_HOST
  ) {
    throw new Error(`Skill download redirected outside a trusted SkillHub host: ${next.hostname}`);
  }
  return next;
}

interface RequestBufferOptions {
  redirects?: number;
  timeoutMs?: number;
}

function isTrustedSkillHubDownloadHost(hostname: string): boolean {
  return (
    TRUSTED_SKILLHUB_HOST.test(hostname) || hostname.toLowerCase() === TRUSTED_SKILLHUB_ASSET_HOST
  );
}

function requestBufferUntil(url: string, redirects: number, deadline: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !isTrustedSkillHubDownloadHost(parsed.hostname)) {
      reject(new Error(`Untrusted SkillHub download URL: ${url}`));
      return;
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      reject(new Error(`SkillHub request timed out while fetching ${url}`));
      return;
    }

    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const settle = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      callback();
    };
    const request = https.get(
      parsed,
      {
        headers: {
          Accept: '*/*',
          'User-Agent': 'Oria SkillHub Installer',
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (status >= 300 && status < 400 && location) {
          response.resume();
          if (redirects <= 0) {
            settle(() => reject(new Error(`Too many redirects while fetching ${url}`)));
            return;
          }
          let nextUrl: URL;
          try {
            nextUrl = validateRedirectUrl(location, url);
          } catch (error) {
            settle(() => reject(error));
            return;
          }
          settle(() => {
            requestBufferUntil(nextUrl.toString(), redirects - 1, deadline).then(resolve, reject);
          });
          return;
        }
        if (status < 200 || status >= 300) {
          response.resume();
          settle(() => reject(new Error(`Request failed with ${status}: ${url}`)));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        response.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_INSTALL_BYTES) {
            request.destroy(new Error(`Skill download exceeds ${MAX_INSTALL_BYTES} bytes.`));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => settle(() => resolve(Buffer.concat(chunks))));
        response.on('error', (error) => settle(() => reject(error)));
      }
    );
    request.on('error', (error) => settle(() => reject(error)));
    timeout = setTimeout(() => {
      request.destroy(new Error(`SkillHub request timed out while fetching ${url}`));
    }, remainingMs);
  });
}

function requestBuffer(url: string, options: RequestBufferOptions = {}): Promise<Buffer> {
  const timeoutMs = options.timeoutMs ?? SKILLHUB_REQUEST_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(new Error('SkillHub request timeout must be a positive number.'));
  }
  const redirects = options.redirects ?? SKILLHUB_MAX_REDIRECTS;
  return requestBufferUntil(url, redirects, Date.now() + timeoutMs);
}

const defaultTransport: SkillMarketplaceTransport = {
  getJson: async <T>(url: string): Promise<T> => {
    const body = await requestBuffer(url);
    return JSON.parse(body.toString('utf-8')) as T;
  },
  getBuffer: (url) => requestBuffer(url),
};

function inspectStagedSkill(skillMdPath: string): {
  verdict: 'safe' | 'review' | 'block';
  status?: string;
} {
  const content = readFileSync(skillMdPath, 'utf-8');
  const frontmatter = readSkillFrontmatter(skillMdPath);
  const report = scanSkillSecurity({
    name: frontmatter.name,
    description: frontmatter.description,
    body: content,
  });
  const firstFinding = report.findings[0];
  if (report.verdict === 'block') {
    return {
      verdict: 'block',
      status: `Blocked by local security${firstFinding ? `: ${firstFinding.title}` : ''}`,
    };
  }
  if (report.verdict === 'review') {
    return {
      verdict: 'review',
      status: `Review required${firstFinding ? `: ${firstFinding.title}` : ''}`,
    };
  }
  return { verdict: 'safe' };
}

function setDisabledMarker(rootDir: string, disabled: boolean): void {
  const marker = join(rootDir, SKILL_DISABLED_MARKER);
  if (!disabled) {
    if (existsSync(marker)) rmSync(marker, { force: true });
    return;
  }
  writeFileSync(marker, 'Disabled by Oria.\n', {
    encoding: 'utf-8',
    mode: 0o600,
  });
}

export class SkillMarketplaceService {
  constructor(
    private readonly transport: SkillMarketplaceTransport = defaultTransport,
    private readonly lifecycleHooks: SkillMarketplaceLifecycleHooks = {}
  ) {}

  listSources(skillCount = 0): SkillMarketplaceSource[] {
    return [
      {
        id: 'skillhub',
        name: 'SkillHub',
        source: 'https://skillhub.cn',
        kind: 'skillhub',
        skillCount,
        canRemove: false,
        canInstall: true,
      },
    ];
  }

  listInstalled(): InstalledSkillRecord[] {
    return readRegistry();
  }

  async listMarketplace(query: SkillMarketplaceQuery = {}): Promise<{
    skills: SkillMarketplaceItem[];
    total: number;
    sources: SkillMarketplaceSource[];
  }> {
    const response = await this.transport.getJson<SkillHubListResponse>(
      buildSkillHubListUrl(query)
    );
    if (response.code !== 0) {
      throw new Error(response.message || 'Failed to load SkillHub marketplace.');
    }
    const records = readRegistry();
    const skills = (response.data?.skills ?? [])
      .map((skill) => {
        const slug = skill.slug ?? skill.name ?? '';
        const installedRecord = findInstalledRecord(slug, records);
        return mapListSkill(skill, installedRecord, isSkillInstalled(slug, records));
      })
      .filter((skill) => skill.slug);
    return {
      skills,
      total: response.data?.total ?? skills.length,
      sources: this.listSources(response.data?.total ?? skills.length),
    };
  }

  async getMarketplaceDetail(slug: string): Promise<SkillMarketplaceDetail> {
    const normalized = normalizeSlug(slug);
    const detail = await this.transport.getJson<SkillHubDetailResponse>(
      skillHubDetailUrl(normalized)
    );
    const records = readRegistry();
    return mapDetail(
      normalized,
      detail,
      findInstalledRecord(normalized, records),
      isSkillInstalled(normalized, records)
    );
  }

  private async commitStagedSkill(
    stagingDir: string,
    targetDir: string,
    record: InstalledSkillRecord,
    previousRecords: InstalledSkillRecord[]
  ): Promise<void> {
    const root = managedSkillsRoot(true);
    const ownedTarget = assertManagedRecordTarget(record, root);
    if (resolve(targetDir) !== ownedTarget) {
      throw new SkillRegistryReadError(`Skill activation target is not owned: ${targetDir}`);
    }
    const stagingPath = resolve(stagingDir);
    const stagingRelative = relative(root.logicalPath, stagingPath);
    const stagingStat = lstatSync(stagingPath);
    if (
      !stagingRelative ||
      stagingRelative.startsWith('..') ||
      isAbsolute(stagingRelative) ||
      dirname(stagingPath) !== root.logicalPath ||
      !basename(stagingPath).startsWith(`.install-${record.slug}-`) ||
      stagingStat.isSymbolicLink() ||
      !stagingStat.isDirectory() ||
      resolve(realpathSync(stagingPath)) !== resolve(root.realPath, basename(stagingPath))
    ) {
      throw new SkillRegistryReadError(`Skill staging directory is not owned: ${stagingDir}`);
    }
    const hadOwnedRecord = previousRecords.some((item) => item.slug === record.slug);
    if (existsSync(ownedTarget) && !hadOwnedRecord) {
      throw new Error(
        `Refusing to replace unmanaged skill directory "${record.slug}" without an install record.`
      );
    }

    const backupDir = join(root.logicalPath, `.backup-${record.slug}-${randomUUID()}`);
    const hadPrevious = existsSync(targetDir);
    if (hadPrevious) renameSync(targetDir, backupDir);

    try {
      renameSync(stagingDir, targetDir);
      this.lifecycleHooks.beforeRegistryCommit?.();
      const nextRecords = [record, ...previousRecords.filter((item) => item.slug !== record.slug)];
      writeRegistry(nextRecords);
    } catch (error) {
      if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
      if (hadPrevious && existsSync(backupDir)) renameSync(backupDir, targetDir);
      throw error;
    }

    const sync = queueEngineSkillSync(record, record.enabled);

    if (existsSync(backupDir)) {
      try {
        rmSync(backupDir, { recursive: true, force: true });
      } catch {
        // A stale backup is recoverable; activation and registry commit already succeeded.
      }
    }
    await sync;
  }

  async installFromMarketplace(request: SkillInstallRequest): Promise<SkillInstallResult> {
    const slug = normalizeSlug(request.slug);
    if (!slug) throw new Error('Skill slug is required.');
    const detail = await this.getMarketplaceDetail(slug);
    const version = resolveInstallVersion(request.version, detail);
    if (!version) {
      throw new Error(`Unable to resolve latest version for ${slug}.`);
    }

    const filesResponse = await this.transport.getJson<SkillHubFilesResponse>(
      skillHubFilesUrl(slug, version)
    );
    const files = filesResponse.files ?? [];
    if (files.length === 0 || files.length > MAX_INSTALL_FILES) {
      throw new Error(
        `SkillHub package "${slug}" must contain between 1 and ${MAX_INSTALL_FILES} files.`
      );
    }
    const validatedFiles = files.map((file) => {
      const safePath = safeRelativePath(file.path);
      const digest = file.sha256;
      if (!digest || !SHA256_PATTERN.test(digest)) {
        throw new Error(`SkillHub package file ${file.path} does not declare a valid SHA-256.`);
      }
      if (
        file.size !== undefined &&
        (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_INSTALL_BYTES)
      ) {
        throw new Error(`SkillHub package file ${file.path} declares an invalid size.`);
      }
      return { ...file, sha256: digest, safePath };
    });
    if (new Set(validatedFiles.map((file) => file.safePath)).size !== validatedFiles.length) {
      throw new Error(`SkillHub package "${slug}" declares duplicate file paths.`);
    }
    if (!validatedFiles.some((file) => file.safePath === 'SKILL.md')) {
      throw new Error(`SkillHub package "${slug}" does not include SKILL.md.`);
    }

    const root = managedSkillsRoot(true);
    const targetDir = join(root.logicalPath, slug);
    const stagingDir = mkdtempSync(join(root.logicalPath, `.install-${slug}-`));
    const declaredBytes = validatedFiles.reduce((total, file) => total + (file.size ?? 0), 0);
    if (declaredBytes > MAX_INSTALL_BYTES) {
      rmSync(stagingDir, { recursive: true, force: true });
      throw new Error(`Skill package "${slug}" exceeds ${MAX_INSTALL_BYTES} bytes.`);
    }
    let downloadedBytes = 0;
    let installedCount = 0;

    try {
      for (const file of validatedFiles) {
        const bytes = await this.transport.getBuffer(skillHubFileUrl(slug, version, file.path));
        downloadedBytes += bytes.length;
        if (downloadedBytes > MAX_INSTALL_BYTES) {
          throw new Error(`Skill package "${slug}" exceeds ${MAX_INSTALL_BYTES} bytes.`);
        }
        if (file.size !== undefined && bytes.length !== file.size) {
          throw new Error(`Size mismatch for ${file.path}.`);
        }
        if (sha256(bytes) !== file.sha256.toLowerCase()) {
          throw new Error(`Checksum mismatch for ${file.path}.`);
        }
        const destination = join(stagingDir, ...file.safePath.split('/'));
        ensureDir(dirname(destination));
        writeFileSync(destination, bytes, { mode: 0o600 });
        installedCount += 1;
      }
      validateAgentSkillMetadata(join(stagingDir, 'SKILL.md'), slug);
      const localSecurity = inspectStagedSkill(join(stagingDir, 'SKILL.md'));
      const registry = readRegistry();
      const previous = registry.find((item) => item.slug === slug);
      if (previous && localSecurity.verdict === 'block') {
        throw new Error(`Skill "${slug}" update was blocked by skill security.`);
      }
      const timestamp = now();
      const enabled = previous ? previous.enabled : localSecurity.verdict !== 'block';
      setDisabledMarker(stagingDir, !enabled);
      const remoteSecurityStatus =
        detail.securityReports.find((report) => report.status === 'benign')?.statusText ||
        detail.securityReports[0]?.statusText;
      const record: InstalledSkillRecord = {
        id: slug,
        slug,
        name: detail.name,
        version,
        sourceId: 'skillhub',
        source: 'skillhub',
        scope: request.scope ?? previous?.scope ?? 'global',
        path: targetDir,
        installedAt: previous?.installedAt ?? timestamp,
        updatedAt: timestamp,
        fileCount: installedCount,
        requiresApiKey: detail.requiresApiKey,
        enabled,
        securityVerdict: localSecurity.verdict,
        securityStatus: localSecurity.status ?? remoteSecurityStatus,
      };

      await this.commitStagedSkill(stagingDir, targetDir, record, registry);
      clearSkillCache();
      return { ok: true, skill: record, filesInstalled: installedCount };
    } finally {
      if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true });
    }
  }

  async installFromLocalPath(request: SkillLocalInstallRequest): Promise<SkillInstallResult> {
    const sourcePath = request.path.trim();
    if (!sourcePath) throw new Error('Skill package path is required.');
    if (!existsSync(sourcePath))
      throw new Error(`Skill package path does not exist: ${sourcePath}`);
    if (lstatSync(sourcePath).isSymbolicLink()) {
      throw new Error('The selected local skill package cannot be a symbolic link.');
    }
    const canonicalSourcePath = realpathSync(sourcePath);

    let extractedDir: string | null = null;
    let packageRoot = canonicalSourcePath;
    let stagingDir: string | null = null;
    try {
      if (
        statSync(canonicalSourcePath).isFile() &&
        extname(canonicalSourcePath).toLowerCase() === '.zip'
      ) {
        if (statSync(canonicalSourcePath).size > MAX_INSTALL_BYTES) {
          throw new Error(`Local skill archive exceeds ${MAX_INSTALL_BYTES} bytes.`);
        }
        extractedDir = mkdtempSync(join(tmpdir(), 'new-cc-skill-install-'));
        const archiveSnapshot = join(extractedDir, 'package.zip');
        const extractedContents = join(extractedDir, 'contents');
        cpSync(canonicalSourcePath, archiveSnapshot, { errorOnExist: true });
        mkdirSync(extractedContents, { mode: 0o700 });
        await preflightSkillArchive(archiveSnapshot);
        await safeExtractZip(archiveSnapshot, {
          dir: extractedContents,
          onEntry: createArchiveEntryGuard(),
        });
        packageRoot = extractedContents;
      }

      const { rootDir, skillMdPath } = findSkillPackageRoot(packageRoot);
      if (lstatSync(skillMdPath).isSymbolicLink()) {
        throw new Error('The selected local skill package cannot contain a symbolic link.');
      }
      const isSingleSkillFile =
        statSync(canonicalSourcePath).isFile() &&
        basename(canonicalSourcePath).toLowerCase() === 'skill.md';
      if (isSingleSkillFile) {
        if (statSync(skillMdPath).size > MAX_INSTALL_BYTES) {
          throw new Error(`Local skill package exceeds ${MAX_INSTALL_BYTES} bytes.`);
        }
      } else {
        validateLocalPackageTree(rootDir);
      }
      const expectedDirectoryName = basename(rootDir);
      const frontmatter = validateAgentSkillMetadata(skillMdPath, expectedDirectoryName);
      const rawName = frontmatter.name;
      const slug = normalizeSlug(rawName);
      if (!slug) throw new Error('Unable to derive a valid skill name.');

      const managedRoot = managedSkillsRoot(true);
      const targetDir = join(managedRoot.logicalPath, slug);
      if (
        canonicalSourcePath === targetDir ||
        canonicalSourcePath.startsWith(`${targetDir}/`) ||
        canonicalSourcePath.startsWith(`${targetDir}\\`)
      ) {
        throw new Error('Reinstall from the original source, not the managed skill destination.');
      }
      stagingDir = mkdtempSync(join(managedRoot.logicalPath, `.install-${slug}-`));
      const filesInstalled = isSingleSkillFile
        ? (() => {
            cpSync(skillMdPath, join(stagingDir!, 'SKILL.md'));
            return 1;
          })()
        : copySkillPackage(rootDir, stagingDir);

      const localSecurity = inspectStagedSkill(join(stagingDir, 'SKILL.md'));
      const registry = readRegistry();
      const previous = registry.find((item) => item.slug === slug);
      if (previous && localSecurity.verdict === 'block') {
        throw new Error(`Skill "${slug}" update was blocked by skill security.`);
      }
      const timestamp = now();
      const enabled = previous ? previous.enabled : localSecurity.verdict !== 'block';
      setDisabledMarker(stagingDir, !enabled);
      const record: InstalledSkillRecord = {
        id: slug,
        slug,
        name: rawName,
        version: frontmatter.version || 'local',
        sourceId: 'local',
        source: 'local',
        scope: request.scope ?? previous?.scope ?? 'global',
        path: targetDir,
        installedAt: previous?.installedAt ?? timestamp,
        updatedAt: timestamp,
        fileCount: filesInstalled,
        requiresApiKey: frontmatter.requires_api_key === 'true',
        enabled,
        sourcePath: canonicalSourcePath,
        securityVerdict: localSecurity.verdict,
        securityStatus: localSecurity.status,
      };

      await this.commitStagedSkill(stagingDir, targetDir, record, registry);
      clearSkillCache();
      return { ok: true, skill: record, filesInstalled };
    } finally {
      if (stagingDir && existsSync(stagingDir)) {
        rmSync(stagingDir, { recursive: true, force: true });
      }
      if (extractedDir && existsSync(extractedDir)) {
        rmSync(extractedDir, { recursive: true, force: true });
      }
    }
  }

  setEnabled(slug: string, enabled: boolean): InstalledSkillRecord {
    if (typeof enabled !== 'boolean') throw new Error('Skill enabled state must be a boolean.');
    const normalized = normalizeSlug(slug);
    const registry = readRegistry();
    const index = registry.findIndex((item) => item.slug === normalized);
    if (index < 0) throw new Error(`Installed skill "${normalized}" was not found.`);
    const current = registry[index];
    const targetDir = assertManagedRecordTarget(current, managedSkillsRoot(false));
    if (enabled && current.securityVerdict === 'block') {
      throw new Error(
        `Skill "${normalized}" is quarantined by local security. Update or delete it before enabling.`
      );
    }
    if (!existsSync(targetDir)) {
      throw new Error(`Installed skill files are missing: ${targetDir}`);
    }
    const marker = join(targetDir, SKILL_DISABLED_MARKER);
    const markerExisted = existsSync(marker);
    const updated: InstalledSkillRecord = { ...current, enabled, updatedAt: now() };
    try {
      setDisabledMarker(targetDir, !enabled);
      this.lifecycleHooks.beforeRegistryCommit?.();
      writeRegistry(registry.map((item, itemIndex) => (itemIndex === index ? updated : item)));
    } catch (error) {
      setDisabledMarker(targetDir, markerExisted);
      throw error;
    }
    void queueEngineSkillSync(updated, enabled);
    clearSkillCache();
    return updated;
  }

  async update(slug: string): Promise<SkillInstallResult> {
    const normalized = normalizeSlug(slug);
    const record = readRegistry().find((item) => item.slug === normalized);
    if (!record) throw new Error(`Installed skill "${normalized}" was not found.`);
    if (record.source === 'skillhub') {
      return this.installFromMarketplace({
        slug: normalized,
        version: 'latest',
        scope: record.scope,
      });
    }
    if (!record.sourcePath) {
      throw new Error(
        `Local skill "${normalized}" has no original source. Reinstall it from a local package.`
      );
    }
    return this.installFromLocalPath({ path: record.sourcePath, scope: record.scope });
  }

  uninstall(slug: string): { ok: boolean } {
    const normalized = normalizeSlug(slug);
    const registry = readRegistry();
    const current = registry.find((item) => item.slug === normalized);
    if (!current) throw new Error(`Installed skill "${normalized}" was not found.`);
    const root = managedSkillsRoot(false);
    const targetDir = assertManagedRecordTarget(current, root);
    const nextRegistry = registry.filter((item) => item.slug !== normalized);
    const backupDir = join(root.logicalPath, `.uninstall-${normalized}-${randomUUID()}`);
    const hadTarget = existsSync(targetDir);
    if (hadTarget) renameSync(targetDir, backupDir);
    try {
      this.lifecycleHooks.beforeRegistryCommit?.();
      writeRegistry(nextRegistry);
    } catch (error) {
      if (hadTarget && existsSync(backupDir)) renameSync(backupDir, targetDir);
      throw error;
    }
    void queueEngineSkillSync(current, false);
    if (existsSync(backupDir)) {
      try {
        rmSync(backupDir, { recursive: true, force: true });
      } catch {
        // Registry and visible install state are already committed; keep a recoverable backup.
      }
    }
    clearSkillCache();
    return { ok: true };
  }
}

export const skillMarketplaceService = new SkillMarketplaceService();

export const skillMarketplaceTestUtils = {
  mapListSkill,
  safeRelativePath,
  buildSkillHubListUrl,
  validateRedirectUrl,
  requestBuffer,
  createArchiveEntryGuard,
};
