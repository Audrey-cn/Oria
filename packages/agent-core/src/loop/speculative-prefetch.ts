/**
 * speculative-prefetch — deterministic file-reference extraction for 0-RTT
 * read-only prefetching + bounded content-hash LRU read cache.
 */

export interface ExtractedFileRef {
  /** Workspace-relative POSIX path (guaranteed free of traversal/null bytes). */
  path: string;
  /** Optional 1-based line number from stacktrace or compiler diagnostic. */
  line?: number;
}

const KNOWN_EXT =
  '(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|css|scss|html|json|yaml|yml|toml|md|sql|sh)';

// Matches `src/App.tsx:42`, `(electron/app/tray.ts:140:12)`, `packages/core/a.go:18`
const COLON_REF_RE = new RegExp(
  `(?<![:/\\w.-])([A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*\\.${KNOWN_EXT})(?::(\\d{1,7})(?::\\d{1,7})?)?(?![\\w/-])`,
  'g'
);

// Matches Python tracebacks: File "app/main.py", line 88
const PYTHON_REF_RE = new RegExp(
  `File\\s+"([^"\\r\\n]+\\.${KNOWN_EXT})",\\s+line\\s+(\\d{1,7})`,
  'g'
);

function sanitizeRelativePath(raw: string): string | null {
  if (!raw || raw.includes('\0') || raw.includes('\\')) return null;
  if (/^[a-zA-Z]+:\/\//.test(raw) || raw.startsWith('/') || raw.startsWith('~')) return null;
  const trimmed = raw.replace(/^\.\//, '');
  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return null;
  return segments.join('/');
}

/**
 * Extract high-confidence workspace-relative file references (and optional 1-based
 * line numbers) from user prompts, compiler errors, and stacktraces.
 */
export function extractFileReferences(text: string, maxRefs = 6): ExtractedFileRef[] {
  if (!text || maxRefs <= 0) return [];
  const cap = Math.floor(maxRefs);
  // Strip http(s) URLs first so paths inside URLs are never misread as local files.
  const scrubbed = text.replace(/https?:\/\/[^\s)>'"]+/gi, ' ');
  const results: ExtractedFileRef[] = [];
  const seen = new Set<string>();

  const pushRef = (rawPath: string, rawLine?: string) => {
    if (results.length >= cap) return;
    const cleanPath = sanitizeRelativePath(rawPath);
    if (!cleanPath) return;
    const parsedLine = rawLine ? Number.parseInt(rawLine, 10) : undefined;
    const line =
      parsedLine !== undefined && Number.isSafeInteger(parsedLine) && parsedLine > 0
        ? parsedLine
        : undefined;
    const dedupKey = line !== undefined ? `${cleanPath}:${line}` : cleanPath;
    if (seen.has(dedupKey) || (line === undefined && seen.has(`path:${cleanPath}`))) return;
    seen.add(dedupKey);
    seen.add(`path:${cleanPath}`);
    results.push(line !== undefined ? { path: cleanPath, line } : { path: cleanPath });
  };

  for (const match of scrubbed.matchAll(PYTHON_REF_RE)) {
    pushRef(match[1], match[2]);
  }
  for (const match of scrubbed.matchAll(COLON_REF_RE)) {
    pushRef(match[1], match[2]);
  }

  return results;
}

export interface ContentHashReadCacheOptions {
  maxEntries?: number;
  maxEntryBytes?: number;
}

export interface ContentHashReadCacheStats {
  hits: number;
  misses: number;
  entries: number;
  hitRate: number;
}

interface CacheEntry {
  fingerprint: string;
  content: string;
}

/**
 * Bounded LRU read-only file cache keyed by canonical path + file fingerprint
 * (`mtimeMs:size` or content SHA-256). Automatically invalidates when fingerprint changes.
 */
export class ContentHashReadCache {
  private readonly maxEntries: number;
  private readonly maxEntryBytes: number;
  private readonly store = new Map<string, CacheEntry>();
  private hits = 0;
  private misses = 0;

  constructor(options: ContentHashReadCacheOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 128));
    this.maxEntryBytes = Math.max(1, Math.floor(options.maxEntryBytes ?? 64 * 1024));
  }

  get(canonicalPath: string, fingerprint: string): string | undefined {
    const entry = this.store.get(canonicalPath);
    if (!entry || entry.fingerprint !== fingerprint) {
      this.misses += 1;
      if (entry && entry.fingerprint !== fingerprint) {
        this.store.delete(canonicalPath);
      }
      return undefined;
    }
    // Refresh LRU recency
    this.store.delete(canonicalPath);
    this.store.set(canonicalPath, entry);
    this.hits += 1;
    return entry.content;
  }

  set(canonicalPath: string, fingerprint: string, content: string): boolean {
    if (!canonicalPath || !fingerprint) return false;
    if (Buffer.byteLength(content, 'utf8') > this.maxEntryBytes) return false;
    if (this.store.has(canonicalPath)) {
      this.store.delete(canonicalPath);
    }
    this.store.set(canonicalPath, { fingerprint, content });
    while (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }
    return true;
  }

  invalidate(canonicalPath: string): void {
    this.store.delete(canonicalPath);
  }

  clear(): void {
    this.store.clear();
  }

  stats(): ContentHashReadCacheStats {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      entries: this.store.size,
      hitRate: total > 0 ? this.hits / total : 0,
    };
  }
}
