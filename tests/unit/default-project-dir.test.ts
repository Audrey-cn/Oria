import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  // Replaced per-test in the IPC suites' beforeEach before registration.
  userDataDir: '/tmp/default-project-dir-uninitialized',
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return harness.userDataDir;
      if (name === 'home') return '/fake-home';
      throw new Error(`unexpected getPath(${name})`);
    }),
    isPackaged: false,
  },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ─── Fakes ────────────────────────────────────────────────────────────────

function fakeEnv(
  options: {
    home?: string;
    env?: Record<string, string>;
    cwd?: string;
    packaged?: boolean;
  } = {}
) {
  return {
    homeDir: vi.fn(() => options.home ?? '/fake-home'),
    env: vi.fn((name: string) => options.env?.[name]),
    processCwd: vi.fn(() => options.cwd ?? '/fake-cwd'),
    isPackaged: vi.fn(() => options.packaged ?? false),
  };
}

function fakeFs(options: { existing?: string[]; mkdirError?: Error } = {}) {
  const existing = new Set(options.existing ?? []);
  const mkdirCalls: string[] = [];
  return {
    mkdirCalls,
    existing,
    port: {
      directoryExists: (dir: string) => existing.has(dir),
      mkdirRecursive: (dir: string) => {
        mkdirCalls.push(dir);
        if (options.mkdirError) throw options.mkdirError;
        existing.add(dir);
      },
    },
  };
}

function fakeStore(initial: string | null = null) {
  let content = initial;
  const writes: string[] = [];
  return {
    get content() {
      return content;
    },
    writes,
    port: {
      readText: () => content,
      writeAtomic: (json: string) => {
        writes.push(json);
        content = json;
      },
    },
  };
}

function fakeDialog(result: { canceled?: boolean; filePaths?: string[] } = {}) {
  const calls: Array<{ title: string; properties: string[]; defaultPath: string }> = [];
  return {
    calls,
    port: {
      showOpenDialog: async (options: {
        title: string;
        properties: string[];
        defaultPath: string;
      }) => {
        calls.push(options);
        return { canceled: result.canceled ?? false, filePaths: result.filePaths ?? [] };
      },
    },
  };
}

async function registerWithPorts(ports: {
  store?: ReturnType<typeof fakeStore>['port'] | null;
  fs?: ReturnType<typeof fakeFs>['port'] | null;
  dialog?: ReturnType<typeof fakeDialog>['port'] | null;
  env?: ReturnType<typeof fakeEnv> | null;
}) {
  const { registerDefaultProjectDirIpc, setDefaultProjectDirPortsForTesting } =
    await import('@electron/modules/default-project-dir/ipc');
  setDefaultProjectDirPortsForTesting({
    store: ports.store,
    fs: ports.fs,
    dialog: ports.dialog,
    env: ports.env,
  });
  registerDefaultProjectDirIpc();
}

// ─── 1. Pure read validation matrix ───────────────────────────────────────

