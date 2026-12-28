import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  existsSync: vi.fn(),
  readFileSync: vi.fn(() => JSON.stringify({ oriaCore: { version: '0.20.5' } })),
  runner: vi.fn(),
  desktop: vi.fn(
    (_db: string, _python: string, _activate: (python: string, db?: string) => void) => ({
      use: (callback: () => unknown) => callback(),
      indexReady: () => Promise.resolve(true),
    })
  ),
  mcp: vi.fn(),
  service: vi.fn(),
  isPackaged: false,
}));

vi.mock('../../electron/modules/rpe-workflow/component-desktop', () => ({
  desktopComponents: mocks.desktop,
}));
vi.mock('../../electron/modules/rpe-workflow/mcp-connector', () => ({
  buildRpeMcpServerConfig: mocks.mcp,
}));
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return mocks.isPackaged;
    },
    getAppPath: () => '/apps/New-cc',
    getPath: () => '/user-data',
  },
  webContents: { fromId: vi.fn() },
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const fsMock = {
    existsSync: mocks.existsSync,
    readFileSync: mocks.readFileSync,
  };
  return { ...actual, ...fsMock, default: fsMock };
});
vi.mock('../../electron/modules/rpe-workflow/runner', () => ({
  createRpeHostCliRunner: mocks.runner,
}));
vi.mock('../../electron/modules/rpe-workflow/service', () => ({
  createRpeWorkflowService: mocks.service,
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: vi.fn() },
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEW_CC_RPE_SOURCE_ROOT', undefined);
  vi.stubEnv('NEW_CC_RPE_PYTHON', undefined);
  mocks.isPackaged = false;
  mocks.desktop.mockClear();
  mocks.existsSync.mockReset().mockReturnValue(false);
  mocks.readFileSync.mockClear();
  mocks.runner.mockReset().mockReturnValue({ runHostCommand: vi.fn() });
  mocks.service.mockReset().mockReturnValue({ dispose: vi.fn() });
});
afterEach(() => vi.unstubAllEnvs());

describe('RPE default service local discovery', () => {
  const sourceRoot = path.resolve('/apps/New-cc', '..', 'rpe-harness', 'src');

  it('discovers a sibling source checkout only when its module entry point exists', async () => {
    mocks.existsSync.mockReturnValue(true);
    const { getRpeWorkflowService } =
      await import('../../electron/modules/rpe-workflow/default-service');
    getRpeWorkflowService();
    expect(mocks.existsSync).toHaveBeenCalledWith(
      path.join(sourceRoot, 'rpe_harness', '__main__.py')
    );
    expect(mocks.runner).toHaveBeenCalledWith({
      managedDbPath: path.join('/user-data', 'rpe-workflow', 'host.sqlite'),
      sourceRoot,
    });
  });

  it('binds Host commands, MCP and recovery to one ledger at activation and rollback', async () => {
    const invalidateRuntime = vi.fn();
    mocks.service.mockReturnValue({ invalidateRuntime });
    const { getRpeWorkflowService } =
      await import('../../electron/modules/rpe-workflow/default-service');
    getRpeWorkflowService();
    const options = mocks.service.mock.calls[0][0];
    const activate = mocks.desktop.mock.calls[0][2];
    const base = options.dbPath;
    const next = path.join(path.dirname(base), 'components', 'ledger-test.sqlite');
    for (const [pythonPath, db] of [
      ['candidate', next],
      ['bundled', base],
    ]) {
      activate(pythonPath, db === base ? undefined : db);
      expect(options.dbPath).toBe(db);
      expect(mocks.runner).toHaveBeenLastCalledWith({
        pythonPath,
        sourceRoot: null,
        managedDbPath: db,
      });
      const original = ['show', 'id', '--db', base];
      await options.runner.runHostCommand(original);
      expect(mocks.runner.mock.results.at(-1)?.value.runHostCommand).toHaveBeenCalledWith(
        ['show', 'id', '--db', db],
        undefined
      );
      expect(original[3]).toBe(base);
      await options.buildMcpConfig({ dbPath: base });
      expect(mocks.mcp).toHaveBeenLastCalledWith({ pythonPath, sourceRoot: null, dbPath: db });
    }
    expect(invalidateRuntime).toHaveBeenCalledTimes(2);
  });

  it('uses bundled Python when no provisioned sibling exists', async () => {
    const { getRpeWorkflowService } =
      await import('../../electron/modules/rpe-workflow/default-service');
    getRpeWorkflowService();
    expect(mocks.runner).toHaveBeenCalledWith({
      managedDbPath: path.join('/user-data', 'rpe-workflow', 'host.sqlite'),
      pythonPath: expect.stringContaining(path.join('/apps/New-cc', 'runtime', 'python')),
      sourceRoot: null,
    });
  });

  it.each(['/configured/rpe/src', ''])(
    'preserves an explicitly set source root (%j) without local discovery',
    async (sourceRootOverride) => {
      vi.stubEnv('NEW_CC_RPE_SOURCE_ROOT', sourceRootOverride);
      mocks.existsSync.mockReturnValue(true);
      const { getRpeWorkflowService } =
        await import('../../electron/modules/rpe-workflow/default-service');
      getRpeWorkflowService();
      expect(mocks.existsSync).not.toHaveBeenCalled();
      expect(mocks.runner).toHaveBeenCalledWith({
        managedDbPath: path.join('/user-data', 'rpe-workflow', 'host.sqlite'),
      });
    }
  );

  it('reads the packaged engine manifest and skips sibling discovery', async () => {
    mocks.isPackaged = true;
    vi.stubEnv('NEW_CC_RPE_SOURCE_ROOT', '/untrusted/src');
    vi.stubEnv('NEW_CC_RPE_PYTHON', '/untrusted/python');
    const prevResourcesPath = (process as { resourcesPath?: string }).resourcesPath;
    Object.defineProperty(process, 'resourcesPath', { value: '/resources', configurable: true });
    try {
      mocks.existsSync.mockReturnValue(true);
      const { getRpeWorkflowService } =
        await import('../../electron/modules/rpe-workflow/default-service');
      getRpeWorkflowService();
      expect(mocks.service.mock.calls[0][0].statePath).toBe(
        path.join('/user-data', 'rpe-workflow', 'state-v1.json')
      );
      await expect(mocks.service.mock.calls[0][0].indexReady).resolves.toBe(true);
      expect(mocks.readFileSync).toHaveBeenCalledWith(
        path.join('/resources', 'oria-engine', 'engine-manifest.json'),
        'utf8'
      );
      expect(mocks.existsSync).not.toHaveBeenCalledWith(
        path.join(sourceRoot, 'rpe_harness', '__main__.py')
      );
      expect(mocks.runner).toHaveBeenCalledWith({
        managedDbPath: path.join('/user-data', 'rpe-workflow', 'host.sqlite'),
        sourceRoot: null,
        pythonPath: path.join(
          '/resources',
          'oria-engine',
          'python',
          process.platform === 'win32' ? 'oria-engine.exe' : 'bin/oria-engine'
        ),
      });
    } finally {
      Object.defineProperty(process, 'resourcesPath', {
        value: prevResourcesPath,
        configurable: true,
      });
    }
  });
});
