/**
 * F20 link-title bridge — unit tests for the pure resolver port of the
 * official Hermes Desktop two-tier title resolver (curl → hidden
 * BrowserWindow). Runs without Electron or network: tier-1 curl, the
 * app-ready check, and the tier-2 session/window factories are injected
 * ports.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  canonicalTitleCacheKey,
  createLinkTitleResolver,
  decodeHtmlEntities,
  fetchHtmlTitleWithCurl,
  LINK_TITLE_PARTITION,
  parseHtmlTitle,
  readLinkTitleWindowTitle,
  RENDER_TITLE_GRACE_MS,
  RENDER_TITLE_MAX_CONCURRENT,
  RENDER_TITLE_TIMEOUT_MS,
  TITLE_BYTE_BUDGET,
  TITLE_CACHE_LIMIT,
  TITLE_USER_AGENT,
  usableTitle,
  type CurlSpawnPort,
  type LinkTitleWindowPort,
} from '@electron/modules/link-title';
import { createLinkTitleApi } from '@electron/preload-api/link-title';

// ─── Curl fakes ────────────────────────────────────────────────────────────

interface CurlController {
  args: string[];
  emitData(chunk: Buffer | string): void;
  emitError(): void;
  emitClose(): void;
}

/** Spawn port whose children are driven manually by the test. */
function controllableCurl() {
  const controllers: CurlController[] = [];
  const spawnPort: CurlSpawnPort = (args) => {
    const dataListeners: Array<(chunk: Buffer | string) => void> = [];
    const errorListeners: Array<() => void> = [];
    const closeListeners: Array<() => void> = [];
    controllers.push({
      args,
      emitData: (chunk) => {
        for (const listener of dataListeners) listener(chunk);
      },
      emitError: () => {
        for (const listener of errorListeners) listener();
      },
      emitClose: () => {
        for (const listener of closeListeners) listener();
      },
    });
    return {
      stdout: {
        on: (_event, listener) => {
          dataListeners.push(listener);
        },
      },
      on: (event, listener) => {
        if (event === 'error') errorListeners.push(listener);
        else closeListeners.push(listener);
      },
    };
  };
  return { spawnPort, controllers };
}

/** Spawn port that emits the given chunks and closes in a microtask. */
function autoCurl(chunks: Array<Buffer | string> = [], options: { error?: boolean } = {}) {
  const { spawnPort, controllers } = controllableCurl();
  const auto: CurlSpawnPort = (args) => {
    const child = spawnPort(args);
    // Capture synchronously at spawn time: later synchronous spawns must not
    // steal this child's controller.
    const controller = controllers[controllers.length - 1];
    queueMicrotask(() => {
      if (options.error) {
        controller.emitError();
        return;
      }
      for (const chunk of chunks) controller.emitData(chunk);
      controller.emitClose();
    });
    return child;
  };
  return { spawnPort: auto, controllers };
}

// ─── Window fakes ──────────────────────────────────────────────────────────

interface FakeWindow {
  port: LinkTitleWindowPort;
  setTitle(title: string): void;
  emitTitleUpdated(): void;
  emitFinishLoad(): void;
  emitFailLoad(isMainFrame: boolean): void;
  isWindowDestroyed(): boolean;
  userAgentCalls: string[];
  loadCalls: Array<{ url: string; httpReferrer: string; userAgent: string }>;
  loadShouldReject: boolean;
}

function fakeWindow(initialTitle = ''): FakeWindow {
  let title = initialTitle;
  let destroyed = false;
  let loadShouldReject = false;
  const titleListeners: Array<() => void> = [];
  const finishListeners: Array<() => void> = [];
  const failListeners: Array<(isMainFrame: boolean) => void> = [];
  const userAgentCalls: string[] = [];
  const loadCalls: Array<{ url: string; httpReferrer: string; userAgent: string }> = [];

  const handle: FakeWindow = {
    userAgentCalls,
    loadCalls,
    get loadShouldReject() {
      return loadShouldReject;
    },
    set loadShouldReject(value: boolean) {
      loadShouldReject = value;
    },
    setTitle: (next) => {
      title = next;
    },
    emitTitleUpdated: () => {
      for (const listener of titleListeners) listener();
    },
    emitFinishLoad: () => {
      for (const listener of finishListeners) listener();
    },
    emitFailLoad: (isMainFrame) => {
      for (const listener of failListeners) listener(isMainFrame);
    },
    isWindowDestroyed: () => destroyed,
    port: {
      webContents: {
        setUserAgent: (userAgent) => {
          userAgentCalls.push(userAgent);
        },
        on: ((event: string, listener: (isMainFrame?: boolean) => void) => {
          if (event === 'page-title-updated') titleListeners.push(() => listener());
          else if (event === 'did-finish-load') finishListeners.push(() => listener());
          else failListeners.push((isMainFrame) => listener(isMainFrame));
        }) as LinkTitleWindowPort['webContents']['on'],
        getTitle: () => title,
        isDestroyed: () => destroyed,
      },
      loadURL: (url, opts) => {
        loadCalls.push({ url, httpReferrer: opts.httpReferrer, userAgent: opts.userAgent });
        return loadShouldReject ? Promise.reject(new Error('load failed')) : Promise.resolve();
      },
      isDestroyed: () => destroyed,
      destroy: () => {
        destroyed = true;
      },
    },
  };

  return handle;
}

