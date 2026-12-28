import { describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTerminalApi } from '@electron/preload-api/terminal';
import { INVOKE_CHANNELS } from '@electron/shared/ipc-channels';

describe('terminal preload bridge', () => {
  it('does not expose unscoped persisted terminal recovery records', () => {
    const ipcRenderer = {
      invoke: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    const api = createTerminalApi(ipcRenderer as never);

    expect(api).not.toHaveProperty('listPersisted');
  });

  it('forwards the task session id without a renderer-controlled cwd', async () => {
    const invoke = vi.fn(async () => ({ sessionId: 'pty-1' }));
    const ipcRenderer = {
      invoke,
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    const api = createTerminalApi(ipcRenderer as never);

    await api.create({ sessionId: 'task-1', name: 'Task terminal', cols: 120, rows: 42 });

    expect(invoke).toHaveBeenCalledWith('terminal:create', {
      sessionId: 'task-1',
      name: 'Task terminal',
      cols: 120,
      rows: 42,
    });
  });

  it('reconnects one task through one strict request object', async () => {
    const invoke = vi.fn(async () => ({ sessions: [] }));
    const ipcRenderer = {
      invoke,
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    const api = createTerminalApi(ipcRenderer as never) as ReturnType<typeof createTerminalApi> & {
      reconnect?: (request: { taskSessionId: string }) => Promise<{ sessions: unknown[] }>;
    };

    expect(api.reconnect).toBeTypeOf('function');
    await expect(api.reconnect?.({ taskSessionId: 'task-1' })).resolves.toEqual({ sessions: [] });
    expect(invoke).toHaveBeenCalledWith('terminal:reconnect', {
      taskSessionId: 'task-1',
    });
    expect(api).not.toHaveProperty('listPersisted');
  });

  it('routes project create and reconnect through Hermes runtime channels', async () => {
    const invoke = vi.fn(async () => ({ sessions: [] }));
    const ipcRenderer = {
      invoke,
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    const api = createTerminalApi(ipcRenderer as never);
    const project = { id: 'project-1', path: '/forged', profile: null, isAuto: true };

    await api.createProject({ project, name: 'Project terminal', cols: 120, rows: 42 });
    await api.reconnectProject({ project });

    expect(invoke).toHaveBeenNthCalledWith(1, 'oria-engine:create-project-terminal', {
      project,
      name: 'Project terminal',
      cols: 120,
      rows: 42,
    });
    expect(invoke).toHaveBeenNthCalledWith(2, 'oria-engine:reconnect-project-terminal', {
      project,
    });
  });

  it('typechecks project methods on the formal Electron terminal API', async () => {
    const root = process.cwd();
    const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
    const fixtureDir = await mkdtemp(path.join(tmpdir(), 'oria-terminal-typecheck-'));
    const configPath = path.join(fixtureDir, 'tsconfig.json');
    try {
      await writeFile(
        path.join(fixtureDir, 'contract.ts'),
        [
          "declare const api: NonNullable<ElectronAPI['terminal']>;",
          'const project: PublicTerminalProjectRef = {',
          "  id: 'p1', path: '/repo', profile: null, isAuto: false,",
          '};',
          "void api.createProject({ project, name: 'Project terminal' });",
          'void api.reconnectProject({ project });',
          '// @ts-expect-error A project reference is required for reconnect.',
          'void api.reconnectProject({});',
          '// @ts-expect-error A session ID cannot stand in for a project.',
          "void api.createProject({ project: 'session-id' });",
        ].join('\n')
      );
      // Test the declared API. The renderer implementation is already checked by
      // npm run typecheck and must not be compiled again inside a Vitest worker.
      await writeFile(
        configPath,
        JSON.stringify({
          extends: path.join(root, 'tsconfig.renderer.json'),
          compilerOptions: { composite: false, noEmit: true, tsBuildInfoFile: null },
          // TypeScript's glob matcher needs forward slashes even on Windows.
          include: [path.join(root, 'src/**/*.d.ts').split(path.sep).join('/'), './contract.ts'],
        })
      );
      const result = spawnSync(process.execPath, [tsc, '-p', configPath, '--pretty', 'false'], {
        cwd: root,
        encoding: 'utf8',
      });
      if (result.error) throw result.error;
      expect(result.status, result.stdout + result.stderr).toBe(0);
    } finally {
      await rm(fixtureDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('registers reconnect in the central invoke-channel contract', () => {
    expect(INVOKE_CHANNELS['terminal:reconnect']).toEqual({
      type: 'invoke',
      preloadParamCount: 1,
    });
  });

  it('registers project terminal channels in the central invoke-channel contract', () => {
    expect(INVOKE_CHANNELS['oria-engine:create-project-terminal']).toEqual({
      type: 'invoke',
      preloadParamCount: 1,
    });
    expect(INVOKE_CHANNELS['oria-engine:reconnect-project-terminal']).toEqual({
      type: 'invoke',
      preloadParamCount: 1,
    });
  });

  it('forwards PTY resize dimensions over the registered channel', async () => {
    const invoke = vi.fn(async () => ({ ok: true }));
    const ipcRenderer = {
      invoke,
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    const api = createTerminalApi(ipcRenderer as never) as ReturnType<typeof createTerminalApi> & {
      resize?: (sessionId: string, cols: number, rows: number) => Promise<{ ok: boolean }>;
    };

    expect(api.resize).toBeTypeOf('function');
    await expect(api.resize?.('pty-1', 120, 42)).resolves.toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith('terminal:resize', {
      sessionId: 'pty-1',
      cols: 120,
      rows: 42,
    });
  });
});