describe('default-project-dir read validation (official readDefaultProjectDir)', () => {
  const exists = (dirs: string[]) => (dir: string) => dirs.includes(dir);

  it('returns the resolved dir when the persisted dir exists', async () => {
    const { parsePersistedProjectDir } = await import('@electron/modules/default-project-dir');

    const json = JSON.stringify({ dir: '/projects/mine' });
    expect(parsePersistedProjectDir(json, exists(['/projects/mine']))).toBe('/projects/mine');
  });

  it('resolves a relative persisted dir against the process cwd', async () => {
    const { parsePersistedProjectDir } = await import('@electron/modules/default-project-dir');

    const json = JSON.stringify({ dir: 'relative/dir' });
    const resolved = path.resolve('relative/dir');
    expect(parsePersistedProjectDir(json, exists([resolved]))).toBe(resolved);
  });

  it('returns null when the persisted dir does not exist on disk', async () => {
    const { parsePersistedProjectDir } = await import('@electron/modules/default-project-dir');

    const json = JSON.stringify({ dir: '/vanished/dir' });
    expect(parsePersistedProjectDir(json, exists([]))).toBeNull();
  });

  it('returns null for malformed JSON', async () => {
    const { parsePersistedProjectDir } = await import('@electron/modules/default-project-dir');

    expect(parsePersistedProjectDir('{not-json', exists([]))).toBeNull();
  });

  it('returns null for an empty-string dir', async () => {
    const { parsePersistedProjectDir } = await import('@electron/modules/default-project-dir');

    expect(parsePersistedProjectDir(JSON.stringify({ dir: '' }), exists([]))).toBeNull();
    expect(parsePersistedProjectDir(JSON.stringify({ dir: '   ' }), exists([]))).toBeNull();
  });

  it('returns null for the cleared payload {}', async () => {
    const { parsePersistedProjectDir } = await import('@electron/modules/default-project-dir');

    expect(parsePersistedProjectDir('{}', exists([]))).toBeNull();
  });

  it('returns null for a missing file and non-object payloads', async () => {
    const { parsePersistedProjectDir } = await import('@electron/modules/default-project-dir');

    expect(parsePersistedProjectDir(null, exists([]))).toBeNull();
    expect(parsePersistedProjectDir('"str"', exists([]))).toBeNull();
    expect(parsePersistedProjectDir('42', exists([]))).toBeNull();
    expect(parsePersistedProjectDir(JSON.stringify({ dir: 7 }), exists([]))).toBeNull();
  });
});

// ─── 2. Pure set normalization + write shape ──────────────────────────────

describe('default-project-dir set normalization (official set handler)', () => {
  it('trims a non-empty string', async () => {
    const { normalizeProjectDirInput } = await import('@electron/modules/default-project-dir');

    expect(normalizeProjectDirInput('  /projects/mine  ')).toBe('/projects/mine');
    expect(normalizeProjectDirInput('/a')).toBe('/a');
  });

  it('clears on non-string, empty, and whitespace input', async () => {
    const { normalizeProjectDirInput } = await import('@electron/modules/default-project-dir');

    expect(normalizeProjectDirInput('')).toBeNull();
    expect(normalizeProjectDirInput('   ')).toBeNull();
    expect(normalizeProjectDirInput(null)).toBeNull();
    expect(normalizeProjectDirInput(undefined)).toBeNull();
    expect(normalizeProjectDirInput(42)).toBeNull();
    expect(normalizeProjectDirInput({})).toBeNull();
  });

  it('serializes the official payloads', async () => {
    const { serializeProjectDir } = await import('@electron/modules/default-project-dir');

    expect(serializeProjectDir('/a/b')).toBe(JSON.stringify({ dir: '/a/b' }, null, 2));
    expect(serializeProjectDir(null)).toBe(JSON.stringify({}, null, 2));
  });
});

// ─── 3. Effective-cwd chain (resolveOriaCoreCwd adaptation) ─────────────────