// ─── Resolver harness ──────────────────────────────────────────────────────

interface ResolverHarnessOptions {
  curl?: CurlSpawnPort;
  ready?: () => boolean;
  createWindow?: (session: unknown) => LinkTitleWindowPort;
}

function makeResolver(options: ResolverHarnessOptions = {}) {
  const state = {
    sessionCreations: 0,
    sessionPartition: null as string | null,
    windows: [] as FakeWindow[],
  };
  const resolver = createLinkTitleResolver<unknown>({
    spawnCurl: options.curl ?? autoCurl([]).spawnPort,
    isAppReady: options.ready ?? (() => true),
    createLinkTitleSession: () => {
      state.sessionCreations += 1;
      state.sessionPartition = LINK_TITLE_PARTITION;
      return { partition: LINK_TITLE_PARTITION };
    },
    createLinkTitleWindow:
      options.createWindow ??
      (() => {
        const window = fakeWindow();
        state.windows.push(window);
        return window.port;
      }),
  });
  return { resolver, state };
}

afterEach(() => {
  vi.useRealTimers();
});

// ─── canonicalTitleCacheKey ────────────────────────────────────────────────

describe('canonicalTitleCacheKey (official normalization)', () => {
  it('trims, strips leading www, lowercases host, trims trailing slashes, keeps search', () => {
    expect(canonicalTitleCacheKey('  https://WWW.Example.COM/path/to/page/?a=1&b=2  ')).toBe(
      'example.com/path/to/page?a=1&b=2'
    );
  });

  it('keeps a bare "/" pathname', () => {
    expect(canonicalTitleCacheKey('https://example.com/')).toBe('example.com/');
  });

  it('collapses an all-slash pathname back to "/"', () => {
    expect(canonicalTitleCacheKey('https://example.com//')).toBe('example.com/');
  });

  it('falls back to the raw trimmed string when URL parsing fails', () => {
    expect(canonicalTitleCacheKey('  not a url  ')).toBe('not a url');
    expect(canonicalTitleCacheKey('example.com')).toBe('example.com');
  });

  it('returns "" for empty or whitespace input', () => {
    expect(canonicalTitleCacheKey('')).toBe('');
    expect(canonicalTitleCacheKey('   ')).toBe('');
    expect(canonicalTitleCacheKey(null)).toBe('');
  });
});

// ─── HTML title parsing ────────────────────────────────────────────────────

describe('decodeHtmlEntities (official named/hex/decimal)', () => {
  it('decodes the official named entities', () => {
    expect(decodeHtmlEntities('&amp;&lt;&gt;&quot;&apos;&nbsp;&#39;')).toBe("&<>\"' '");
    expect(decodeHtmlEntities('&AMP;')).toBe('&');
  });

  it('decodes hex entities case-insensitively', () => {
    expect(decodeHtmlEntities('&#x41;&#X42;&#x27;')).toBe("AB'");
  });

  it('decodes decimal entities', () => {
    expect(decodeHtmlEntities('&#65;&#66;')).toBe('AB');
  });

  it('maps zero codepoints to a space and leaves unknown entities intact', () => {
    expect(decodeHtmlEntities('&#0;&#x0;')).toBe('  ');
    expect(decodeHtmlEntities('&copy;')).toBe('&copy;');
  });

  it.each([
    '&#1114112;',
    '&#x110000;',
    '&#55296;',
    '&#xD800;',
    '&#xDBFF;',
    '&#56320;',
    '&#xDFFF;',
    `&#${'9'.repeat(400)};`,
    `&#x${'f'.repeat(300)};`,
  ])('replaces invalid Unicode scalar entity %s', (entity) => {
    expect(decodeHtmlEntities(`Before ${entity} after`)).toBe('Before \uFFFD after');
  });

  it('preserves valid scalar boundaries and astral characters', () => {
    expect(decodeHtmlEntities('&#xD7FF;&#57344;&#x1F642;&#1114111;')).toBe(
      '\uD7FF\uE000🙂\u{10FFFF}'
    );
  });
});

