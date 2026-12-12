import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({
  executablePath: vi.fn(() => '/missing/chromium'),
  launch: vi.fn(),
  exists: vi.fn(),
  runtime: { installed: false },
  permissions: { accessibility: 'unknown', screenRecording: 'unknown' },
  connection: undefined as unknown,
}));
vi.mock('playwright', () => ({ chromium: { executablePath: h.executablePath, launch: h.launch } }));
vi.mock('node:fs', () => ({ existsSync: h.exists, readdirSync: () => [] }));
vi.mock('../../electron/modules/logger', () => ({
  loggerService: { createModuleLogger: () => ({ warn: vi.fn() }) },
}));
vi.mock('../../electron/modules/plugins/builtin-plugins', () => ({
  configuredCuaDriverRuntime: () => h.runtime,
  isCuaDriverEnabled: () => true,
}));
vi.mock('../../electron/modules/mcp', () => ({
  mcpHostService: { getTrustedCuaConnection: () => h.connection },
}));
vi.mock('../../electron/modules/computer-use/cua-driver-runtime', async (original) => ({
  ...(await original<typeof import('../../electron/modules/computer-use/cua-driver-runtime')>()),
  getCuaDriverPermissionStatus: () => h.permissions,
}));

beforeEach(() => {
  vi.resetModules();
  h.exists.mockReset();
  h.launch.mockReset();
  h.runtime = { installed: false };
  h.connection = undefined;
});

describe('browser readiness probes', () => {
  it('reports installed Playwright and missing Chromium truthfully without launching', async () => {
    const { checkBrowserReadiness } = await import('../../electron/modules/browser/readiness');
    expect(await checkBrowserReadiness()).toMatchObject({
      playwrightAvailable: true,
      chromiumAvailable: false,
      cuaDriverHealthy: false,
    });
    expect(h.launch).not.toHaveBeenCalled();
  });
  it('accepts a discovered Chromium executable but requires connected trusted CUA tools and permissions for healthy', async () => {
    h.exists.mockImplementation((path: string) => path === '/missing/chromium');
    h.runtime = { installed: true };
    h.connection = { status: 'connected', server: { tools: [{ name: 'click' }] } };
    h.permissions = { accessibility: 'granted', screenRecording: 'granted' };
    const { checkBrowserReadiness } = await import('../../electron/modules/browser/readiness');
    expect(await checkBrowserReadiness()).toMatchObject({
      playwrightAvailable: true,
      chromiumAvailable: true,
      cuaDriverHealthy: true,
    });
    h.permissions = { accessibility: 'denied', screenRecording: 'granted' };
    expect((await checkBrowserReadiness()).cuaDriverHealthy).toBe(false);
    expect(h.launch).not.toHaveBeenCalled();
  });
});
