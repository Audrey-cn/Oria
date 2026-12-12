/**
 * Pure link-title resolution logic for the F20 bridge: curl (tier 1) →
 * hidden BrowserWindow (tier 2), ported from the official Hermes Desktop
 * (`runtime/oria-engine/apps/desktop/electron/main.ts` ~L4558-4848 and
 * `electron/link-title-window.ts`).
 *
 * Official semantics preserved:
 * - `canonicalTitleCacheKey` host/path/search normalization with the
 *   raw-string fallback for unparseable URLs.
 * - LRU title cache (500 entries, oldest-first eviction) plus an inflight
 *   map that dedups concurrent fetches per key; the final result (even '')
 *   is cached.
 * - Tier 1 spawns curl with URL/protocol guards and a 96 KiB stdout
 *   byte budget; spawn error or empty output → ''.
 * - `usableTitle` strips known error/captcha titles so they never get
 *   cached as the resolved title; results are capped at 240 chars.
 * - Tier 2 runs at most 2 hidden-window jobs at once behind a queue, with
 *   an 8 s hard timer and a re-arming 700 ms grace timer on
 *   page-title-updated / did-finish-load.
 *
 * Everything Electron- or process-specific is injected through
 * `LinkTitlePorts` (curl spawn, app-ready check, partitioned-session
 * factory, hidden-window factory), so this module unit-tests without
 * Electron or network. The real adapters live in `./ipc.ts`.
 */

// ─── Official constants (verbatim values) ─────────────────────────────────

export const TITLE_CACHE_LIMIT = 500;
export const TITLE_BYTE_BUDGET = 96 * 1024;
export const TITLE_TIMEOUT_MS = 5000;
export const TITLE_MAX_REDIRECTS = 3;

// Browser-shaped UA — many bot-walled sites (GetYourGuide, Cloudflare-protected
// pages) refuse anything that doesn't look like a real Chrome.
export const TITLE_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

export const TITLE_ERROR_RE =
  /\b(access denied|attention required|captcha|error|forbidden|just a moment|request blocked|too many requests)\b/i;

export const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
};

// Tier-2 renderer fallback config. Only invoked when curl came back empty or
// matched TITLE_ERROR_RE — keeps cold/CDN-cached pages on the cheap path.
export const RENDER_TITLE_MAX_CONCURRENT = 2;
export const RENDER_TITLE_TIMEOUT_MS = 8000;
export const RENDER_TITLE_GRACE_MS = 700;

// Resource types we cancel before the network even fires — keeps the hidden
// renderer fast and cuts third-party tracking noise.
export const RENDER_TITLE_BLOCKED_RESOURCES = new Set([
  'cspReport',
  'font',
  'imageset',
  'media',
  'object',
  'ping',
  'stylesheet',
]);

/** Official partition name for the tier-2 session (cache disabled). */
export const LINK_TITLE_PARTITION = 'oria-core:link-titles';

/** Official title cap applied before `usableTitle` in both tiers. */
export const TITLE_MAX_LENGTH = 240;

/** Official Google referrer sent with tier-2 loadURL. */
export const RENDER_TITLE_HTTP_REFERRER = 'https://www.google.com/';

// ─── Canonical cache key ───────────────────────────────────────────────────

/**
 * Official `canonicalTitleCacheKey`: trim; empty → ''; URL parse →
 * host (leading `www.` stripped, lowercased) + pathname ('/' kept,
 * trailing slashes trimmed) + search; URL-parse failure → the raw trimmed
 * string IS the key.
 */
export function canonicalTitleCacheKey(rawUrl: unknown): string {
  const value = String(rawUrl || '').trim();

  if (!value) {
    return '';
  }

  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^www\./i, '').toLowerCase();
    const pathname = url.pathname === '/' ? '/' : url.pathname.replace(/\/+$/, '') || '/';

    return `${host}${pathname}${url.search || ''}`;
  } catch {
    return value;
  }
}

// ─── HTML title parsing ────────────────────────────────────────────────────