describe('default-project-dir effective cwd chain', () => {
  it('prefers the persisted default dir when it exists', async () => {
    const { resolveEffectiveCwd } = await import('@electron/modules/default-project-dir');

    const env = fakeEnv({ home: '/fake-home', cwd: '/fake-cwd' });
    const result = resolveEffectiveCwd('/projects/mine', env, (dir) =>
      ['/projects/mine', '/fake-cwd', '/fake-home'].includes(dir)
    );
    expect(result).toBe('/projects/mine');
  });

  it('falls back to the ORIA_CORE_DESKTOP_CWD env hint, then dev cwd, then home', async () => {
    const { resolveEffectiveCwd } = await import('@electron/modules/default-project-dir');

    const existing = ['/env-hint', '/fake-cwd', '/fake-home'];
    const exists = (dir: string) => existing.includes(dir);

    const withHint = fakeEnv({
      home: '/fake-home',
      cwd: '/fake-cwd',
      env: { ORIA_CORE_DESKTOP_CWD: '/env-hint' },
    });
    expect(resolveEffectiveCwd(null, withHint, exists)).toBe('/env-hint');

    const withoutHint = fakeEnv({ home: '/fake-home', cwd: '/fake-cwd' });
    expect(resolveEffectiveCwd(null, withoutHint, exists)).toBe('/fake-cwd');

    const nothingExists = fakeEnv({ home: '/fake-home', cwd: '/fake-cwd' });
    expect(resolveEffectiveCwd(null, nothingExists, () => false)).toBe('/fake-home');
  });

  it('skips a persisted dir that vanished on disk', async () => {
    const { resolveEffectiveCwd } = await import('@electron/modules/default-project-dir');

    const env = fakeEnv({ home: '/fake-home', cwd: '/fake-cwd' });
    const result = resolveEffectiveCwd('/vanished', env, (dir) => dir === '/fake-home');
    expect(result).toBe('/fake-home');
  });

  it('ignores INIT_CWD and process.cwd() in packaged builds', async () => {
    const { resolveEffectiveCwd } = await import('@electron/modules/default-project-dir');

    const env = fakeEnv({
      home: '/fake-home',
      cwd: '/fake-cwd',
      packaged: true,
      env: { INIT_CWD: '/init-cwd' },
    });
    // /init-cwd and /fake-cwd "exist" but must be skipped when packaged.
    const result = resolveEffectiveCwd(null, env, (dir) =>
      ['/init-cwd', '/fake-cwd', '/fake-home'].includes(dir)
    );
    expect(result).toBe('/fake-home');
  });

  it('honors INIT_CWD in dev builds before process.cwd()', async () => {
    const { resolveEffectiveCwd } = await import('@electron/modules/default-project-dir');

    const env = fakeEnv({
      home: '/fake-home',
      cwd: '/fake-cwd',
      env: { INIT_CWD: '/init-cwd' },
    });
    const result = resolveEffectiveCwd(null, env, (dir) =>
      ['/init-cwd', '/fake-cwd', '/fake-home'].includes(dir)
    );
    expect(result).toBe('/init-cwd');
  });
});

// ─── 4. IPC handlers over fake ports ──────────────────────────────────────