describe('parseHtmlTitle', () => {
  it('takes the first <title>, case-insensitive with attributes, collapsing whitespace', () => {
    expect(parseHtmlTitle('<TITLE lang="x">  Hello \n\t World  </TITLE><title>Two</title>')).toBe(
      'Hello World'
    );
  });

  it('decodes entities inside the title', () => {
    expect(parseHtmlTitle('<title>A &amp; B &#65;</title>')).toBe('A & B A');
  });

  it('returns "" when there is no title', () => {
    expect(parseHtmlTitle('<html><body>nope</body></html>')).toBe('');
    expect(parseHtmlTitle('')).toBe('');
  });
});

// ─── usableTitle ───────────────────────────────────────────────────────────

describe('usableTitle (official error/captcha filter)', () => {
  it('passes normal titles through unchanged', () => {
    expect(usableTitle('My Great Page')).toBe('My Great Page');
  });

  it('filters every official error pattern case-insensitively', () => {
    for (const value of [
      'Access Denied',
      'Attention Required!',
      'CAPTCHA check',
      'Error',
      'Forbidden',
      'Just a moment...',
      'Request blocked',
      'Too Many Requests',
    ]) {
      expect(usableTitle(value), value).toBe('');
    }
  });

  it('respects word boundaries', () => {
    expect(usableTitle('Page errors happen')).toBe('Page errors happen');
    expect(usableTitle('build-error-log')).toBe('');
  });

  it('treats empty input as unusable', () => {
    expect(usableTitle('')).toBe('');
  });
});

// ─── Tier 1: curl ──────────────────────────────────────────────────────────

describe('tier-1 curl semantics', () => {
  it('restricts initial and redirect protocols and terminates curl options before the URL', async () => {
    const curl = autoCurl(['<title>Args</title>']);
    const { resolver } = makeResolver({ curl: curl.spawnPort });

    await resolver.fetchLinkTitle('https://example.com/x');

    expect(curl.controllers).toHaveLength(1);
    expect(curl.controllers[0].args).toEqual([
      '--silent',
      '--show-error',
      '--location',
      '--proto',
      '=http,https',
      '--proto-redir',
      '=http,https',
      '--max-redirs',
      '3',
      '--max-time',
      '5',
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
      'https://example.com/x',
    ]);
  });

  it('caps stdout at TITLE_BYTE_BUDGET bytes (data beyond the budget is dropped)', async () => {
    const titleHtml = '<title>First</title>';
    const chunkOne = Buffer.concat([
      Buffer.from(titleHtml),
      Buffer.alloc(TITLE_BYTE_BUDGET - titleHtml.length, 'x'),
    ]);
    expect(chunkOne.length).toBe(TITLE_BYTE_BUDGET);
    const curl = autoCurl([chunkOne, '<title>Second</title>']);
    const { resolver, state } = makeResolver({ curl: curl.spawnPort });

    await expect(resolver.fetchLinkTitle('https://example.com/big')).resolves.toBe('First');
    expect(state.windows).toHaveLength(0);
  });

  it('truncates a chunk straddling the byte budget', async () => {
    vi.useFakeTimers();
    const window = fakeWindow('Rendered');
    const curl = autoCurl([Buffer.alloc(TITLE_BYTE_BUDGET - 10, 'x'), '<title>Truncated</title>']);
    const { resolver } = makeResolver({
      curl: curl.spawnPort,
      createWindow: () => window.port,
    });

    const pending = resolver.fetchLinkTitle('https://example.com/straddle');
    // Curl tier ends at the budget with no parseable title → renderer tier.
    await vi.advanceTimersByTimeAsync(0);
    window.emitFinishLoad();
    await vi.advanceTimersByTimeAsync(RENDER_TITLE_GRACE_MS);
    await expect(pending).resolves.toBe('Rendered');
  });

  it('resolves "" from empty curl output and falls back to the renderer', async () => {
    vi.useFakeTimers();
    const window = fakeWindow('From Renderer');
    const { resolver, state } = makeResolver({ createWindow: () => window.port });

    const pending = resolver.fetchLinkTitle('https://example.com/empty');
    await vi.advanceTimersByTimeAsync(0);
    window.emitFinishLoad();
    await vi.advanceTimersByTimeAsync(RENDER_TITLE_GRACE_MS);
    await expect(pending).resolves.toBe('From Renderer');
    expect(state.sessionCreations).toBe(1);
  });

  it('resolves "" from a spawn error and still falls back to the renderer', async () => {
    vi.useFakeTimers();
    const window = fakeWindow('Recovered');
    const curl = autoCurl([], { error: true });
    const { resolver } = makeResolver({ curl: curl.spawnPort, createWindow: () => window.port });

    const pending = resolver.fetchLinkTitle('https://example.com/spawn-error');
    await vi.advanceTimersByTimeAsync(0);
    window.emitFinishLoad();
    await vi.advanceTimersByTimeAsync(RENDER_TITLE_GRACE_MS);
    await expect(pending).resolves.toBe('Recovered');
  });

  it('caps tier-1 results at 240 characters', async () => {
    const curl = autoCurl([`<title>${'a'.repeat(300)}</title>`]);
    const { resolver } = makeResolver({ curl: curl.spawnPort });

    const title = await resolver.fetchLinkTitle('https://example.com/long');
    expect(title).toBe('a'.repeat(240));
  });

  it('settles malformed title entities without escaping the close callback', async () => {
    const curl = controllableCurl();
    const pending = fetchHtmlTitleWithCurl('https://example.com/entities', curl.spawnPort);
    curl.controllers[0].emitData('<title>Safe &#x110000; &#xD800;</title>');

    expect(() => curl.controllers[0].emitClose()).not.toThrow();
    await expect(pending).resolves.toBe('Safe \uFFFD \uFFFD');
  });

  it('settles empty on a data callback exception and ignores later events', async () => {
    const curl = controllableCurl();
    const pending = fetchHtmlTitleWithCurl('https://example.com/bad-chunk', curl.spawnPort);

    expect(() => curl.controllers[0].emitData(7 as unknown as string)).not.toThrow();
    await expect(pending).resolves.toBe('');
    curl.controllers[0].emitData('<title>Too Late</title>');
    expect(() => curl.controllers[0].emitClose()).not.toThrow();
    await expect(pending).resolves.toBe('');
  });

  it('settles empty on a close callback exception', async () => {
    const curl = controllableCurl();
    const pending = fetchHtmlTitleWithCurl('https://example.com/bad-close', curl.spawnPort);
    curl.controllers[0].emitData('<title>Unread</title>');
    const concat = vi.spyOn(Buffer, 'concat').mockImplementationOnce(() => {
      throw new Error('buffer unavailable');
    });

    try {
      expect(() => curl.controllers[0].emitClose()).not.toThrow();
    } finally {
      concat.mockRestore();
    }
    await expect(pending).resolves.toBe('');
  });

  it('settles empty when spawning curl throws synchronously', async () => {
    await expect(
      fetchHtmlTitleWithCurl('https://example.com/no-curl', () => {
        throw new Error('spawn unavailable');
      })
    ).resolves.toBe('');
  });
});