function decodeNumericEntity(digits: string, radix: number): string {
  const codePoint = parseInt(digits, radix);
  if (
    !Number.isInteger(codePoint) ||
    codePoint < 0 ||
    codePoint > 0x10ffff ||
    (codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return '\uFFFD';
  }

  // Preserve the resolver's existing treatment of zero as whitespace.
  return String.fromCodePoint(codePoint || 32);
}

/** Official named + hex + decimal entity decoding. */
export function decodeHtmlEntities(value: string): string {
  return value
    .replace(
      /&(amp|lt|gt|quot|apos|nbsp|#39);/gi,
      (_, k: string) => HTML_ENTITIES[k.toLowerCase()] ?? ''
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => decodeNumericEntity(hex, 16))
    .replace(/&#(\d+);/g, (_, dec: string) => decodeNumericEntity(dec, 10));
}

/** Official first-`<title>` match → entity-decode → whitespace collapse → trim. */
export function parseHtmlTitle(html: string): string {
  const raw = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];

  return raw ? decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim() : '';
}

// ─── Usable-title filter ───────────────────────────────────────────────────

// Strips known error/captcha titles (e.g. "GetYourGuide – Error", "Just a
// moment...") so they don't get cached as the resolved title.
export function usableTitle(value: string): string {
  return value && !TITLE_ERROR_RE.test(value) ? value : '';
}

// ─── URL validation ───────────────────────────────────────────────────────

function isBlockedIpv4([first, second, third, fourth]: number[]): boolean {
  return (
    first === 127 ||
    first === 10 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 0 && second === 0 && third === 0 && fourth === 0)
  );
}

/**
 * Validate before either fetch tier or the cache sees the URL. WHATWG URL
 * normalizes IPv4 shorthand/hex/octal and IPv6 literals; send its serialized
 * URL to both consumers so their URL parsers cannot reinterpret the input.
 * This is a literal-address guard, not DNS or redirect destination validation.
 */
export function normalizeLinkTitleUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') {
    return '';
  }

  try {
    const url = new URL(rawUrl.trim());
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
      return '';
    }

    const hostname = url.hostname.toLowerCase().replace(/\.+$/, '');
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      // curl expands host globs even though WHATWG URL treats them as a
      // single hostname, potentially introducing a blocked destination.
      /[{}]/.test(hostname)
    ) {
      return '';
    }

    if (hostname.startsWith('[')) {
      const address = hostname.slice(1, -1);
      const [left, right] = address.split('::');
      const leading = left ? left.split(':').map((word) => parseInt(word, 16)) : [];
      const trailing = right ? right.split(':').map((word) => parseInt(word, 16)) : [];
      const words = address.includes('::')
        ? [...leading, ...Array<number>(8 - leading.length - trailing.length).fill(0), ...trailing]
        : leading;

      if (
        (words.slice(0, 7).every((word) => word === 0) && words[7] <= 1) ||
        (words[0] & 0xffc0) === 0xfe80 ||
        (words[0] & 0xfe00) === 0xfc00
      ) {
        return '';
      }

      // URL serializes IPv4-mapped IPv6 tails into hexadecimal words.
      if (
        words.slice(0, 5).every((word) => word === 0) &&
        words[5] === 0xffff &&
        isBlockedIpv4([words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff])
      ) {
        return '';
      }
    } else if (
      /^\d+\.\d+\.\d+\.\d+$/.test(hostname) &&
      isBlockedIpv4(hostname.split('.').map(Number))
    ) {
      return '';
    }

    return url.href;
  } catch {
    return '';
  }
}

// ─── Tier 1: curl ──────────────────────────────────────────────────────────

/**
 * Minimal child-process surface the curl tier needs (a structural subset of
 * node's ChildProcess with piped stdout). The real adapter spawns `curl`
 * with `windowsHide: true`; tests inject a fake emitter.
 */
export interface CurlChildPort {
  stdout: {
    on(event: 'data', listener: (chunk: Buffer | string) => void): void;
  };
  on(event: 'error', listener: () => void): void;
  on(event: 'close', listener: () => void): void;
}

/** Spawns the curl child for the URL-hardened argument list. */
export type CurlSpawnPort = (args: string[]) => CurlChildPort;

/**
 * `fetchHtmlTitleWithCurl` over an injected spawn port: validated HTTP(S)
 * URL and redirect protocols, stdout capped at TITLE_BYTE_BUDGET bytes,
 * spawn error or empty output → '', parseHtmlTitle on close.
 */
