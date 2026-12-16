import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  newContext: vi.fn(),
  launch: vi.fn(),
  files: new Map<string, string>(),
  fetch: vi.fn(),
  logInfo: vi.fn(),
}));

vi.mock('playwright', () => ({
  chromium: { executablePath: () => '/pw/chromium', launch: h.launch },
}));
vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }));
vi.mock('node:os', () => ({
  platform: () => 'darwin',
  arch: () => 'arm64',
  homedir: () => '/home/test',
}));
vi.mock('node:net', () => ({
  connect: () => {
    const socket = {
      setTimeout: () => undefined,
      once: (event: string, cb: () => void) => event === 'error' && setTimeout(cb, 0),
      destroy: () => undefined,
    };
    return socket;
  },
}));
vi.mock('node:fs', () => ({
  existsSync: (file: string) => h.files.has(file) || file === '/pw/chromium',
  readFileSync: (file: string) => h.files.get(file) ?? '',
  readdirSync: () => [],
  statSync: () => ({ isFile: () => true, size: 42 }),
}));
vi.mock('../../electron/modules/logger', () => ({
  loggerService: {
    createModuleLogger: () => ({ warn: vi.fn(), info: h.logInfo, error: vi.fn() }),
  },
}));

const chromeFile = '/home/test/Library/Application Support/Google/Chrome/DevToolsActivePort';

beforeEach(() => {
  vi.resetModules();
  h.files.clear();
  h.logInfo.mockReset();
  h.fetch.mockReset().mockRejectedValue(new Error('ECONNREFUSED'));
  vi.stubGlobal('fetch', h.fetch);
  const page = {
    context: () => ({ newCDPSession: async () => ({ send: async () => undefined, on: vi.fn() }) }),
    on: vi.fn(),
  };
  h.newContext.mockReset().mockResolvedValue({
    newPage: async () => page,
    newCDPSession: async () => ({ send: async () => undefined, on: vi.fn() }),
  });
  h.launch.mockReset().mockResolvedValue({
    newContext: h.newContext,
    version: () => '147.0',
    close: async () => undefined,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('playwright fallback fingerprint', () => {
  it('does not override the Chromium user agent', async () => {
    const { CDPClient } = await import('../../electron/modules/browser/CDPClient');
    const client = new CDPClient({
      headless: true,
      policy: { tier: 'playwright-fallback', allowPlaywrightAutoDownload: false },
    });
    await client.connect();
    expect(h.newContext).toHaveBeenCalledOnce();
    expect(h.newContext.mock.calls[0][0]).not.toHaveProperty('userAgent');
    expect(client.getRouting().tier).toBe('playwright-fallback');
  });
});

describe('system CDP discovery diagnostics', () => {
  it('returns a structured reason and the chrome://inspect hint when nothing is found', async () => {
    const { diagnoseSystemCdp, discoverSystemCdpEndpoint } =
      await import('../../electron/modules/browser/policy');
    const result = await diagnoseSystemCdp();
    expect(result).toMatchObject({ endpoint: null, reason: 'no-discovery-file' });
    expect(result.hint).toContain('chrome://inspect/#remote-debugging');
    expect(result.hint).toContain('144');
    expect(await discoverSystemCdpEndpoint()).toBeNull();
  });

  it('distinguishes a stale DevToolsActivePort from a missing one', async () => {
    h.files.set(chromeFile, '54321\n/devtools/browser/abc-123\n');
    const { diagnoseSystemCdp } = await import('../../electron/modules/browser/policy');
    expect(await diagnoseSystemCdp()).toMatchObject({
      endpoint: null,
      reason: 'endpoint-unreachable',
    });
  });

  it('accepts an advertised port that answers /json/version', async () => {
    h.files.set(chromeFile, '54321\n/devtools/browser/abc-123\n');
    h.fetch.mockImplementation(async (url: string) => {
      if (!url.includes(':54321/')) throw new Error('ECONNREFUSED');
      return {
        ok: true,
        json: async () => ({ Browser: 'Chrome/147', webSocketDebuggerUrl: 'ws://x' }),
      };
    });
    const { diagnoseSystemCdp } = await import('../../electron/modules/browser/policy');
    expect(await diagnoseSystemCdp()).toEqual({
      endpoint: 'http://127.0.0.1:54321',
      source: 'devtools-active-port',
    });
  });
});

describe('system CDP endpoint env', () => {
  it('prefers ORIA_SYSTEM_CDP_ENDPOINT and still reads the legacy NEW_CC name', async () => {
    const { resolveBrowserPolicy } = await import('../../electron/modules/browser/policy');
    vi.stubEnv('NEW_CC_SYSTEM_CDP_ENDPOINT', 'http://127.0.0.1:1111');
    expect(resolveBrowserPolicy().systemCdpEndpoint).toBe('http://127.0.0.1:1111');
    vi.stubEnv('ORIA_SYSTEM_CDP_ENDPOINT', 'http://127.0.0.1:2222');
    expect(resolveBrowserPolicy().systemCdpEndpoint).toBe('http://127.0.0.1:2222');
    expect(resolveBrowserPolicy({ systemCdpEndpoint: 'http://127.0.0.1:3333' })).toMatchObject({
      systemCdpEndpoint: 'http://127.0.0.1:3333',
    });
  });
});

describe('tier fallthrough reporting', () => {
  it('logs why builtin and system-cdp were skipped and exposes it via routing and readiness', async () => {
    const { CDPClient } = await import('../../electron/modules/browser/CDPClient');
    const client = new CDPClient({
      headless: true,
      policy: { tier: 'builtin', allowPlaywrightAutoDownload: true },
      resolveBuiltinTarget: async () => null,
      explainBuiltinTarget: async () => 'no focused Oria window (app in background)',
    });
    await client.connect();
    const routing = client.getRouting();
    expect(routing.tier).toBe('playwright-fallback');
    expect(routing.fallthroughReasons).toEqual([
      'builtin: no focused Oria window (app in background)',
      expect.stringMatching(/^system-cdp: no-discovery-file\. .*chrome:\/\/inspect/),
    ]);
    expect(h.logInfo).toHaveBeenCalledWith('Browser tier fell through', {
      tier: 'builtin',
      reason: 'no focused Oria window (app in background)',
    });
    const { checkBrowserReadiness } = await import('../../electron/modules/browser/readiness');
    const readiness = await checkBrowserReadiness(routing);
    expect(readiness.activeTier).toBe('playwright-fallback');
    expect(readiness.systemCdp).toMatchObject({ available: false, reason: 'no-discovery-file' });
    expect(readiness.summary).toContain('chrome://inspect/#remote-debugging');
    expect(readiness.summary).toContain('Skipped: builtin: no focused Oria window');
  });

  it('explains missing built-in target without a focused window', async () => {
    vi.doMock('electron', () => ({
      default: { BrowserWindow: { getFocusedWindow: () => null } },
      app: { getAppPath: () => process.cwd() },
    }));
    vi.doMock('../../electron/modules/window-registry', () => ({ windowRegistryService: {} }));
    const { explainBuiltinTargetUnavailable } =
      await import('../../electron/modules/browser/builtin-target');
    expect(await explainBuiltinTargetUnavailable()).toMatch(/no focused Oria window/);
  });
});