describe('main-process link-title URL guards', () => {
  const blockedUrls = [
    '',
    'not a url',
    '//example.com/path',
    '--output=/tmp/link-title',
    'file:///etc/passwd',
    'ftp://example.com/file',
    'data:text/html,<title>Local</title>',
    'javascript:alert(1)',
    'https://user:password@example.com/',
    'https://user@example.com/',
    'https://:password@example.com/',
    'http://localhost/',
    'http://LOCALHOST.:8080/',
    'https://service.localhost./',
    'http://%6cocalhost/',
    'http://{example.com,localhost}/',
    'http://%7bexample.com,127.0.0.1%7d/',
    'http://127.0.0.1/',
    'http://127.255.255.255/',
    'http://127.1/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0177.0.0.1/',
    'http://0.0.0.0/',
    'http://0/',
    'http://169.254.0.1/',
    'http://169.254.255.255/',
    'http://10.0.0.1/',
    'http://10.255.255.255/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.0.1/',
    'http://192.168.255.255/',
    'http://[::1]/',
    'http://[::]/',
    'http://[0:0:0:0:0:0:0:1]/',
    'http://[fe80::1]/',
    'http://[febf:ffff::1]/',
    'http://[fc00::1]/',
    'http://[fdff:ffff::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:0:0]/',
    'http://[::ffff:a00:1]/',
    'http://[::ffff:ac10:1]/',
    'http://[::ffff:c0a8:101]/',
    'http://[::ffff:a9fe:101]/',
  ];

  it.each(blockedUrls)('rejects %s before spawning curl or creating a renderer', async (url) => {
    const curl = autoCurl([]);
    const { resolver, state } = makeResolver({
      curl: curl.spawnPort,
      createWindow: () => {
        const window = fakeWindow();
        state.windows.push(window);
        window.loadShouldReject = true;
        return window.port;
      },
    });

    await expect(resolver.fetchLinkTitle(url)).resolves.toBe('');
    expect(curl.controllers).toHaveLength(0);
    expect(state.sessionCreations).toBe(0);
    expect(state.windows).toHaveLength(0);
  });

  it.each(['file:///etc/passwd', 'http://127.1/', 'http://[::ffff:10.0.0.1]/', '--help'])(
    'also guards direct curl-tier calls for %s',
    async (url) => {
      const curl = autoCurl(['<title>Unsafe</title>']);
      await expect(fetchHtmlTitleWithCurl(url, curl.spawnPort)).resolves.toBe('');
      expect(curl.controllers).toHaveLength(0);
    }
  );

  it.each([
    'http://example.com/',
    'https://example.com:8443/path?q=localhost#section',
    'https://localhost.example.com/',
    'http://8.8.8.8/',
    'http://126.255.255.255/',
    'http://128.0.0.1/',
    'http://169.253.255.255/',
    'http://169.255.0.1/',
    'http://172.15.255.255/',
    'http://172.32.0.1/',
    'http://192.167.255.255/',
    'http://192.169.0.1/',
    'https://[2606:4700:4700::1111]/',
    'https://[::ffff:8.8.8.8]/',
    'https://[fe7f::1]/',
    'https://[fec0::1]/',
    'https://[fbff::1]/',
    'https://[fe00::1]/',
  ])('preserves fetching for an allowed URL %s', async (url) => {
    const curl = autoCurl(['<title>Public Page</title>']);
    const { resolver, state } = makeResolver({ curl: curl.spawnPort });
    await expect(resolver.fetchLinkTitle(url)).resolves.toBe('Public Page');
    expect(curl.controllers).toHaveLength(1);
    expect(state.windows).toHaveLength(0);
  });

  it('uses the validated normalized URL for curl and renderer fallback', async () => {
    const curl = autoCurl([]);
    const window = fakeWindow();
    window.loadShouldReject = true;
    const { resolver } = makeResolver({ curl: curl.spawnPort, createWindow: () => window.port });

    await expect(resolver.fetchLinkTitle('  HTTP://EXAMPLE.COM:80/a/../b  ')).resolves.toBe('');
    expect(curl.controllers[0].args.slice(-2)).toEqual(['--', 'http://example.com/b']);
    expect(window.loadCalls[0].url).toBe('http://example.com/b');
  });

  it('validates before consulting a cache key shared with an allowed URL', async () => {
    const curl = autoCurl(['<title>Cached Public Page</title>']);
    const { resolver } = makeResolver({ curl: curl.spawnPort });
    await expect(resolver.fetchLinkTitle('https://example.com/')).resolves.toBe(
      'Cached Public Page'
    );
    await expect(resolver.fetchLinkTitle('ftp://example.com/')).resolves.toBe('');
    await expect(resolver.fetchLinkTitle('https://user@example.com/')).resolves.toBe('');
    expect(curl.controllers).toHaveLength(1);
  });
});