export function fetchHtmlTitleWithCurl(rawUrl: string, spawnCurl: CurlSpawnPort): Promise<string> {
  return new Promise((resolve) => {
    const url = normalizeLinkTitleUrl(rawUrl);

    if (!url) {
      return resolve('');
    }

    const args = [
      '--silent',
      '--show-error',
      '--location',
      '--proto',
      '=http,https',
      '--proto-redir',
      '=http,https',
      '--max-redirs',
      String(TITLE_MAX_REDIRECTS),
      '--max-time',
      String(Math.max(2, Math.ceil(TITLE_TIMEOUT_MS / 1000))),
      '--connect-timeout',
      '4',
      '--user-agent',
      TITLE_USER_AGENT,
      '--header',
      'Accept: text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
      '--header',
      'Accept-Language: en-US,en;q=0.7',
      '--header',
      'Accept-Encoding: identity',
      '--raw',
      '--',
      url,
    ];

    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;

    const finish = (title: string): void => {
      if (settled) {
        return;
      }

      settled = true;
      chunks.length = 0;
      resolve(title);
    };

    try {
      const child = spawnCurl(args);
      child.stdout.on('data', (chunk) => {
        if (settled || bytes >= TITLE_BYTE_BUDGET) {
          return;
        }

        try {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          const remaining = TITLE_BYTE_BUDGET - bytes;
          const next = buffer.length > remaining ? buffer.subarray(0, remaining) : buffer;
          chunks.push(next);
          bytes += next.length;
        } catch {
          finish('');
        }
      });

      child.on('error', () => finish(''));
      child.on('close', () => {
        if (settled) {
          return;
        }

        try {
          finish(chunks.length ? parseHtmlTitle(Buffer.concat(chunks).toString('utf8')) : '');
        } catch {
          finish('');
        }
      });
    } catch {
      finish('');
    }
  });
}

// ─── Tier 2: hidden renderer ───────────────────────────────────────────────

/**
 * Port events the renderer job listens for. The real adapter maps
 * Electron's webContents events onto these (did-fail-load delivers only
 * the isMainFrame flag the job cares about).
 */
export interface LinkTitleWindowEventMap {
  'page-title-updated': () => void;
  'did-finish-load': () => void;
  'did-fail-load': (isMainFrame: boolean) => void;
}

/** Official loadURL options shape used by the tier-2 job. */
export interface LinkTitleLoadUrlOptions {
  httpReferrer: string;
  userAgent: string;
}

/**
 * Minimal hidden-window surface the renderer job drives (a structural
 * subset of Electron's BrowserWindow). The real adapter wraps a hidden,
 * sandboxed, audio-muted BrowserWindow on the partitioned session.
 */
export interface LinkTitleWindowPort {
  webContents: {
    setUserAgent(userAgent: string): void;
    on<E extends keyof LinkTitleWindowEventMap>(
      event: E,
      listener: LinkTitleWindowEventMap[E]
    ): void;
    getTitle(): string;
    isDestroyed(): boolean;
  };
  loadURL(url: string, options: LinkTitleLoadUrlOptions): Promise<unknown>;
  isDestroyed(): boolean;
  destroy(): void;
}

/**
 * Opaque partitioned-session handle. The pure layer only caches it lazily
 * and hands it to the window factory; the partition, request blocking, and
 * download guard are installed by the real session factory (`./ipc.ts`).
 */
export interface LinkTitlePorts<TSession = unknown> {
  /** Tier-1 curl runner. */
  spawnCurl: CurlSpawnPort;
  /** App-ready check gating lazy session creation and tier-2 jobs. */
  isAppReady(): boolean;
  /** Creates the partitioned `oria-core:link-titles` session (cache:false). */
  createLinkTitleSession(): TSession;
  /** Creates the hidden, muted title window on the partitioned session. */
  createLinkTitleWindow(session: TSession): LinkTitleWindowPort;
}

/**
 * Official `readLinkTitleWindowTitle`: callers schedule this from timers
 * that can fire after finish() destroys the window, so every access must
 * guard isDestroyed and swallow Electron's "Object has been destroyed"
 * throws.
 */
export function readLinkTitleWindowTitle(window: LinkTitleWindowPort | null): string {
  try {
    if (!window || window.isDestroyed()) {
      return '';
    }

    const contents = window.webContents;

    if (!contents || contents.isDestroyed()) {
      return '';
    }

    return contents.getTitle() || '';
  } catch {
    return '';
  }
}

// ─── Resolver (orchestration) ──────────────────────────────────────────────

export interface LinkTitleResolver {
  fetchLinkTitle(rawUrl: unknown): Promise<string>;
}

interface RenderTitleQueueItem {
  resolve: (title: string) => void;
  url: string;
}

/**
 * New CC adaptation of the official module-level resolver state: the same
 * cache/inflight/session/queue semantics, but owned per resolver instance
 * so tests stay isolated. After URL validation, official orchestration is
 * preserved: normalize → key; no key → ''; cache hit → cached;
 * inflight hit → shared promise; else curl → usableTitle(≤240) → renderer
 * fallback (same treatment) only when empty → cache + inflight delete.
 */