describe('default-project-dir IPC handlers', () => {
  beforeEach(() => {
    harness.handlers.clear();
  });

  afterEach(async () => {
    const { resetDefaultProjectDirIpcForTesting } =
      await import('@electron/modules/default-project-dir/ipc');
    resetDefaultProjectDirIpcForTesting();
    harness.handlers.clear();
  });

  it('registers exactly the trio invoke channels', async () => {
    await registerWithPorts({
      store: fakeStore().port,
      fs: fakeFs().port,
      dialog: fakeDialog().port,
      env: fakeEnv(),
    });

    expect([...harness.handlers.keys()]).toEqual([
      'settings:defaultProjectDir:get',
      'settings:defaultProjectDir:set',
      'settings:defaultProjectDir:pick',
    ]);
  });

  it('get returns the official shape with dir/defaultLabel/resolvedCwd', async () => {
    const store = fakeStore(JSON.stringify({ dir: '/projects/mine' }));
    const fsPort = fakeFs({ existing: ['/projects/mine', '/fake-home'] });
    await registerWithPorts({
      store: store.port,
      fs: fsPort.port,
      dialog: fakeDialog().port,
      env: fakeEnv({ home: '/fake-home', packaged: true }),
    });

    const result = (await harness.handlers.get('settings:defaultProjectDir:get')!({})) as {
      dir: string | null;
      defaultLabel: string;
      resolvedCwd: string;
    };
    expect(result).toEqual({
      dir: '/projects/mine',
      defaultLabel: '/fake-home',
      resolvedCwd: '/projects/mine',
    });
  });

  it('get reports null dir and the chain fallback when nothing is persisted', async () => {
    const fsPort = fakeFs({ existing: ['/fake-home'] });
    await registerWithPorts({
      store: fakeStore(null).port,
      fs: fsPort.port,
      dialog: fakeDialog().port,
      env: fakeEnv({ home: '/fake-home', packaged: true }),
    });

    const result = (await harness.handlers.get('settings:defaultProjectDir:get')!({})) as {
      dir: string | null;
      resolvedCwd: string;
    };
    expect(result.dir).toBeNull();
    expect(result.resolvedCwd).toBe('/fake-home');
  });

  it('set trims, creates the directory, and persists the resolved path', async () => {
    const store = fakeStore(null);
    const fsPort = fakeFs({});
    await registerWithPorts({
      store: store.port,
      fs: fsPort.port,
      dialog: fakeDialog().port,
      env: fakeEnv({ packaged: true }),
    });

    const result = (await harness.handlers.get('settings:defaultProjectDir:set')!(
      {},
      '  /projects/new  '
    )) as { ok: boolean; dir?: string | null; error?: string };

    expect(result).toEqual({ ok: true, dir: '/projects/new' });
    expect(fsPort.mkdirCalls).toEqual(['/projects/new']);
    expect(JSON.parse(store.content as string)).toEqual({
      dir: path.resolve('/projects/new'),
    });
  });

  it('set clears on non-string and empty input ({} payload, dir null, no mkdir)', async () => {
    const store = fakeStore(JSON.stringify({ dir: '/old' }));
    const fsPort = fakeFs({ existing: ['/old'] });
    await registerWithPorts({
      store: store.port,
      fs: fsPort.port,
      dialog: fakeDialog().port,
      env: fakeEnv({ packaged: true }),
    });
    const set = harness.handlers.get('settings:defaultProjectDir:set')!;

    expect(await set({}, 42)).toEqual({ ok: true, dir: null });
    expect(await set({}, '   ')).toEqual({ ok: true, dir: null });
    expect(await set({}, null)).toEqual({ ok: true, dir: null });
    expect(fsPort.mkdirCalls).toEqual([]);
    expect(store.content).toBe(JSON.stringify({}, null, 2));
  });

  it.each(['/new', null])('does not acknowledge a failed atomic write of %s', async (dir) => {
    const store = fakeStore(JSON.stringify({ dir: '/old' }));
    store.port.writeAtomic = () => {
      throw new Error('EIO /private/path');
    };
    await registerWithPorts({
      store: store.port,
      fs: fakeFs({ existing: ['/old'] }).port,
      env: fakeEnv(),
    });
    const result = await harness.handlers.get('settings:defaultProjectDir:set')!({}, dir);
    expect(result).toMatchObject({ ok: false, error: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain('/private/path');
    expect(await harness.handlers.get('settings:defaultProjectDir:get')!({})).toMatchObject({
      dir: '/old',
    });
  });

  it('rejects both setting and clearing when storage is absent', async () => {
    const fs = fakeFs();
    await registerWithPorts({ store: null, fs: fs.port, env: fakeEnv() });
    for (const dir of [null, '/new'])
      expect(await harness.handlers.get('settings:defaultProjectDir:set')!({}, dir)).toMatchObject({
        ok: false,
      });
    expect(fs.mkdirCalls).toEqual([]);
  });

  it('reports a temporarily unavailable setting separately from the effective folder', async () => {
    const store = fakeStore(JSON.stringify({ dir: '/removed' }));
    await registerWithPorts({
      store: store.port,
      fs: fakeFs({ existing: ['/fake-home'] }).port,
      env: fakeEnv({ home: '/fake-home', packaged: true }),
    });
    expect(await harness.handlers.get('settings:defaultProjectDir:get')!({})).toMatchObject({
      dir: null,
      unavailableDir: '/removed',
      resolvedCwd: '/fake-home',
    });
    expect(store.writes).toEqual([]);
  });

  it('set returns the official error wording on mkdir failure and does not persist', async () => {
    const store = fakeStore(JSON.stringify({ dir: '/old' }));
    const fsPort = fakeFs({ existing: ['/old'], mkdirError: new Error('permission denied') });
    await registerWithPorts({
      store: store.port,
      fs: fsPort.port,
      dialog: fakeDialog().port,
      env: fakeEnv({ packaged: true }),
    });

    const result = (await harness.handlers.get('settings:defaultProjectDir:set')!(
      {},
      '/blocked/dir'
    )) as { ok: boolean; error?: string };

    expect(result).toEqual({ ok: false, error: 'Could not create directory: permission denied' });
    expect(store.content).toBe(JSON.stringify({ dir: '/old' }));
  });

  it('pick reports canceled and selected outcomes', async () => {
    const canceledDialog = fakeDialog({ canceled: true });
    await registerWithPorts({
      store: fakeStore(null).port,
      fs: fakeFs().port,
      dialog: canceledDialog.port,
      env: fakeEnv({ home: '/fake-home', packaged: true }),
    });
    expect(await harness.handlers.get('settings:defaultProjectDir:pick')!({})).toEqual({
      canceled: true,
      dir: null,
    });

    harness.handlers.clear();
    const selectedDialog = fakeDialog({ filePaths: ['/picked/dir'] });
    await registerWithPorts({
      store: fakeStore(null).port,
      fs: fakeFs().port,
      dialog: selectedDialog.port,
      env: fakeEnv({ home: '/fake-home', packaged: true }),
    });
    expect(await harness.handlers.get('settings:defaultProjectDir:pick')!({})).toEqual({
      canceled: false,
      dir: '/picked/dir',
    });

    // An empty selection (no paths) counts as canceled, like the official.
    harness.handlers.clear();
    const emptyDialog = fakeDialog({ canceled: false, filePaths: [] });
    await registerWithPorts({
      store: fakeStore(null).port,
      fs: fakeFs().port,
      dialog: emptyDialog.port,
      env: fakeEnv({ home: '/fake-home', packaged: true }),
    });
    expect(await harness.handlers.get('settings:defaultProjectDir:pick')!({})).toEqual({
      canceled: true,
      dir: null,
    });
  });

  it('pick seeds the dialog at the persisted dir else home with official options', async () => {
    const withPersisted = fakeDialog({ canceled: true });
    await registerWithPorts({
      store: fakeStore(JSON.stringify({ dir: '/projects/mine' })).port,
      fs: fakeFs({ existing: ['/projects/mine', '/fake-home'] }).port,
      dialog: withPersisted.port,
      env: fakeEnv({ home: '/fake-home', packaged: true }),
    });
    await harness.handlers.get('settings:defaultProjectDir:pick')!({});
    expect(withPersisted.calls).toEqual([
      {
        title: 'Choose default project directory',
        properties: ['openDirectory', 'createDirectory'],
        defaultPath: '/projects/mine',
      },
    ]);

    harness.handlers.clear();
    const withoutPersisted = fakeDialog({ canceled: true });
    await registerWithPorts({
      store: fakeStore(null).port,
      fs: fakeFs({ existing: ['/fake-home'] }).port,
      dialog: withoutPersisted.port,
      env: fakeEnv({ home: '/fake-home', packaged: true }),
    });
    await harness.handlers.get('settings:defaultProjectDir:pick')!({});
    expect(withoutPersisted.calls[0].defaultPath).toBe('/fake-home');
  });
});

// ─── 5. Real temp-dir persistence round trip (F6/F10 style) ───────────────

describe('default-project-dir userData persistence round trip', () => {
  const tempDirs: string[] = [];
  let userDataDir = '';
  let homeDir = '';

  beforeEach(async () => {
    harness.handlers.clear();
    userDataDir = makeTempDir('default-project-dir-userdata-');
    homeDir = makeTempDir('default-project-dir-home-');
    tempDirs.push(userDataDir, homeDir);
    harness.userDataDir = userDataDir;

    const { resetDefaultProjectDirIpcForTesting, registerDefaultProjectDirIpc } =
      await import('@electron/modules/default-project-dir/ipc');
    resetDefaultProjectDirIpcForTesting();
    // Real store + real fs over the temp userData dir; only the env port is
    // faked (packaged, so the chain never consults the real process.cwd()).
    registerDefaultProjectDirIpc();
    const { setDefaultProjectDirPortsForTesting } =
      await import('@electron/modules/default-project-dir/ipc');
    setDefaultProjectDirPortsForTesting({
      env: fakeEnv({ home: homeDir, packaged: true }),
    });
  });

  afterEach(async () => {
    const { resetDefaultProjectDirIpcForTesting } =
      await import('@electron/modules/default-project-dir/ipc');
    resetDefaultProjectDirIpcForTesting();
    harness.handlers.clear();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const configPath = () => path.join(userDataDir, 'project-dir.json');
  const get = async () =>
    (await harness.handlers.get('settings:defaultProjectDir:get')!({})) as {
      dir: string | null;
      defaultLabel: string;
      resolvedCwd: string;
    };
  const set = async (dir: unknown) =>
    (await harness.handlers.get('settings:defaultProjectDir:set')!({}, dir)) as
      { ok: true; dir: string | null } | { ok: false; error: string };

  it('persists a created directory and reads it back resolved', async () => {
    const target = path.join(userDataDir, 'projects', 'new-thing');

    expect(await set(`  ${target}  `)).toEqual({ ok: true, dir: target });

    const persisted = JSON.parse(fs.readFileSync(configPath(), 'utf8')) as { dir: string };
    expect(persisted.dir).toBe(target);
    expect(fs.statSync(target).isDirectory()).toBe(true);

    const snapshot = await get();
    expect(snapshot).toEqual({ dir: target, defaultLabel: homeDir, resolvedCwd: target });
  });

  it('clears the preference with the {} payload', async () => {
    const target = path.join(userDataDir, 'projects');
    await set(target);
    expect(await set(null)).toEqual({ ok: true, dir: null });

    expect(JSON.parse(fs.readFileSync(configPath(), 'utf8'))).toEqual({});
    expect((await get()).dir).toBeNull();
    expect((await get()).resolvedCwd).toBe(homeDir);
  });

  it('treats a malformed file and a vanished directory as no preference', async () => {
    const target = path.join(userDataDir, 'projects');
    await set(target);

    fs.writeFileSync(configPath(), '{corrupted', 'utf8');
    expect((await get()).dir).toBeNull();

    await set(target);
    fs.rmSync(target, { recursive: true, force: true });
    expect((await get()).dir).toBeNull();
  });

  it('distinguishes a read failure from a missing preference and recovers on refresh', async () => {
    fs.mkdirSync(configPath());
    await expect(get()).rejects.toThrow('Could not read project directory preference');
    fs.rmdirSync(configPath());
    expect((await get()).dir).toBeNull();
  });

  it('returns the official error envelope when mkdir genuinely fails', async () => {
    const blockingFile = path.join(userDataDir, 'blocking-file');
    fs.writeFileSync(blockingFile, 'not a directory', 'utf8');

    const result = await set(path.join(blockingFile, 'sub'));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.startsWith('Could not create directory: ')).toBe(true);
    }
    // Nothing was persisted over the previous state.
    expect(fs.existsSync(configPath())).toBe(false);
  });
});

// ─── 6. Preload surface ───────────────────────────────────────────────────

describe('default-project-dir preload surface', () => {
  it('exposes the official trio names with exact channels and args', async () => {
    const { createModelSettingsApi } = await import('@electron/preload-api/model-settings');

    const invoke = vi.fn().mockResolvedValue({});
    const api = createModelSettingsApi({ invoke } as never);

    expect(typeof api.getDefaultProjectDir).toBe('function');
    expect(typeof api.setDefaultProjectDir).toBe('function');
    expect(typeof api.pickDefaultProjectDir).toBe('function');

    await api.getDefaultProjectDir!();
    await api.setDefaultProjectDir!('/projects/mine');
    await api.pickDefaultProjectDir!();

    expect(invoke.mock.calls).toEqual([
      ['settings:defaultProjectDir:get'],
      ['settings:defaultProjectDir:set', '/projects/mine'],
      ['settings:defaultProjectDir:pick'],
    ]);
  });
});