// ─── Orchestration: cache, inflight, fallback gating ──────────────────────

describe('orchestration (cache, inflight dedup, fallback gating)', () => {
  it('short-circuits on a cache hit', async () => {
    const curl = autoCurl(['<title>Cached</title>']);
    const { resolver, state } = makeResolver({ curl: curl.spawnPort });

    await expect(resolver.fetchLinkTitle('https://example.com/a')).resolves.toBe('Cached');
    await expect(resolver.fetchLinkTitle('https://example.com/a')).resolves.toBe('Cached');

    expect(curl.controllers).toHaveLength(1);
    expect(state.windows).toHaveLength(0);
  });

  it('caches the final result even when it is ""', async () => {
    const { resolver, state } = makeResolver({
      createWindow: () => {
        const window = fakeWindow();
        state.windows.push(window);
        window.loadShouldReject = true;
        return window.port;
      },
    });

    await expect(resolver.fetchLinkTitle('https://example.com/void')).resolves.toBe('');
    await expect(resolver.fetchLinkTitle('https://example.com/void')).resolves.toBe('');

    expect(state.windows).toHaveLength(1);
    expect(state.sessionCreations).toBe(1);
  });

  it('dedups concurrent fetches per key (two calls → one curl run)', async () => {
    const curl = controllableCurl();
    const { resolver } = makeResolver({ curl: curl.spawnPort });

    const first = resolver.fetchLinkTitle('https://example.com/dup');
    const second = resolver.fetchLinkTitle('https://example.com/dup');
    expect(second).toBe(first);
    expect(curl.controllers).toHaveLength(1);

    curl.controllers[0].emitData('<title>Shared</title>');
    curl.controllers[0].emitClose();

    await expect(first).resolves.toBe('Shared');
    await expect(second).resolves.toBe('Shared');
    expect(curl.controllers).toHaveLength(1);
  });

  it('clears failed curl inflight state so an evicted empty result can be retried', async () => {
    const curl = controllableCurl();
    const { resolver } = makeResolver({ curl: curl.spawnPort, ready: () => false });
    const url = 'https://example.com/retry-callback';
    const failed = resolver.fetchLinkTitle(url);
    expect(resolver.fetchLinkTitle(url)).toBe(failed);
    curl.controllers[0].emitData('<title>Unread</title>');
    const concat = vi.spyOn(Buffer, 'concat').mockImplementationOnce(() => {
      throw new Error('buffer unavailable');
    });
    try {
      expect(() => curl.controllers[0].emitClose()).not.toThrow();
    } finally {
      concat.mockRestore();
    }
    await expect(failed).resolves.toBe('');

    // Empty results are cached too; evict this one before exercising inflight retry.
    for (let i = 0; i < TITLE_CACHE_LIMIT; i += 1) {
      const next = resolver.fetchLinkTitle(`https://example.com/evict-callback-${i}`);
      curl.controllers[curl.controllers.length - 1].emitData('<title>Other</title>');
      curl.controllers[curl.controllers.length - 1].emitClose();
      await next;
    }

    const retry = resolver.fetchLinkTitle(url);
    expect(retry).not.toBe(failed);
    expect(curl.controllers).toHaveLength(TITLE_CACHE_LIMIT + 2);
    curl.controllers[curl.controllers.length - 1].emitData('<title>Recovered</title>');
    curl.controllers[curl.controllers.length - 1].emitClose();
    await expect(retry).resolves.toBe('Recovered');
  });

  it('evicts the oldest cache entry at TITLE_CACHE_LIMIT', async () => {
    let spawnCount = 0;
    const { resolver } = makeResolver({
      curl: (args) => {
        spawnCount += 1;
        const url = args[args.length - 1];
        const index = /\/p(\d+)$/.exec(url)?.[1] ?? '0';
        return autoCurl([`<title>T${index}</title>`]).spawnPort(args);
      },
    });

    for (let i = 0; i < TITLE_CACHE_LIMIT; i += 1) {
      await resolver.fetchLinkTitle(`https://example.com/p${i}`);
    }
    expect(spawnCount).toBe(TITLE_CACHE_LIMIT);

    // Oldest entry still cached at the limit.
    await resolver.fetchLinkTitle('https://example.com/p0');
    expect(spawnCount).toBe(TITLE_CACHE_LIMIT);

    // One more distinct key evicts the oldest (p0).
    await resolver.fetchLinkTitle(`https://example.com/p${TITLE_CACHE_LIMIT}`);
    expect(spawnCount).toBe(TITLE_CACHE_LIMIT + 1);

    await resolver.fetchLinkTitle('https://example.com/p0');
    expect(spawnCount).toBe(TITLE_CACHE_LIMIT + 2);
  });

  it('skips the renderer tier when curl produced a usable title', async () => {
    const curl = autoCurl(['<title>Good Title</title>']);
    const { resolver, state } = makeResolver({ curl: curl.spawnPort });

    await expect(resolver.fetchLinkTitle('https://example.com/good')).resolves.toBe('Good Title');
    expect(state.windows).toHaveLength(0);
    expect(state.sessionCreations).toBe(0);
  });

  it('falls back to the renderer when the curl title matches the error regex', async () => {
    vi.useFakeTimers();
    const window = fakeWindow('Real Title');
    const curl = autoCurl(['<title>Just a moment...</title>']);
    const { resolver } = makeResolver({ curl: curl.spawnPort, createWindow: () => window.port });

    const pending = resolver.fetchLinkTitle('https://example.com/botwall');
    await vi.advanceTimersByTimeAsync(0);
    window.emitFinishLoad();
    await vi.advanceTimersByTimeAsync(RENDER_TITLE_GRACE_MS);
    await expect(pending).resolves.toBe('Real Title');
  });

  it('resolves "" without touching curl for a blank url', async () => {
    const curl = controllableCurl();
    const { resolver, state } = makeResolver({ curl: curl.spawnPort });

    await expect(resolver.fetchLinkTitle('   ')).resolves.toBe('');
    expect(curl.controllers).toHaveLength(0);
    expect(state.windows).toHaveLength(0);
  });
});