export function createLinkTitleResolver<TSession = unknown>(
  ports: LinkTitlePorts<TSession>
): LinkTitleResolver {
  const titleCache = new Map<string, string>();
  const titleInflight = new Map<string, Promise<string>>();
  let linkTitleSession: TSession | null = null;
  let renderTitleInFlight = 0;
  const renderTitleQueue: RenderTitleQueueItem[] = [];

  function cacheTitle(key: string, title: string): void {
    if (titleCache.size >= TITLE_CACHE_LIMIT) {
      const oldest = titleCache.keys().next().value;
      if (oldest !== undefined) {
        titleCache.delete(oldest);
      }
    }

    titleCache.set(key, title);
  }

  function getLinkTitleSession(): TSession | null {
    if (linkTitleSession || !ports.isAppReady()) {
      return linkTitleSession;
    }

    linkTitleSession = ports.createLinkTitleSession();

    return linkTitleSession;
  }

  function runRenderTitleJob(rawUrl: string): Promise<string> {
    return new Promise((resolve) => {
      let settled = false;
      let window: LinkTitleWindowPort | null = null;
      let hardTimer: ReturnType<typeof setTimeout> | null = null;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = (title: string): void => {
        if (settled) {
          return;
        }

        settled = true;

        if (hardTimer) {
          clearTimeout(hardTimer);
        }

        if (graceTimer) {
          clearTimeout(graceTimer);
        }

        let value = '';
        try {
          value = (title || '').replace(/\s+/g, ' ').trim();
        } catch {
          // A failing title callback must still destroy the window and settle.
        }

        try {
          if (window && !window.isDestroyed()) {
            window.destroy();
          }
        } catch {
          // BrowserWindow may already be torn down; ignore.
        }

        resolve(value);
      };

      try {
        if (!ports.isAppReady()) {
          return finish('');
        }

        const partitionSession = getLinkTitleSession();
        if (!partitionSession) {
          return finish('');
        }

        window = ports.createLinkTitleWindow(partitionSession);
        const activeWindow: LinkTitleWindowPort = window;

        const finishWithTitle = (): void => finish(readLinkTitleWindowTitle(activeWindow));

        const scheduleGrace = (): void => {
          if (settled) {
            return;
          }

          if (graceTimer) {
            clearTimeout(graceTimer);
          }

          graceTimer = setTimeout(finishWithTitle, RENDER_TITLE_GRACE_MS);
        };

        hardTimer = setTimeout(finishWithTitle, RENDER_TITLE_TIMEOUT_MS);

        activeWindow.webContents.setUserAgent(TITLE_USER_AGENT);
        activeWindow.webContents.on('page-title-updated', scheduleGrace);
        activeWindow.webContents.on('did-finish-load', scheduleGrace);
        activeWindow.webContents.on('did-fail-load', (isMainFrame) => {
          if (isMainFrame) {
            finish('');
          }
        });

        activeWindow
          .loadURL(rawUrl, {
            httpReferrer: RENDER_TITLE_HTTP_REFERRER,
            userAgent: TITLE_USER_AGENT,
          })
          .catch(() => finish(''));
      } catch {
        finish('');
      }
    });
  }

  function dequeueRenderTitle(): void {
    while (renderTitleInFlight < RENDER_TITLE_MAX_CONCURRENT && renderTitleQueue.length) {
      const item = renderTitleQueue.shift();
      if (!item) {
        return;
      }
      renderTitleInFlight += 1;
      runRenderTitleJob(item.url)
        .catch(() => '')
        .then((title) => {
          renderTitleInFlight -= 1;
          item.resolve(title);
          dequeueRenderTitle();
        });
    }
  }

  function fetchHtmlTitleWithRenderer(rawUrl: string): Promise<string> {
    return new Promise((resolve) => {
      renderTitleQueue.push({ resolve, url: rawUrl });
      dequeueRenderTitle();
    });
  }

  function fetchLinkTitle(rawUrl: unknown): Promise<string> {
    const url = normalizeLinkTitleUrl(rawUrl);
    const key = canonicalTitleCacheKey(url);

    if (!key) {
      return Promise.resolve('');
    }

    if (titleCache.has(key)) {
      return Promise.resolve(titleCache.get(key) ?? '');
    }

    const inflight = titleInflight.get(key);
    if (inflight) {
      return inflight;
    }

    const pending = fetchHtmlTitleWithCurl(url, ports.spawnCurl)
      .catch(() => '')
      .then((value) => usableTitle((value || '').slice(0, TITLE_MAX_LENGTH)))
      .then(
        async (value) =>
          value ||
          usableTitle(
            ((await fetchHtmlTitleWithRenderer(url).catch(() => '')) || '').slice(
              0,
              TITLE_MAX_LENGTH
            )
          )
      )
      .then((clean) => {
        cacheTitle(key, clean);

        return clean;
      })
      .catch(() => '')
      .finally(() => titleInflight.delete(key));

    titleInflight.set(key, pending);

    return pending;
  }

  return { fetchLinkTitle };
}