// ─── Tier 2: hidden renderer ───────────────────────────────────────────────

describe('tier-2 renderer semantics', () => {
  it('fails closed when the app is not ready (no session, no window)', async () => {
    const { resolver, state } = makeResolver({ ready: () => false });

    await expect(resolver.fetchLinkTitle('https://example.com/notready')).resolves.toBe('');
    expect(state.sessionCreations).toBe(0);
    expect(state.windows).toHaveLength(0);
  });

  it('fails closed when the session disappears between the ready check and creation', async () => {
    let readyCalls = 0;
    const { resolver, state } = makeResolver({
      ready: () => {
        readyCalls += 1;
        return readyCalls === 1;
      },
    });

    await expect(resolver.fetchLinkTitle('https://example.com/race')).resolves.toBe('');
    expect(state.sessionCreations).toBe(0);
    expect(state.windows).toHaveLength(0);
  });

  it('creates the partitioned session lazily and only once', async () => {
    vi.useFakeTimers();
    const { resolver, state } = makeResolver({
      createWindow: () => {
        const window = fakeWindow('T');
        state.windows.push(window);
        window.loadShouldReject = true;
        return window.port;
      },
    });

    await resolver.fetchLinkTitle('https://example.com/s1');
    await resolver.fetchLinkTitle('https://example.com/s2');

    expect(state.sessionCreations).toBe(1);
    expect(state.sessionPartition).toBe(LINK_TITLE_PARTITION);
  });

  it('resolves "" when the window factory throws', async () => {
    const { resolver } = makeResolver({
      createWindow: () => {
        throw new Error('window unavailable');
      },
    });

    await expect(resolver.fetchLinkTitle('https://example.com/no-window')).resolves.toBe('');
  });

  it('resolves "" when loadURL rejects', async () => {
    const window = fakeWindow('Never Shown');
    window.loadShouldReject = true;
    const { resolver } = makeResolver({ createWindow: () => window.port });

    await expect(resolver.fetchLinkTitle('https://example.com/reject')).resolves.toBe('');
    expect(window.isWindowDestroyed()).toBe(true);
  });

  it.each(['setUserAgent', 'on', 'loadURL'] as const)(
    'cleans up synchronous %s failures and releases renderer capacity',
    async (method) => {
      vi.useFakeTimers();
      const windows: FakeWindow[] = [];
      const { resolver } = makeResolver({
        createWindow: () => {
          const window = fakeWindow('Recovered');
          windows.push(window);
          if (windows.length <= RENDER_TITLE_MAX_CONCURRENT) {
            const fail = () => {
              throw new Error('window unavailable');
            };
            if (method === 'loadURL') window.port.loadURL = fail;
            else window.port.webContents[method] = fail;
          }
          return window.port;
        },
      });

      const results = [
        resolver.fetchLinkTitle('https://example.com/setup-one'),
        resolver.fetchLinkTitle('https://example.com/setup-two'),
        resolver.fetchLinkTitle('https://example.com/setup-three'),
      ];
      await vi.advanceTimersByTimeAsync(0);
      expect(windows).toHaveLength(3);
      await expect(results[0]).resolves.toBe('');
      await expect(results[1]).resolves.toBe('');
      expect(windows[0].isWindowDestroyed()).toBe(true);
      expect(windows[1].isWindowDestroyed()).toBe(true);

      windows[2].emitFinishLoad();
      await vi.advanceTimersByTimeAsync(RENDER_TITLE_GRACE_MS);
      await expect(results[2]).resolves.toBe('Recovered');
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('settles and cleans up after a title-normalization callback exception', async () => {
    vi.useFakeTimers();
    const window = fakeWindow();
    window.port.webContents.getTitle = () =>
      ({
        replace: () => {
          throw new Error('title unavailable');
        },
      }) as unknown as string;
    const { resolver } = makeResolver({ createWindow: () => window.port });
    const url = 'https://example.com/title-callback';
    const pending = resolver.fetchLinkTitle(url);
    expect(resolver.fetchLinkTitle(url)).toBe(pending);
    await vi.advanceTimersByTimeAsync(0);
    window.emitTitleUpdated();
    await vi.advanceTimersByTimeAsync(RENDER_TITLE_GRACE_MS);

    await expect(pending).resolves.toBe('');
    expect(window.isWindowDestroyed()).toBe(true);
    // Late events must not arm fresh timers after the job has finished.
    window.emitFinishLoad();
    window.emitTitleUpdated();
    expect(vi.getTimerCount()).toBe(0);
    await expect(resolver.fetchLinkTitle(url)).resolves.toBe('');
  });

  it('settles and releases renderer capacity when the app-ready callback throws', async () => {
    let calls = 0;
    const { resolver } = makeResolver({
      ready: () => {
        calls += 1;
        if (calls <= RENDER_TITLE_MAX_CONCURRENT) throw new Error('app unavailable');
        return false;
      },
    });

    await expect(
      Promise.all([
        resolver.fetchLinkTitle('https://example.com/ready-one'),
        resolver.fetchLinkTitle('https://example.com/ready-two'),
        resolver.fetchLinkTitle('https://example.com/ready-three'),
      ])
    ).resolves.toEqual(['', '', '']);
  });

  it('uses the official loadURL options and UA', async () => {
    vi.useFakeTimers();
    const window = fakeWindow('Official Opts');
    const { resolver } = makeResolver({ createWindow: () => window.port });

    const pending = resolver.fetchLinkTitle('https://example.com/opts');
    await vi.advanceTimersByTimeAsync(0);
    window.emitFinishLoad();
    await vi.advanceTimersByTimeAsync(RENDER_TITLE_GRACE_MS);
    await pending;

    expect(window.userAgentCalls).toEqual([TITLE_USER_AGENT]);
    expect(window.loadCalls).toEqual([
      {
        url: 'https://example.com/opts',
        httpReferrer: 'https://www.google.com/',
        userAgent: TITLE_USER_AGENT,
      },
    ]);
  });

  it('settles at the hard timeout with the current window title', async () => {
    vi.useFakeTimers();
    const window = fakeWindow('Hard Timer Title');
    const { resolver } = makeResolver({ createWindow: () => window.port });

    const pending = resolver.fetchLinkTitle('https://example.com/hard');
    await vi.advanceTimersByTimeAsync(RENDER_TITLE_TIMEOUT_MS - 1);
    window.setTitle('Late \n  Title');
    await vi.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toBe('Late Title');
    expect(window.isWindowDestroyed()).toBe(true);
  });

  it('settles RENDER_TITLE_GRACE_MS after page-title-updated', async () => {
    vi.useFakeTimers();
    const window = fakeWindow('Grace Title');
    const { resolver } = makeResolver({ createWindow: () => window.port });

    const pending = resolver.fetchLinkTitle('https://example.com/grace');
    await vi.advanceTimersByTimeAsync(0);
    window.emitTitleUpdated();

    await vi.advanceTimersByTimeAsync(RENDER_TITLE_GRACE_MS - 1);
    window.setTitle('Grace Title 2');
    await vi.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toBe('Grace Title 2');
  });

  it('re-arms the grace timer on did-finish-load', async () => {
    vi.useFakeTimers();
    const window = fakeWindow('Early');
    const { resolver } = makeResolver({ createWindow: () => window.port });

    const pending = resolver.fetchLinkTitle('https://example.com/rearm');
    await vi.advanceTimersByTimeAsync(0);
    window.emitTitleUpdated();
    await vi.advanceTimersByTimeAsync(400);
    window.emitFinishLoad();
    await vi.advanceTimersByTimeAsync(400);
    window.setTitle('Settled');
    await vi.advanceTimersByTimeAsync(RENDER_TITLE_GRACE_MS - 400);

    await expect(pending).resolves.toBe('Settled');
  });

  it('finishes "" on a main-frame did-fail-load and destroys the window', async () => {
    vi.useFakeTimers();
    const window = fakeWindow('Never');
    const { resolver } = makeResolver({ createWindow: () => window.port });

    const pending = resolver.fetchLinkTitle('https://example.com/fail');
    await vi.advanceTimersByTimeAsync(0);
    window.emitFailLoad(true);

    await expect(pending).resolves.toBe('');
    expect(window.isWindowDestroyed()).toBe(true);
  });

  it('ignores sub-frame did-fail-load events', async () => {
    vi.useFakeTimers();
    const window = fakeWindow('Still Fine');
    const { resolver } = makeResolver({ createWindow: () => window.port });

    const pending = resolver.fetchLinkTitle('https://example.com/subfail');
    await vi.advanceTimersByTimeAsync(0);
    window.emitFailLoad(false);
    window.emitFinishLoad();
    await vi.advanceTimersByTimeAsync(RENDER_TITLE_GRACE_MS);

    await expect(pending).resolves.toBe('Still Fine');
  });

  it('limits concurrent renderer jobs to RENDER_TITLE_MAX_CONCURRENT', async () => {
    vi.useFakeTimers();
    expect(RENDER_TITLE_MAX_CONCURRENT).toBe(2);
    const titles = ['One', 'Two', 'Three'];
    const { resolver, state } = makeResolver({
      createWindow: () => {
        const window = fakeWindow(titles[state.windows.length] ?? '');
        state.windows.push(window);
        return window.port;
      },
    });

    const results = [
      resolver.fetchLinkTitle('https://example.com/q1'),
      resolver.fetchLinkTitle('https://example.com/q2'),
      resolver.fetchLinkTitle('https://example.com/q3'),
    ];

    await vi.advanceTimersByTimeAsync(0);
    expect(state.windows).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(RENDER_TITLE_TIMEOUT_MS);
    await expect(results[0]).resolves.toBe('One');
    await expect(results[1]).resolves.toBe('Two');
    expect(state.windows).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(RENDER_TITLE_TIMEOUT_MS);
    await expect(results[2]).resolves.toBe('Three');
    expect(state.windows.every((window) => window.isWindowDestroyed())).toBe(true);
  });

  it('reads titles destroyed-safely', () => {
    expect(readLinkTitleWindowTitle(null)).toBe('');

    const window = fakeWindow('Gone');
    window.port.destroy();
    expect(readLinkTitleWindowTitle(window.port)).toBe('');

    const throwing: LinkTitleWindowPort = {
      ...window.port,
      isDestroyed: () => false,
      webContents: {
        ...window.port.webContents,
        isDestroyed: () => false,
        getTitle: () => {
          throw new Error('Object has been destroyed');
        },
      },
    };
    expect(readLinkTitleWindowTitle(throwing)).toBe('');
  });
});

// ─── Preload API shape ─────────────────────────────────────────────────────

describe('preload API (F20)', () => {
  it('exposes fetchLinkTitle as a flat invoke of link-title:fetch', async () => {
    const invoke = vi.fn().mockResolvedValue('Some Title');
    const api = createLinkTitleApi({ invoke } as never);

    await expect(api.fetchLinkTitle('https://example.com/a')).resolves.toBe('Some Title');
    expect(invoke).toHaveBeenCalledWith('link-title:fetch', 'https://example.com/a');
  });
});
