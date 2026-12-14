import * as upgrades from '../../electron/modules/oria-engine/instance-upgrade';
import { prepareOriaCoreUpgrade } from '../../electron/modules/oria-engine/instance-upgrade';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readCrashReports,
  resolveCrashForensicsPath,
} from '../../electron/modules/oria-engine/crash-forensics';
import { OriaCoreInstanceImport } from '../../electron/modules/oria-engine/instance-import';
import {
  resolveOriaCoreInstance,
  type OriaCoreInstance,
} from '../../electron/modules/oria-engine/instance';

import {
  createOriaCoreRuntimeComposition,
  getOriaCoreInitializationApi,
} from '../../electron/app/agent-runtime-composition';
import {
  createFailureDiagnosticsRecorder,
  type D7FailureDiagnosticsRecorder,
} from './helpers/d7-failure-diagnostics';
import { resolveHostRuntimePython } from './helpers/oria-core-host-python';

const compositionMocks = vi.hoisted(() => ({
  manifest: {
    oriaCore: { version: 'composition-version', commit: 'composition-commit' },
  },
  readManifest: vi.fn(async () => ({
    oriaCore: { version: 'composition-version', commit: 'composition-commit' },
  })),
  supervisorInput: undefined as unknown,
  supervisor: undefined as unknown,
}));

vi.mock('../../electron/modules/oria-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../electron/modules/oria-engine')>();
  class CapturingSupervisor extends actual.OriaCoreRuntimeSupervisor {
    constructor(input: ConstructorParameters<typeof actual.OriaCoreRuntimeSupervisor>[0]) {
      compositionMocks.supervisorInput = input;
      super(input);
      compositionMocks.supervisor = this;
    }
  }
  return {
    ...actual,
    OriaCoreRuntimeSupervisor: CapturingSupervisor,
    readOriaCoreRuntimeManifest: compositionMocks.readManifest,
  };
});

const tempDirs: string[] = [];
let d7Diagnostics: D7FailureDiagnosticsRecorder;

// Host dev runtime for the current platform, used by cases that run real Python.
const { hostPythonExecutable, hostRuntimeAvailable } = resolveHostRuntimePython();

beforeEach(() => {
  d7Diagnostics = createFailureDiagnosticsRecorder({ getRoots: () => tempDirs });
  d7Diagnostics.registerVitestHooks();
});

afterEach(async () => {
  const recorder = d7Diagnostics;
  const pending = tempDirs.splice(0);
  await recorder.cleanupRoots(pending, { recursive: true });
});

describe('Hermes runtime composition', () => {
  afterEach(() => {
    compositionMocks.supervisorInput = undefined;
    compositionMocks.readManifest.mockClear();
  });

  it('blocks all startup until the persisted first-run choice, then starts the fake gateway', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-composition-first-run-'));
    tempDirs.push(root);
    await mkdir(path.join(root, 'runtime/oria-engine'), { recursive: true });
    const service = await createOriaCoreRuntimeComposition({
      userDataPath: path.join(root, 'userData'),
      appPath: root,
      resourcesPath: root,
      isPackaged: false,
      platform: 'linux',
      arch: 'x64',
      env: { HOME: root, NEW_CC_E2E: '1', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
    });
    try {
      const api = getOriaCoreInitializationApi(service)!;
      expect(await api.status()).toMatchObject({ initialized: false });
      expect((await service.initialize()).state).toBe('stopped');
      await expect(service.listSessions()).rejects.toThrow('ORIA_CORE_INITIALIZATION_REQUIRED');
      expect(await api.initialize({ mode: 'fresh' })).toMatchObject({ ok: true });
      expect(await api.status()).toMatchObject({ initialized: true });
      expect(service.getStatus(), JSON.stringify(service.getStatus())).toMatchObject({
        state: 'ready',
      });
      const session = await service.createSession(7, { workspaceKind: 'projectless' });
      await expect(
        service.submitPrompt(7, { sessionId: session.sessionId, text: 'First message' })
      ).resolves.toMatchObject({ accepted: true });
    } finally {
      await service.shutdown();
    }
  });

  it.skipIf(!hostRuntimeAvailable).each([32, 999])(
    'checks schema %i before deferring the warm-start worker',
    async (version) => {
      const root = await mkdtemp(path.join(tmpdir(), 'oria-warm-start-'));
      tempDirs.push(root);
      const instance = resolveOriaCoreInstance({ userDataPath: path.join(root, 'userData') });
      const paths = {
        pythonExecutable: hostPythonExecutable!,
        sourceRoot: path.resolve('runtime/oria-engine'),
      };
      await new OriaCoreInstanceImport(instance, { paths, environment: { HOME: root } }).initialize(
        'fresh'
      );
      const backup = await prepareOriaCoreUpgrade(
        instance,
        { paths },
        {
          ...compositionMocks.manifest.oriaCore,
          appVersion: '1.0.0',
        }
      );
      const seeded = spawnSync(
        paths.pythonExecutable,
        [
          '-I',
          '-B',
          '-c',
          [
            'import os, sys',
            'sys.path.insert(0, sys.argv[1])',
            'os.environ["ORIA_CORE_HOME"] = sys.argv[2]',
            'from oria_core_state import SessionDB',
            'from pathlib import Path',
            'db = SessionDB(Path(sys.argv[2]) / "state.db")',
            'db._conn.execute("UPDATE schema_version SET version=?", (int(sys.argv[3]),))',
            'db.close()',
          ].join('\n'),
          paths.sourceRoot,
          instance.home,
          String(version),
        ],
        { encoding: 'utf8' }
      );
      expect(seeded.status, seeded.stderr).toBe(0);
      const worker = vi.spyOn(upgrades, 'prepareOriaCoreUpgrade');
      let ready!: () => void;
      const windowReady = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const service = await createOriaCoreRuntimeComposition({
        userDataPath: instance.userDataPath,
        appPath: process.cwd(),
        resourcesPath: process.cwd(),
        isPackaged: false,
        env: { HOME: root, NEW_CC_E2E: '1' },
        windowReady,
      });
      try {
        const api = getOriaCoreInitializationApi(service)!;
        if (version === 999) {
          expect(service.getStatus().failure?.code).toBe('DOWNGRADE_BLOCKED');
          expect(worker).toHaveBeenCalled();
          return;
        }
        expect((await api.status()).backups).toEqual([]);
        expect(worker).not.toHaveBeenCalled();
        ready();
        await windowReady;
        expect(await api.status('launch')).toEqual({
          initialized: true,
          busy: false,
          sourceAvailable: expect.any(Boolean),
        });
        expect((await api.status()).backups).toEqual(backup.backups);
        expect(worker).toHaveBeenCalledTimes(1);
        expect(worker.mock.calls[0].slice(3)).toEqual([undefined, true]);
      } finally {
        worker.mockRestore();
        await service.shutdown();
      }
    }
  );

  it.each([
    'canonical only',
    'legacy only',
    'both compatibility markers',
    'legacy initialization',
    'named profile',
    'linked config',
    'invalid tick socket',
  ])('checks warm startup eligibility with %s', async (fixture) => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-warm-eligibility-'));
    tempDirs.push(root);
    const instance = resolveOriaCoreInstance({ userDataPath: path.join(root, 'userData') });
    await mkdir(instance.home, { recursive: true });
    const file = (name: string) => path.join(instance.home, name);
    const record = JSON.stringify({
      protocol: 1,
      ...compositionMocks.manifest.oriaCore,
      appVersion: '1.0.0',
      schema: 32,
      ftsStorageVersion: 3,
    });
    if (fixture !== 'legacy only') await writeFile(file('.oria-compatibility.json'), record);
    if (fixture === 'legacy only' || fixture === 'both compatibility markers')
      await writeFile(file('.newcc-compatibility.json'), record);
    if (fixture === 'legacy initialization')
      await writeFile(
        file('.newcc-initialized.json'),
        JSON.stringify({ formatVersion: 1, mode: 'fresh', transactionId: randomUUID() })
      );
    if (fixture === 'named profile') await mkdir(file('profiles/research'), { recursive: true });
    if (fixture === 'linked config') {
      await writeFile(path.join(root, 'external-config'), 'fixture');
      await link(path.join(root, 'external-config'), file('config.yaml'));
    }
    if (fixture === 'invalid tick socket') {
      await mkdir(file('state'));
      await writeFile(file('state/gateway.loop-tick.42.sock'), '');
    }
    const worker = vi
      .spyOn(upgrades, 'prepareOriaCoreUpgrade')
      .mockResolvedValue({ formatVersion: 1, backups: [] });
    try {
      const service = await createOriaCoreRuntimeComposition({
        userDataPath: instance.userDataPath,
        appPath: process.cwd(),
        resourcesPath: process.cwd(),
        isPackaged: false,
        env: { HOME: root, NEW_CC_E2E: '1' },
        windowReady: new Promise<void>(() => {}),
      });
      try {
        expect(worker).toHaveBeenCalledTimes(fixture === 'canonical only' ? 0 : 1);
      } finally {
        await service.shutdown();
      }
    } finally {
      worker.mockRestore();
    }
  });

  it.each([
    [
      'UNSAFE_PATH',
      'Unsafe instance path: profiles/work files/config.yaml',
      'Unsafe instance path: profiles/work files/config.yaml',
    ],
    ['UNSAFE_PATH', 'Unsafe instance path: /var/private/config.yaml', 'UNSAFE_PATH'],
    ['UNSAFE_PATH', 'Unsafe instance path: ../other/config.yaml', 'UNSAFE_PATH'],
    [
      'UNSAFE_PATH',
      'Unsafe instance path: state/sk-abcdefghijklmnop1234',
      'Unsafe instance path: state/sk-[REDACTED]',
    ],
    ['UNSAFE_PATH', 'Unsafe instance path: .env\npassword=hidden', 'UNSAFE_PATH'],
    ['INVALID_DATABASE', 'password=hidden', 'INVALID_DATABASE'],
    ['untrusted/secret', 'password=hidden', 'IMPORT_FAILED'],
  ])('logs controlled %s diagnostics for the repair gate', async (code, message, detail) => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-upgrade-diagnostic-'));
    tempDirs.push(root);
    const instance = resolveOriaCoreInstance({ userDataPath: path.join(root, 'userData') });
    await mkdir(instance.home, { recursive: true });
    await writeFile(path.join(instance.home, '.newcc-compatibility.json'), '{}');
    const worker = vi
      .spyOn(upgrades, 'prepareOriaCoreUpgrade')
      .mockRejectedValueOnce(Object.assign(new Error(message), { code }))
      .mockResolvedValue({ formatVersion: 1, backups: [] });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const service = await createOriaCoreRuntimeComposition({
        userDataPath: instance.userDataPath,
        appPath: process.cwd(),
        resourcesPath: process.cwd(),
        isPackaged: false,
        env: { HOME: root, NEW_CC_E2E: '1' },
      });
      try {
        expect(log).toHaveBeenCalledWith('[Oria Core] Instance upgrade check failed:', {
          code: code === 'untrusted/secret' ? 'IMPORT_FAILED' : code,
          detail,
        });
        const status = service.getStatus();
        expect(status).toMatchObject({ state: 'invalid', failure: { code: 'RECOVERY_REQUIRED' } });
        expect(status.failure?.message).not.toContain(message);
      } finally {
        await service.shutdown();
      }
    } finally {
      log.mockRestore();
      worker.mockRestore();
    }
  });

  it.skipIf(!hostRuntimeAvailable)(
    'carries the rejected relative entry from the offline worker to the main log',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'oria-worker-diagnostic-'));
      tempDirs.push(root);
      const instance = resolveOriaCoreInstance({ userDataPath: path.join(root, 'userData') });
      await mkdir(instance.home, { recursive: true });
      await writeFile(
        path.join(instance.home, '.oria-compatibility.json'),
        JSON.stringify({
          protocol: 1,
          ...compositionMocks.manifest.oriaCore,
          appVersion: '1.0.0',
          schema: 32,
          ftsStorageVersion: 3,
        })
      );
      await writeFile(path.join(root, 'external-config'), 'private config contents');
      await link(path.join(root, 'external-config'), path.join(instance.home, 'config.yaml'));
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const service = await createOriaCoreRuntimeComposition({
          userDataPath: instance.userDataPath,
          appPath: process.cwd(),
          resourcesPath: process.cwd(),
          isPackaged: false,
          env: { HOME: root, NEW_CC_E2E: '1' },
        });
        try {
          expect(log).toHaveBeenCalledWith('[Oria Core] Instance upgrade check failed:', {
            code: 'UNSAFE_PATH',
            detail: 'Unsafe instance path: config.yaml',
          });
          expect(service.getStatus()).toMatchObject({
            state: 'invalid',
            failure: { code: 'RECOVERY_REQUIRED' },
          });
        } finally {
          await service.shutdown();
        }
      } finally {
        log.mockRestore();
      }
    }
  );

  // Keep filesystem locking real; delay only the first lock holder so the race is reproducible.
  async function createFirstRunRaceFixture() {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-composition-status-race-'));
    tempDirs.push(root);
    await mkdir(path.join(root, 'runtime/oria-engine'), { recursive: true });
    const userDataPath = path.join(root, 'userData');
    const service = await createOriaCoreRuntimeComposition({
      userDataPath,
      appPath: root,
      resourcesPath: root,
      isPackaged: false,
      platform: 'linux',
      arch: 'x64',
      env: { HOME: root, NEW_CC_E2E: '1' },
    });
    // These tests exercise initialization and locks without starting a gateway child.
    vi.spyOn(service, 'initialize').mockResolvedValue(service.getStatus());
    return { service, api: getOriaCoreInitializationApi(service)!, userDataPath };
  }

  async function holdNextStatusLock() {
    let acquired!: () => void;
    const ready = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    let releaseRead!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const original = OriaCoreInstanceImport.prototype.lock;
    const lock = vi
      .spyOn(OriaCoreInstanceImport.prototype, 'lock')
      .mockImplementationOnce(async function () {
        const release = await original.call(this);
        acquired();
        await held;
        return release;
      });
    return { ready, releaseRead, lock };
  }

  it('waits for an in-flight status read before fresh initialization', async () => {
    const { service, api } = await createFirstRunRaceFixture();
    const { ready, releaseRead, lock } = await holdNextStatusLock();
    const reading = api.status();
    await ready;
    const initializing = api.initialize({ mode: 'fresh' });
    try {
      expect(await api.status()).toMatchObject({ initialized: false, busy: true });
      // Give the competing maintenance operation a chance to reach the real lock.
      await new Promise((resolve) => setTimeout(resolve, 100));
      releaseRead();
      const [, result] = await Promise.all([reading, initializing]);
      expect(result).toMatchObject({ ok: true });
      expect(await api.status()).toMatchObject({ initialized: true, busy: false });
    } finally {
      releaseRead();
      await Promise.allSettled([reading, initializing]);
      lock.mockRestore();
      await service.shutdown();
    }
  });

  it('broadcasts distinct start and completion maintenance status before initialize resolves (R10B-D03)', async () => {
    const { service, api } = await createFirstRunRaceFixture();
    // Ordered markers: the two maintenance broadcasts bracket the importer's
    // work, so "start" and "completion" are distinguishable without sleeps.
    const events: string[] = [];
    const busySamples: Promise<boolean>[] = [];
    const importerInitialize = OriaCoreInstanceImport.prototype.initialize;
    const bracket = vi
      .spyOn(OriaCoreInstanceImport.prototype, 'initialize')
      .mockImplementation(async function (
        this: OriaCoreInstanceImport,
        ...args: Parameters<typeof importerInitialize>
      ) {
        events.push('import:enter');
        try {
          return await importerInitialize.apply(this, args);
        } finally {
          events.push('import:exit');
        }
      });
    const unsubscribe = service.onStatus(() => {
      events.push('broadcast');
      // The product's shape (what the stopped banner reads): status.busy =
      // importer busy || maintaining. The status body runs synchronously up to
      // its instance listing, so each sample reflects the broadcast moment's
      // maintaining flag: set at the start broadcast, cleared at completion.
      busySamples.push(api.status().then((snapshot) => snapshot.busy ?? false));
    });
    let eventsAtResolve = 0;
    try {
      const result = await api.initialize({ mode: 'fresh' }).then((value) => {
        // Snapshot taken the instant initialize settles: anything observed
        // later cannot count as "before the promise resolved".
        eventsAtResolve = events.length;
        return value;
      });
      expect(result).toMatchObject({ ok: true });
      expect(await api.status()).toMatchObject({ initialized: true, busy: false });

      const broadcasts = events.flatMap((event, index) => (event === 'broadcast' ? [index] : []));
      // DISTINCT start and completion broadcasts — not just "something fired".
      expect(broadcasts.length).toBeGreaterThanOrEqual(2);
      const start = broadcasts[0]!;
      const completion = broadcasts[broadcasts.length - 1]!;
      // Start: pushed synchronously at setMaintaining(true), before the work.
      expect(start).toBeLessThan(events.indexOf('import:enter'));
      // Completion: pushed at setMaintaining(false), after the maintenance work.
      expect(completion).toBeGreaterThan(events.lastIndexOf('import:exit'));
      // …and already observed BEFORE the initialize() promise resolved.
      expect(completion).toBeLessThan(eventsAtResolve);

      // Maintaining/busy in the product's shape: set at the start broadcast,
      // cleared at the completion broadcast.
      const samples = await Promise.all(busySamples);
      expect(samples).toHaveLength(broadcasts.length);
      expect(samples[0]).toBe(true);
      expect(samples[samples.length - 1]).toBe(false);
    } finally {
      unsubscribe();
      bracket.mockRestore();
      await service.shutdown();
    }
  });

  it('shares concurrent first-run status reads without reporting local lock contention', async () => {
    const { service, api } = await createFirstRunRaceFixture();
    const { ready, releaseRead, lock } = await holdNextStatusLock();
    const first = api.status();
    await ready;
    const others = [api.status(), api.status()];
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      releaseRead();
      for (const status of await Promise.all([first, ...others])) {
        expect(status).toMatchObject({ initialized: false, busy: false });
      }
    } finally {
      releaseRead();
      await Promise.allSettled([first, ...others]);
      lock.mockRestore();
      await service.shutdown();
    }
  });

  it('still refuses fresh initialization when an external maintenance lock exists', async () => {
    const { service, api, userDataPath } = await createFirstRunRaceFixture();
    const instance = resolveOriaCoreInstance({ userDataPath });
    const lockPath = path.join(instance.controlDir, 'maintenance.lock');
    // A live PID in the on-disk lock exercises external-owner detection, not the local active set.
    await writeFile(lockPath, JSON.stringify({ pid: process.pid, token: 'external-owner' }));
    try {
      expect(await api.status()).toMatchObject({ initialized: false, busy: true });
      expect(await api.initialize({ mode: 'fresh' })).toMatchObject({ ok: false });
      expect(JSON.parse(await readFile(lockPath, 'utf8'))).toEqual({
        pid: process.pid,
        token: 'external-owner',
      });
    } finally {
      await rm(lockPath);
      await service.shutdown();
    }
  });

  it('setBackupPinned is BUSY while initialize is in flight and succeeds after it', async () => {
    const { service, api } = await createFirstRunRaceFixture();
    let releaseInitialize!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseInitialize = resolve;
    });
    const initialize = vi
      .spyOn(OriaCoreInstanceImport.prototype, 'initialize')
      .mockImplementation(async () => {
        await gate;
        return { copiedFiles: 0, archivedFiles: 0, omittedCategories: [] } as never;
      });
    const initializing = api.initialize({ mode: 'fresh' });
    try {
      // The maintaining gate is set before initialize's first await: pinning is BUSY.
      await expect(
        api.setBackupPinned({ backupId: '12345678-1234-4123-8123-123456789abc', pinned: true })
      ).resolves.toEqual({ ok: false, code: 'BUSY' });
      releaseInitialize();
      await expect(initializing).resolves.toMatchObject({ ok: true });
    } finally {
      releaseInitialize();
      await Promise.allSettled([initializing]);
      initialize.mockRestore();
      await service.shutdown();
    }
  });

  it('cancel with no import in progress is an idempotent no-op', async () => {
    const { service, api } = await createFirstRunRaceFixture();
    try {
      await expect(api.cancel()).resolves.toEqual({ ok: true, cancelled: false });
      await expect(api.cancel()).resolves.toEqual({ ok: true, cancelled: false });
    } finally {
      await service.shutdown();
    }
  });

  it('cancel aborts the in-flight import signal and reports CANCELLED', async () => {
    const { service, api } = await createFirstRunRaceFixture();
    let seenSignal: AbortSignal | undefined;
    let releaseInitialize!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseInitialize = resolve;
    });
    const initialize = vi
      .spyOn(OriaCoreInstanceImport.prototype, 'initialize')
      .mockImplementation(async (...args: unknown[]) => {
        const options = args[2] as { signal?: AbortSignal } | undefined;
        seenSignal = options?.signal;
        await gate;
        if (options?.signal?.aborted) {
          const cancelled = new Error('CANCELLED') as Error & { code: string };
          cancelled.code = 'CANCELLED';
          throw cancelled;
        }
        return { copiedFiles: 0, archivedFiles: 0, omittedCategories: [] } as never;
      });
    const initializing = api.initialize({ mode: 'fresh' });
    try {
      await vi.waitFor(() => expect(seenSignal).toBeDefined());
      await expect(api.cancel()).resolves.toEqual({ ok: true, cancelled: true });
      expect(seenSignal?.aborted).toBe(true);
      releaseInitialize();
      const result = (await initializing) as {
        ok: boolean;
        code?: string;
        diagnostic?: { reason?: string };
      };
      expect(result).toMatchObject({ ok: false, code: 'IMPORT_FAILED' });
      expect(result.diagnostic?.reason).toBe('CANCELLED');
      // Nothing is left to cancel once the run settles.
      await expect(api.cancel()).resolves.toEqual({ ok: true, cancelled: false });
    } finally {
      releaseInitialize();
      await Promise.allSettled([initializing]);
      initialize.mockRestore();
      await service.shutdown();
    }
  });

  it('a finished import report returns while the post-import gateway start hangs', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-composition-import-report-'));
    tempDirs.push(root);
    await mkdir(path.join(root, 'runtime/oria-engine'), { recursive: true });
    const sourceHome = path.join(root, 'import-source');
    await mkdir(sourceHome, { recursive: true });
    await writeFile(path.join(sourceHome, 'config.yaml'), 'model: imported');
    const service = await createOriaCoreRuntimeComposition({
      userDataPath: path.join(root, 'userData'),
      appPath: root,
      resourcesPath: root,
      isPackaged: false,
      platform: process.platform,
      arch: process.arch,
      env: { HOME: root, NEW_CC_E2E: '1' },
    });
    const api = getOriaCoreInitializationApi(service)!;
    // Hermetic import: no python fixture is needed to prove the report path.
    const imported = vi.spyOn(OriaCoreInstanceImport.prototype, 'initialize').mockResolvedValue({
      copiedFiles: 2,
      archivedFiles: 1,
      keptConflicts: 0,
      omittedCategories: [],
    } as never);
    const importerStatus = vi
      .spyOn(OriaCoreInstanceImport.prototype, 'status')
      .mockResolvedValue({ initialized: true, busy: false, sourceAvailable: true } as never);
    let startCalls = 0;
    let releaseStart!: () => void;
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const start = vi.spyOn(service, 'initialize').mockImplementation(async () => {
      startCalls += 1;
      // A gateway/hub start slower than any 60s startup timeout must not hold
      // the finished import's report hostage.
      await startGate;
      return service.getStatus();
    });
    try {
      const result = await api.initialize({ mode: 'import', sourceHome, reimport: true });
      // Resolved without waiting for the (still hanging) post-import start.
      expect(result).toMatchObject({
        ok: true,
        report: { copiedFiles: 2, archivedFiles: 1, keptConflicts: 0 },
      });
      expect(startCalls).toBe(1);
    } finally {
      // Shutdown drains the background start before stopping children.
      releaseStart();
      await service.shutdown();
      start.mockRestore();
      imported.mockRestore();
      importerStatus.mockRestore();
    }
    expect(startCalls).toBe(1);
  });

  it('setBackupPinned reports LOCK_FAILED explicitly when the maintenance lock is held', async () => {
    const { service, api, userDataPath } = await createFirstRunRaceFixture();
    const instance = resolveOriaCoreInstance({ userDataPath });
    const lockPath = path.join(instance.controlDir, 'maintenance.lock');
    await writeFile(lockPath, JSON.stringify({ pid: process.pid, token: 'external-owner' }));
    try {
      await expect(
        api.setBackupPinned({ backupId: '12345678-1234-4123-8123-123456789abc', pinned: true })
      ).resolves.toEqual({ ok: false, code: 'LOCK_FAILED' });
      // Never silent, never stuck: the gate is released and the lock stays external.
      await expect(
        api.setBackupPinned({ backupId: '12345678-1234-4123-8123-123456789abc', pinned: false })
      ).resolves.toEqual({ ok: false, code: 'LOCK_FAILED' });
      expect(JSON.parse(await readFile(lockPath, 'utf8'))).toEqual({
        pid: process.pid,
        token: 'external-owner',
      });
    } finally {
      await rm(lockPath);
      await service.shutdown();
    }
  });

  it.skipIf(!hostRuntimeAvailable)(
    'setBackupPinned flips a real snapshot and refreshes status backups with bytes',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'newcc-composition-pin-'));
      tempDirs.push(root);
      const userDataPath = path.join(root, 'userData');
      const instance = resolveOriaCoreInstance({ userDataPath });
      await mkdir(instance.home, { recursive: true });
      await mkdir(instance.backupDir, { recursive: true });
      const backupId = '12345678-1234-4123-8123-123456789abc';
      const snapshot = path.join(instance.backupDir, 'upgrade-' + backupId);
      await mkdir(snapshot, { recursive: true });
      await writeFile(path.join(snapshot, 'payload'), Buffer.alloc(100, 1));
      await writeFile(
        path.join(snapshot, '.oria-backup.json'),
        JSON.stringify({
          formatVersion: 1,
          id: backupId,
          createdAt: 10_000,
          schema: 32,
          pinned: false,
          files: { payload: 'x'.repeat(64) },
        })
      );
      const service = await createOriaCoreRuntimeComposition({
        userDataPath,
        appPath: path.resolve('.'),
        resourcesPath: path.resolve('.'),
        isPackaged: false,
        platform: process.platform,
        arch: process.arch,
        env: { HOME: root, NEW_CC_E2E: '1', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
      });
      try {
        const api = getOriaCoreInitializationApi(service)!;
        await expect(api.setBackupPinned({ backupId, pinned: true })).resolves.toEqual({
          ok: true,
        });
        const refreshed = await api.status();
        expect(refreshed.backups).toHaveLength(1);
        expect(refreshed.backups![0]).toMatchObject({ id: backupId, pinned: true });
        expect(typeof refreshed.backups![0].bytes).toBe('number');
        // The runtime keeps running; only the metadata flag changed.
        expect(service.getStatus().state).not.toBe('invalid');
        await expect(
          api.setBackupPinned({
            backupId: '99999999-9999-4999-8999-999999999999',
            pinned: true,
          })
        ).resolves.toEqual({ ok: false, code: 'NOT_FOUND' });
      } finally {
        await service.shutdown();
      }
    }
  );

  it.skipIf(!hostRuntimeAvailable)(
    'switches a real recovered home under maintenance, blocks calls until restart, and can switch back',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'newcc-composition-switch-'));
      tempDirs.push(root);
      const userDataPath = path.join(root, 'userData');
      const instance = resolveOriaCoreInstance({ userDataPath });
      const paths = {
        pythonExecutable: hostPythonExecutable!,
        sourceRoot: path.resolve('runtime/oria-engine'),
      };
      const options = { paths, environment: { HOME: root } };
      await new OriaCoreInstanceImport(instance, options).initialize('fresh');
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: snapshot');
      const backup = await prepareOriaCoreUpgrade(instance, options, {
        version: 'composition-version',
        commit: 'composition-commit',
        appVersion: '1.0.0',
      });
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: latest');
      const input = {
        userDataPath,
        appPath: path.resolve('.'),
        resourcesPath: path.resolve('.'),
        isPackaged: false,
        platform: process.platform,
        arch: process.arch,
        env: { HOME: root, NEW_CC_E2E: '1', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
      };
      let recoveredHome = '';
      const service = await createOriaCoreRuntimeComposition(input);
      try {
        await service.initialize();
        const api = getOriaCoreInitializationApi(service)!;
        expect(
          await api.initialize({ mode: 'restore', backupId: backup.backups[0].id })
        ).toMatchObject({ ok: true });
        const restored = await api.status();
        const id = restored.recoveredName!.slice('oria-core-recovered-'.length);
        recoveredHome = path.join(userDataPath, restored.recoveredName!);
        expect(await api.initialize({ mode: 'switch', instanceId: id })).toEqual({
          ok: true,
          restartRequired: true,
        });
        expect(await api.status()).toMatchObject({ restartRequired: true });
        await expect(service.listSessions()).rejects.toThrow('ORIA_CORE_INITIALIZATION_REQUIRED');
        expect(await readFile(path.join(instance.home, 'config.yaml'), 'utf8')).toBe(
          'model: latest'
        );
      } finally {
        await service.shutdown();
      }
      // Simulate a crash between upgrade's two renames on the selected recovery home.
      const transaction = randomUUID();
      await rename(recoveredHome, path.join(userDataPath, `.hermes-before-${transaction}`));
      await writeFile(
        path.join(instance.controlDir, 'upgrade-journal.json'),
        JSON.stringify({ id: transaction, phase: 'ready' })
      );
      const restarted = await createOriaCoreRuntimeComposition(input);
      try {
        const captured = compositionMocks.supervisorInput as { instance: { home: string } };
        expect(captured.instance.home).toMatch(/oria-core-recovered-/);
        expect(await readFile(path.join(captured.instance.home, 'config.yaml'), 'utf8')).toBe(
          'model: snapshot'
        );
        await restarted.initialize();
        expect(restarted.getStatus().state).toBe('ready');
        const api = getOriaCoreInitializationApi(restarted)!;
        const original = (await api.status()).instances!.find((i) => i.original)!;
        expect(await api.initialize({ mode: 'switch', instanceId: original.id })).toMatchObject({
          ok: true,
          restartRequired: true,
        });
      } finally {
        await restarted.shutdown();
      }
      const returned = await createOriaCoreRuntimeComposition(input);
      try {
        expect(
          (compositionMocks.supervisorInput as { instance: { home: string } }).instance.home
        ).toBe(instance.home);
      } finally {
        await returned.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'rejects newer data before gateway, REST and maintenance spawns even in fake mode',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'newcc-composition-downgrade-'));
      tempDirs.push(root);
      const instance = resolveOriaCoreInstance({ userDataPath: path.join(root, 'userData') });
      const paths = {
        pythonExecutable: hostPythonExecutable!,
        sourceRoot: path.resolve('runtime/oria-engine'),
      };
      await new OriaCoreInstanceImport(instance, { paths, environment: { HOME: root } }).initialize(
        'fresh'
      );
      const backup = await prepareOriaCoreUpgrade(
        instance,
        { paths, environment: { HOME: root } },
        {
          version: 'composition-version',
          commit: 'composition-commit',
          appVersion: '1.0.0',
        }
      );
      const result = spawnSync(paths.pythonExecutable, [
        '-I',
        '-B',
        '-c',
        'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("CREATE TABLE schema_version(version INTEGER)"); c.execute("INSERT INTO schema_version VALUES(999)"); c.commit(); c.close()',
        path.join(instance.home, 'state.db'),
      ]);
      expect(result.status).toBe(0);
      // Byte assertion is the refusal-path guarantee: the DOWNGRADE_BLOCKED
      // gate restores the journal's old home without a real upgrade, so the
      // database must stay byte-identical — stronger than the post-upgrade
      // "content unchanged" invariant, which only covers real upgrades.
      const before = await readFile(path.join(instance.home, 'state.db'));
      const transaction = randomUUID();
      await rename(
        instance.home,
        path.join(instance.userDataPath, `.hermes-before-${transaction}`)
      );
      await writeFile(
        path.join(instance.controlDir, 'upgrade-journal.json'),
        JSON.stringify({ id: transaction, phase: 'ready' })
      );
      const service = await createOriaCoreRuntimeComposition({
        userDataPath: instance.userDataPath,
        appPath: process.cwd(),
        resourcesPath: process.cwd(),
        isPackaged: false,
        platform: process.platform,
        arch: process.arch,
        env: { HOME: root, NEW_CC_E2E: '1', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
      });
      try {
        expect(await getOriaCoreInitializationApi(service)!.status()).toMatchObject({
          initialized: true,
        });
        expect(service.getStatus()).toMatchObject({
          state: 'invalid',
          failure: { code: 'DOWNGRADE_BLOCKED' },
        });
        expect((await service.initialize()).state).toBe('invalid');
        const api = getOriaCoreInitializationApi(service)!;
        expect(await api.initialize({ mode: 'restore', backupId: randomUUID() })).toMatchObject({
          ok: false,
          code: 'RESTORE_FAILED',
        });
        expect(service.getStatus().failure?.code).toBe('DOWNGRADE_BLOCKED');
        // The failed restore records its stop reason without touching the
        // compat gate — and starting must not bring up the invalid home.
        expect(service.getStatus().stopReason).toBe('restore-failed');
        const compatMessage = service.getStatus().failure?.message;
        expect(await api.startGateway()).toEqual({
          ok: false,
          code: 'COMPATIBILITY',
          error: compatMessage,
        });
        expect(service.getStatus().failure?.code).toBe('DOWNGRADE_BLOCKED');
        expect(service.getStatus().stopReason).toBe('restore-failed');
        // The invalid-stub composition never even builds spawn machinery.
        expect(compositionMocks.supervisorInput).toBeUndefined();
        expect((await api.status()).backups).toEqual(
          expect.arrayContaining([expect.objectContaining({ id: backup.backups[0]!.id })])
        );
        expect(await api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id })).toEqual({
          ok: true,
        });
        // A successful follow-up restore clears the failed-restore marker but
        // the downgrade gate (F-8) is preserved.
        expect(service.getStatus().stopReason).toBeUndefined();
        expect(service.getStatus().failure?.code).toBe('DOWNGRADE_BLOCKED');

        await expect(service.listSessions()).rejects.toThrow('ORIA_CORE_INITIALIZATION_REQUIRED');
        await expect(service.listHubSkills({})).rejects.toThrow(
          'ORIA_CORE_INITIALIZATION_REQUIRED'
        );
        await expect(service.startHubOp(1, { action: 'doctor' })).rejects.toThrow(
          'ORIA_CORE_INITIALIZATION_REQUIRED'
        );
        expect(await readFile(path.join(instance.home, 'state.db'))).toEqual(before);
        expect(
          await getOriaCoreInitializationApi(service)!.initialize({ mode: 'fresh' })
        ).toMatchObject({ ok: false });
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it('does not require a bundled Python executable for the Node fake Gateway', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-core-fake-composition-'));
    tempDirs.push(root);
    await mkdir(path.join(root, 'runtime/oria-engine'), { recursive: true });
    await writeFile(
      path.join(root, 'runtime/engine-manifest.json'),
      await readFile(path.resolve('runtime/engine-manifest.json'))
    );

    await expect(
      createOriaCoreRuntimeComposition({
        userDataPath: path.join(root, 'userData'),
        appPath: root,
        resourcesPath: root,
        isPackaged: false,
        platform: 'darwin',
        arch: 'arm64',
        env: { NEW_CC_E2E: '1', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
      })
    ).resolves.toBeDefined();

    expect(compositionMocks.supervisorInput).toMatchObject({
      identity: compositionMocks.manifest.oriaCore,
    });
    expect(compositionMocks.readManifest).toHaveBeenCalledTimes(1);
  });

  it('falls back to the fake gateway on Linux dev shells without a resolved Python runtime', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-core-linux-composition-'));
    tempDirs.push(root);
    await mkdir(path.join(root, 'runtime/oria-engine'), { recursive: true });
    await writeFile(
      path.join(root, 'runtime/engine-manifest.json'),
      await readFile(path.resolve('runtime/engine-manifest.json'))
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await expect(
        createOriaCoreRuntimeComposition({
          userDataPath: path.join(root, 'userData'),
          appPath: root,
          resourcesPath: root,
          isPackaged: false,
          platform: 'linux',
          arch: 'x64',
          env: {},
        })
      ).resolves.toBeDefined();
    } finally {
      warn.mockRestore();
    }

    expect(compositionMocks.supervisorInput).toMatchObject({
      identity: compositionMocks.manifest.oriaCore,
      processFactory: expect.anything(),
    });
  });

  it.each([
    { NEW_CC_E2E: '0' },
    { NEW_CC_ORIA_CORE_REQUIRE_REAL: '1' },
    { NEW_CC_E2E: '1', NEW_CC_ORIA_CORE_REQUIRE_REAL: '1' },
  ])('refuses a fake Linux gateway when real Hermes is required: %j', async (env) => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-core-strict-composition-'));
    tempDirs.push(root);
    await mkdir(path.join(root, 'runtime/oria-engine'), { recursive: true });

    await expect(
      createOriaCoreRuntimeComposition({
        appPath: root,
        resourcesPath: root,
        isPackaged: false,
        userDataPath: path.join(root, 'user-data'),
        platform: 'linux',
        arch: 'x64',
        env,
      })
    ).rejects.toThrow(
      `Oria Core Python executable is missing or not executable: ${path.join(root, 'runtime/python/linux-x64/python/bin/python3.14')}; NEW_CC_ORIA_CORE_REQUIRE_REAL=1 / ORIA_E2E=0 forbids the fake gateway`
    );
    expect(compositionMocks.supervisorInput).toBeUndefined();
  });

  it('only probes the production gateway when the selected home has an owner marker', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-core-linux-runtime-'));
    tempDirs.push(root);
    await mkdir(path.join(root, 'runtime/oria-engine'), { recursive: true });
    await mkdir(path.join(root, 'runtime/python/linux-x64/python/bin'), { recursive: true });
    await writeFile(
      path.join(root, 'runtime/engine-manifest.json'),
      await readFile(path.resolve('runtime/engine-manifest.json'))
    );
    const pythonExecutable = path.join(root, 'runtime/python/linux-x64/python/bin/python3.14');
    await writeFile(pythonExecutable, '#!/bin/sh\n');
    await chmod(pythonExecutable, 0o755);

    const userDataPath = path.join(root, 'userData');
    const service = await createOriaCoreRuntimeComposition({
      userDataPath,
      appPath: root,
      resourcesPath: root,
      isPackaged: false,
      platform: 'linux',
      arch: 'x64',
      env: { NEW_CC_E2E: '0' },
    });

    expect(compositionMocks.supervisorInput).toMatchObject({
      identity: compositionMocks.manifest.oriaCore,
    });
    expect(compositionMocks.supervisorInput).not.toHaveProperty('processFactory');
    try {
      // Make any Python invocation fail, including an unnecessary probe.
      await rm(pythonExecutable);
      const { home } = resolveOriaCoreInstance({ userDataPath });
      await mkdir(home, { recursive: true });
      await expect(service.stopLocalDaemon!()).resolves.toBeUndefined();
      for (const name of [
        'gateway.lock',
        'gateway.sock',
        'gateway.sock.path',
        'gateway.pid',
        'gateway_state.json',
      ]) {
        const marker = path.join(home, name);
        await writeFile(marker, '');
        await expect(service.stopLocalDaemon!()).rejects.toMatchObject({ code: 'INSTANCE_BUSY' });
        await rm(marker);
      }
    } finally {
      await service.shutdown();
    }
  });

  it('fails closed when a packaged Linux runtime is missing', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-core-packaged-linux-'));
    tempDirs.push(root);
    await mkdir(path.join(root, 'oria-engine/core'), { recursive: true });
    await writeFile(
      path.join(root, 'oria-engine/engine-manifest.json'),
      await readFile(path.resolve('runtime/engine-manifest.json'))
    );
    compositionMocks.supervisorInput = undefined;

    await expect(
      createOriaCoreRuntimeComposition({
        userDataPath: path.join(root, 'userData'),
        appPath: root,
        resourcesPath: root,
        isPackaged: true,
        platform: 'linux',
        arch: 'x64',
        env: { NEW_CC_E2E: '0' },
      })
    ).rejects.toThrow();

    expect(compositionMocks.supervisorInput).toBeUndefined();
  });

  it('fails closed when a non-Linux dev runtime is missing', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-core-darwin-composition-'));
    tempDirs.push(root);
    await mkdir(path.join(root, 'runtime/oria-engine'), { recursive: true });
    await writeFile(
      path.join(root, 'runtime/engine-manifest.json'),
      await readFile(path.resolve('runtime/engine-manifest.json'))
    );

    await expect(
      createOriaCoreRuntimeComposition({
        userDataPath: path.join(root, 'userData'),
        appPath: root,
        resourcesPath: root,
        isPackaged: false,
        platform: 'darwin',
        arch: 'arm64',
        env: { NEW_CC_E2E: '0' },
      })
    ).rejects.toThrow();

    expect(compositionMocks.supervisorInput).toBeUndefined();
  });
});

/** Deterministic gateway child: the test drives ready/crash explicitly. */
class FakeGateway extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  exitCode: number | null = null;
  private exited = false;

  constructor(readonly pid: number) {
    super();
  }

  readonly stdin = {
    writable: true,
    write: vi.fn(),
    end: () => {
      this.exit(0);
    },
  };

  ready(): void {
    const frame = {
      jsonrpc: '2.0',
      method: 'event',
      params: { type: 'gateway.ready', payload: {} },
    };
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(frame)}\n`));
  }

  exit(code: number | null, signal: string | null = null): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    this.emit('exit', code, signal);
  }

  kill(signal?: string): boolean {
    this.exit(this.exitCode ?? 0, signal ?? null);
    return true;
  }
}

interface RestartRaceInternals {
  restartPending: boolean;
  forensicsTail: Promise<void>;
}

/** Backoff step injected into the race cases; every advance below is explicit. */
const BACKOFF_MS = 100;

/**
 * Replace the composition's gateway process factory with scripted children and
 * inject a fast restart ladder. `decideRestart` reads `input.restartPolicy` at
 * crash time, so the injected policy applies to the already-built supervisor.
 */
function installScriptedGateway(
  events: string[],
  restartPolicy: { maxRestarts?: number; windowMs?: number; backoffMs?: number[] } = {
    maxRestarts: 3,
    windowMs: 60_000,
    backoffMs: [BACKOFF_MS, BACKOFF_MS, BACKOFF_MS],
  }
) {
  const children: FakeGateway[] = [];
  const input = compositionMocks.supervisorInput as {
    processFactory: { spawn: () => unknown };
    restartPolicy?: { maxRestarts?: number; windowMs?: number; backoffMs?: number[] };
  };
  input.restartPolicy = restartPolicy;
  input.processFactory.spawn = () => {
    const child = new FakeGateway(5200 + children.length);
    children.push(child);
    events.push(`spawn:${children.length}`);
    // Become ready once the supervisor has attached its listeners.
    queueMicrotask(() => child.ready());
    return child;
  };
  return {
    children,
    supervisor: compositionMocks.supervisor as unknown as RestartRaceInternals,
  };
}

/** Ordered markers bracketing the maintenance critical section's importer work. */
function bracketImporter(events: string[]) {
  const initialize = OriaCoreInstanceImport.prototype.initialize;
  const status = OriaCoreInstanceImport.prototype.status;
  vi.spyOn(OriaCoreInstanceImport.prototype, 'initialize').mockImplementation(async function (
    this: OriaCoreInstanceImport,
    ...args: Parameters<typeof initialize>
  ) {
    events.push('import:enter');
    try {
      return await initialize.apply(this, args);
    } finally {
      events.push('import:exit');
    }
  });
  vi.spyOn(OriaCoreInstanceImport.prototype, 'status').mockImplementation(async function (
    this: OriaCoreInstanceImport,
    ...args: Parameters<typeof status>
  ) {
    events.push('status:enter');
    try {
      return await status.apply(this, args);
    } finally {
      events.push('status:exit');
    }
  });
}

function spawnIndices(events: string[]) {
  return events.flatMap((event, index) => (event.startsWith('spawn:') ? [index] : []));
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * Deferred barrier holding the maintenance critical section open at its first
 * `OriaCoreInstanceImport#lock()` acquisition after installation: the importer
 * step (`initialize`) for import, the upgrade prepare step for restore, and the
 * instance-selection prepare step for switch — in all three modes that lock is
 * taken strictly after `stopRuntime()` has cancelled the pending restart, so
 * the held window is exactly "inside the maintenance critical section".
 */
function holdNextMaintenanceSection() {
  const reached = deferred();
  const gate = deferred();
  const original = OriaCoreInstanceImport.prototype.lock;
  let armed = true;
  const lock = vi
    .spyOn(OriaCoreInstanceImport.prototype, 'lock')
    .mockImplementation(async function (this: OriaCoreInstanceImport) {
      if (armed) {
        armed = false;
        reached.resolve();
        await gate.promise;
      }
      return original.call(this);
    });
  return {
    entered: reached.promise,
    release: () => gate.resolve(),
    lock,
  };
}

/**
 * Deterministic concurrency tests for "a crash leaves a pending backoff
 * restart, and while waiting an import / upgrade(restore) / instance switch
 * happens": the maintenance critical section (from stopRuntime to the end of
 * the mode work) must never spawn a gateway, and the cancelled backoff restart
 * must stay cancelled.
 *
 * Determinism: fixture setup runs under real timers (real Python restore/
 * switch keep their `skipIf`), then fake timers take over at the crash so the
 * backoff schedule is a fake timer. An explicit deferred barrier holds the
 * critical section open at the importer/prepare step: while it is held the
 * backoff is advanced past its deadline and NO spawn may happen; after
 * `initialize()` resolves another advance proves the cancelled callback stays
 * silent. Teardown is unconditional — real timers and mocks restored, pending
 * timers cleared before the shared fixture removal.
 */
describe('Hermes runtime composition × pending-restart races', () => {
  afterEach(() => {
    // Unconditional: any case may fail inside its race window.
    if (vi.isFakeTimers()) vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.skipIf(!hostRuntimeAvailable)(
    'import during a pending backoff restart spawns nothing inside the maintenance section',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'newcc-composition-restart-import-'));
      tempDirs.push(root);
      await mkdir(path.join(root, 'runtime/oria-engine'), { recursive: true });
      // The import copy stage spawns the bundled helper against the stub runtime
      // tree; a symlink to the host interpreter satisfies resolveOriaCoreRuntimePaths.
      await mkdir(path.join(root, 'runtime/python/linux-x64/python/bin'), { recursive: true });
      await symlink(
        hostPythonExecutable!,
        path.join(root, 'runtime/python/linux-x64/python/bin/python3.14')
      );
      const sourceHome = path.join(root, 'import-source');
      await mkdir(sourceHome, { recursive: true });
      await writeFile(path.join(sourceHome, 'config.yaml'), 'model: imported\n');

      const userDataPath = path.join(root, 'userData');
      const instance = resolveOriaCoreInstance({ userDataPath });
      // Persisted first-run choice: the gate only starts a gateway after it.
      await new OriaCoreInstanceImport(instance, {
        paths: {
          pythonExecutable: '/nonexistent/python',
          sourceRoot: path.resolve('runtime/oria-engine'),
        },
        environment: { HOME: root },
      }).initialize('fresh');

      const service = await createOriaCoreRuntimeComposition({
        userDataPath,
        appPath: root,
        resourcesPath: root,
        isPackaged: false,
        platform: 'linux',
        arch: 'x64',
        env: { HOME: root, NEW_CC_E2E: '1', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
      });
      const events: string[] = [];
      const { children, supervisor } = installScriptedGateway(events);
      bracketImporter(events);
      const inFlight: { maintenance?: Promise<unknown> } = {};
      let section: ReturnType<typeof holdNextMaintenanceSection> | undefined;
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        expect(children).toHaveLength(1);

        // Race window starts at the crash: its backoff must be a fake timer so
        // the deadline can be advanced past deterministically below.
        vi.useFakeTimers();
        children[0]!.exit(9);
        expect(service.getStatus().state).toBe('restarting');
        expect(supervisor.restartPending).toBe(true);

        section = holdNextMaintenanceSection();
        events.push('maintenance:begin');
        const begin = events.indexOf('maintenance:begin');
        inFlight.maintenance = getOriaCoreInitializationApi(service)!.initialize({
          mode: 'import',
          sourceHome,
          reimport: true,
        });
        // The deferred barrier holds the maintenance critical section open at
        // the importer step (after stopRuntime cancelled the pending restart).
        await section.entered;
        // Let the cancelled backoff elapse while the section is held open: no
        // gateway may spawn inside the section. (A stale callback firing here
        // because it ignores its cancellation is exactly what must never happen.)
        await vi.advanceTimersByTimeAsync(5 * BACKOFF_MS);
        expect(spawnIndices(events).filter((index) => index > begin)).toEqual([]);

        section.release();
        const result = await inFlight.maintenance;
        events.push('maintenance:end');
        expect(result).toMatchObject({ ok: true });

        // stopRuntime (inside the maintenance section) cancelled the pending restart.
        expect(supervisor.restartPending).toBe(false);

        // After initialize() resolves the cancelled callback must stay silent:
        // advancing past its deadline spawns nothing extra.
        await vi.advanceTimersByTimeAsync(10 * BACKOFF_MS);

        // No gateway spawn between stopRuntime and the end of the maintenance
        // critical section: the only new spawn is the post-maintenance restart,
        // strictly after the section's final importer.status() completed.
        const lastStatusExit = events.lastIndexOf('status:exit');
        expect(lastStatusExit).toBeGreaterThan(begin);
        const spawns = spawnIndices(events);
        expect(spawns).toHaveLength(2);
        expect(spawns[0]).toBeLessThan(begin);
        expect(spawns[1]).toBeGreaterThan(lastStatusExit);
        expect(service.getStatus().state).toBe('ready');
      } finally {
        section?.release();
        if (inFlight.maintenance) await Promise.allSettled([inFlight.maintenance]);
        await Promise.allSettled([supervisor.forensicsTail]);
        if (vi.isFakeTimers()) {
          vi.clearAllTimers();
          vi.useRealTimers();
        }
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'restore during a pending backoff restart restarts exactly once after the maintenance section',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'newcc-composition-restart-restore-'));
      tempDirs.push(root);
      const userDataPath = path.join(root, 'userData');
      const instance = resolveOriaCoreInstance({ userDataPath });
      const options = {
        paths: {
          pythonExecutable: hostPythonExecutable!,
          sourceRoot: path.resolve('runtime/oria-engine'),
        },
        environment: { HOME: root },
      };
      await new OriaCoreInstanceImport(instance, options).initialize('fresh');
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: snapshot');
      const backup = await prepareOriaCoreUpgrade(instance, options, {
        version: 'composition-version',
        commit: 'composition-commit',
        appVersion: '1.0.0',
      });

      const service = await createOriaCoreRuntimeComposition({
        userDataPath,
        appPath: path.resolve('.'),
        resourcesPath: path.resolve('.'),
        isPackaged: false,
        platform: process.platform,
        arch: process.arch,
        env: { HOME: root, NEW_CC_E2E: '1', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
      });
      const events: string[] = [];
      const { children, supervisor } = installScriptedGateway(events);
      bracketImporter(events);
      const inFlight: { maintenance?: Promise<unknown> } = {};
      let section: ReturnType<typeof holdNextMaintenanceSection> | undefined;
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');

        // Race window starts at the crash: its backoff must be a fake timer.
        vi.useFakeTimers();
        children[0]!.exit(9);
        expect(service.getStatus().state).toBe('restarting');
        expect(supervisor.restartPending).toBe(true);

        section = holdNextMaintenanceSection();
        events.push('maintenance:begin');
        const begin = events.indexOf('maintenance:begin');
        inFlight.maintenance = getOriaCoreInitializationApi(service)!.initialize({
          mode: 'restore',
          backupId: backup.backups[0]!.id,
        });
        // The deferred barrier holds the critical section open at the upgrade
        // prepare step (after stopRuntime cancelled the pending restart); the
        // real-Python restore runs inside the section after the release.
        await section.entered;
        // The cancelled backoff may not respawn while the section is open.
        await vi.advanceTimersByTimeAsync(5 * BACKOFF_MS);
        expect(spawnIndices(events).filter((index) => index > begin)).toEqual([]);

        section.release();
        const result = await inFlight.maintenance;
        events.push('maintenance:end');
        expect(result).toMatchObject({ ok: true });
        expect(supervisor.restartPending).toBe(false);

        // After initialize() resolves the cancelled callback must stay silent:
        // advancing far past its deadline spawns nothing extra (the restored
        // gateway is the one F-2 restart, not a stale backoff respawn).
        await vi.advanceTimersByTimeAsync(10 * BACKOFF_MS);

        // No gateway spawn between stopRuntime and the end of the maintenance
        // critical section; the F-2 auto-restart then spawns exactly once,
        // strictly after the section's final importer.status() completed.
        const lastStatusExit = events.lastIndexOf('status:exit');
        expect(lastStatusExit).toBeGreaterThan(begin);
        const spawns = spawnIndices(events);
        expect(spawns).toHaveLength(2);
        expect(spawns[0]).toBeLessThan(begin);
        expect(spawns[1]).toBeGreaterThan(lastStatusExit);
        expect(spawnIndices(events)).toHaveLength(2);
        expect(service.getStatus().state).toBe('ready');
      } finally {
        section?.release();
        if (inFlight.maintenance) await Promise.allSettled([inFlight.maintenance]);
        await Promise.allSettled([supervisor.forensicsTail]);
        if (vi.isFakeTimers()) {
          vi.clearAllTimers();
          vi.useRealTimers();
        }
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'switch during a pending backoff restart requires an app restart and never spawns against the old instance',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'newcc-composition-restart-switch-'));
      tempDirs.push(root);
      const userDataPath = path.join(root, 'userData');
      const instance = resolveOriaCoreInstance({ userDataPath });
      const options = {
        paths: {
          pythonExecutable: hostPythonExecutable!,
          sourceRoot: path.resolve('runtime/oria-engine'),
        },
        environment: { HOME: root },
      };
      await new OriaCoreInstanceImport(instance, options).initialize('fresh');
      await writeFile(path.join(instance.home, 'config.yaml'), 'model: snapshot');
      const backup = await prepareOriaCoreUpgrade(instance, options, {
        version: 'composition-version',
        commit: 'composition-commit',
        appVersion: '1.0.0',
      });

      const input = {
        userDataPath,
        appPath: path.resolve('.'),
        resourcesPath: path.resolve('.'),
        isPackaged: false,
        platform: process.platform,
        arch: process.arch,
        env: { HOME: root, NEW_CC_E2E: '1', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
      };
      const service = await createOriaCoreRuntimeComposition(input);
      const events: string[] = [];
      const { children, supervisor } = installScriptedGateway(events);
      bracketImporter(events);
      const inFlight: { maintenance?: Promise<unknown> } = {};
      let section: ReturnType<typeof holdNextMaintenanceSection> | undefined;
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        const api = getOriaCoreInitializationApi(service)!;

        // Materialize a second instance via an unraced restore. The gateway was
        // running, so F-2 auto-restarts it exactly once inside initialize()'s
        // return path (no manual service.initialize() needed anymore), then we
        // crash it so the switch runs against a pending backoff restart.
        expect(
          await api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id })
        ).toMatchObject({ ok: true });
        const status = await api.status();
        const id = status.recoveredName!.slice('oria-core-recovered-'.length);
        const recoveredHome = path.join(userDataPath, status.recoveredName!);
        expect(children).toHaveLength(2); // initial spawn + the single F-2 restart
        expect(service.getStatus().state).toBe('ready');

        // Race window starts at the crash: its backoff must be a fake timer.
        vi.useFakeTimers();
        children[1]!.exit(9);
        expect(service.getStatus().state).toBe('restarting');
        expect(supervisor.restartPending).toBe(true);

        section = holdNextMaintenanceSection();
        events.push('maintenance:begin');
        const begin = events.indexOf('maintenance:begin');
        inFlight.maintenance = api.initialize({ mode: 'switch', instanceId: id });
        // The deferred barrier holds the critical section open at the
        // instance-selection prepare step (after stopRuntime cancelled the
        // pending restart); the real-Python compatibility check runs inside
        // the section after the release.
        await section.entered;
        // The cancelled backoff may not respawn while the section is open.
        await vi.advanceTimersByTimeAsync(5 * BACKOFF_MS);
        expect(spawnIndices(events).filter((index) => index > begin)).toEqual([]);

        section.release();
        const result = await inFlight.maintenance;
        events.push('maintenance:end');
        expect(result).toEqual({ ok: true, restartRequired: true });

        // The pending backoff restart was cancelled and never fires: the switch
        // sets restartRequired and does not restart in-process, so there is no
        // spawn against the old instance after the switch.
        expect(supervisor.restartPending).toBe(false);
        await vi.advanceTimersByTimeAsync(10 * BACKOFF_MS);
        expect(spawnIndices(events).filter((index) => index >= begin)).toEqual([]);
        expect(service.getStatus().state).toBe('stopped');

        expect(await api.status()).toMatchObject({ restartRequired: true });
        await expect(service.listSessions(1)).rejects.toThrow('ORIA_CORE_INITIALIZATION_REQUIRED');
        // The in-process supervisor still targets the old instance; only the
        // recreated one (app restart) moves to the new instance home.
        expect(
          (compositionMocks.supervisorInput as { instance: OriaCoreInstance }).instance.home
        ).toBe(instance.home);

        // The race window is over: leave fake time for the app-restart
        // simulation, after draining the old supervisor's crash reports so the
        // old-home forensics baseline below is complete.
        vi.clearAllTimers();
        vi.useRealTimers();
        await Promise.allSettled([supervisor.forensicsTail]);
        const oldForensicsPath = resolveCrashForensicsPath({ instance });
        const oldForensics = await readFile(oldForensicsPath, 'utf8');

        await service.shutdown();
        const restarted = await createOriaCoreRuntimeComposition(input);
        try {
          const captured = compositionMocks.supervisorInput as {
            instance: OriaCoreInstance;
          };
          expect(captured.instance.home).toBe(recoveredHome);
          // The (re)created supervisor's forensics path points at the NEW
          // instance's logs dir, not the old one.
          expect(resolveCrashForensicsPath({ instance: captured.instance })).toBe(
            path.join(recoveredHome, 'logs', 'runtime-forensics.jsonl')
          );
          expect(resolveCrashForensicsPath({ instance: captured.instance })).not.toBe(
            resolveCrashForensicsPath({ instance })
          );

          // And that path is the supervisor's ACTUAL sink: a scripted crash on
          // the recreated supervisor must persist its report there, with
          // nothing new landing at the old home.
          const restartedEvents: string[] = [];
          const restartedGateway = installScriptedGateway(restartedEvents, { maxRestarts: 0 });
          await restarted.initialize();
          expect(restarted.getStatus().state).toBe('ready');
          restartedGateway.children[0]!.exit(9);
          expect(restarted.getStatus().state).toBe('crashed');
          await restartedGateway.supervisor.forensicsTail;
          const reports = await readCrashReports(
            path.join(recoveredHome, 'logs', 'runtime-forensics.jsonl')
          );
          expect(reports).toHaveLength(1);
          expect(reports[0]).toMatchObject({ state: 'crashed', failure: { exitCode: 9 } });
          expect(await readFile(oldForensicsPath, 'utf8')).toBe(oldForensics);
        } finally {
          await restarted.shutdown();
        }
      } finally {
        section?.release();
        if (inFlight.maintenance) await Promise.allSettled([inFlight.maintenance]);
        await Promise.allSettled([supervisor.forensicsTail]);
        if (vi.isFakeTimers()) {
          vi.clearAllTimers();
          vi.useRealTimers();
        }
        await service.shutdown();
      }
    },
    30_000
  );
});

/**
 * F-2 restore auto-restart policy: a successful backup restore restarts the
 * gateway exactly once iff it was running before the maintenance (ready /
 * starting / restarting — including a crash-restart backoff wait). A stopped or
 * crashed supervisor and the invalid repair-gate states stay stopped; a failed
 * restore never restarts. When other maintenance is somehow still running the
 * restart is queued and fired by the last maintenance's finally — still exactly
 * one gateway (PR-3).
 */
describe('Hermes restore auto-restart (F-2)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Real-Python restore fixture with a scripted in-process gateway. */
  async function restoreFixture(prefix: string) {
    const root = await mkdtemp(path.join(tmpdir(), prefix));
    tempDirs.push(root);
    const userDataPath = path.join(root, 'userData');
    const instance = resolveOriaCoreInstance({ userDataPath });
    const options = {
      paths: {
        pythonExecutable: hostPythonExecutable!,
        sourceRoot: path.resolve('runtime/oria-engine'),
      },
      environment: { HOME: root },
    };
    await new OriaCoreInstanceImport(instance, options).initialize('fresh');
    await writeFile(path.join(instance.home, 'config.yaml'), 'model: snapshot');
    const backup = await prepareOriaCoreUpgrade(instance, options, {
      version: 'composition-version',
      commit: 'composition-commit',
      appVersion: '1.0.0',
    });
    const service = await createOriaCoreRuntimeComposition({
      userDataPath,
      appPath: path.resolve('.'),
      resourcesPath: path.resolve('.'),
      isPackaged: false,
      platform: process.platform,
      arch: process.arch,
      env: { HOME: root, NEW_CC_E2E: '1', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
    });
    const events: string[] = [];
    const gateway = installScriptedGateway(events);
    bracketImporter(events);
    return { root, instance, backup, service, events, ...gateway };
  }

  const spawnEvents = (events: string[]) => events.filter((event) => event.startsWith('spawn:'));

  it.skipIf(!hostRuntimeAvailable).each(['fresh', 'import'] as const)(
    'first %s starts the gateway despite the initial stopped state',
    async (mode) => {
      const root = await mkdtemp(path.join(tmpdir(), 'newcc-first-maintenance-'));
      tempDirs.push(root);
      const sourceHome = path.join(root, 'source');
      await mkdir(sourceHome);
      await writeFile(path.join(sourceHome, 'config.yaml'), 'model: imported');
      const service = await createOriaCoreRuntimeComposition({
        userDataPath: path.join(root, 'userData'),
        appPath: process.cwd(),
        resourcesPath: process.cwd(),
        isPackaged: false,
        platform: process.platform,
        arch: process.arch,
        env: { HOME: root, NEW_CC_E2E: '1', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
      });
      const events: string[] = [];
      installScriptedGateway(events);
      try {
        const api = getOriaCoreInitializationApi(service)!;
        expect((await api.status()).initialized).toBe(false);
        expect((await service.initialize()).state).toBe('stopped');
        expect(spawnEvents(events)).toHaveLength(0);
        expect(await api.initialize({ mode, sourceHome })).toMatchObject({ ok: true });
        // Import mode starts the gateway in the background (the report must not
        // wait for startup); fresh awaits it. Both end up with exactly one spawn.
        await vi.waitFor(() => {
          expect(spawnEvents(events)).toEqual(['spawn:1']);
          expect(service.getStatus().state).toBe('ready');
        });
        // F-9: the first successful start carries no session stop marker.
        expect(service.getStatus().stopReason).toBeUndefined();
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable).each(['restore', 'switch'] as const)(
    'rejects missing %s selection without stopping the running gateway',
    async (mode) => {
      const { service, events, children } = await restoreFixture('newcc-missing-selection-');
      try {
        await service.initialize();
        const before = [...events];
        expect(await getOriaCoreInitializationApi(service)!.initialize({ mode })).toEqual({
          ok: false,
          code: mode === 'restore' ? 'BACKUP_REQUIRED' : 'INSTANCE_REQUIRED',
          error: mode === 'restore' ? '请选择备份。' : '请选择实例。',
        });
        expect(service.getStatus().state).toBe('ready');
        expect(events).toEqual(before);
        expect(children).toHaveLength(1);
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable).each(['ready', 'stopped', 'stopped-failed', 'crashed'] as const)(
    'import preserves the maintenance restart policy from %s',
    async (state) => {
      const { root, instance, service, events, supervisor, children } =
        await restoreFixture('newcc-import-policy-');
      try {
        await service.initialize();
        const stopped = state.startsWith('stopped');
        if (stopped) await (supervisor as unknown as { stop(): Promise<void> }).stop();
        if (state === 'crashed') {
          (
            compositionMocks.supervisorInput as { restartPolicy: { maxRestarts: number } }
          ).restartPolicy.maxRestarts = 0;
          children[0]!.exit(1);
          await vi.waitFor(() => expect(service.getStatus().state).toBe('crashed'));
        }
        const before = spawnEvents(events).length;
        const sourceHome = path.join(root, 'import-source');
        await mkdir(sourceHome);
        await writeFile(path.join(sourceHome, 'config.yaml'), 'model: imported');
        expect(
          await getOriaCoreInitializationApi(service)!.initialize({
            mode: 'import',
            sourceHome: state === 'stopped-failed' ? instance.home : sourceHome,
            reimport: true,
          })
        ).toMatchObject({
          ok: state !== 'stopped-failed',
        });
        if (stopped) {
          // A user-stopped runtime never gets a background start.
          expect(spawnEvents(events)).toHaveLength(before);
          expect(service.getStatus().state).toBe('stopped');
          // An already-stopped runtime's successful import keeps the user stop marker.
          expect(service.getStatus().stopReason).toBe('user');
        } else {
          // Import mode restarts in the background (report returns without
          // waiting for gateway startup).
          await vi.waitFor(() => {
            expect(spawnEvents(events)).toHaveLength(before + 1);
            expect(service.getStatus().state).toBe('ready');
          });
          // A running one's import leaves no stop reason behind.
          expect(service.getStatus().stopReason).toBeUndefined();
        }
      } finally {
        vi.restoreAllMocks();
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable).each(['stopped', 'ready'] as const)(
    'a copy-stage reimport failure from %s rolls back cleanly and never restarts',
    async (initial) => {
      const { root, instance, service, events, supervisor, children } = await restoreFixture(
        `newcc-import-copy-fail-${initial}-`
      );
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        if (initial === 'stopped') {
          // Closest to a manual user stop: same stop() the composition runs.
          await (supervisor as unknown as { stop(): Promise<void> }).stop();
          expect(service.getStatus().state).toBe('stopped');
        }
        await writeFile(path.join(instance.home, 'sentinel'), 'original');
        const markerBefore = await readFile(
          path.join(instance.home, '.oria-initialized.json'),
          'utf8'
        );
        // Valid external source failing only inside the copy walk: the journal
        // and staging home already exist when the hard-linked entry is reached
        // (symlinks now skip instead of failing, so the nlink!==1 gate is the
        // real copy-stage failure that proves the rollback).
        const sourceHome = path.join(root, 'import-source');
        await mkdir(path.join(sourceHome, 'memories'), { recursive: true });
        await writeFile(path.join(sourceHome, 'SOUL.md'), 'incoming');
        await writeFile(path.join(root, 'outside'), 'never imported');
        await link(path.join(root, 'outside'), path.join(sourceHome, 'memories', 'unsafe'));

        const result = await getOriaCoreInitializationApi(service)!.initialize({
          mode: 'import',
          sourceHome,
          reimport: true,
        });
        expect(result).toMatchObject({
          ok: false,
          code: 'IMPORT_FAILED',
          error: '导入未完成。请检查源目录、兼容性和可用空间后重试。',
          diagnostic: { stage: 'copy', reason: 'UNSAFE_PATH', entry: 'memories' },
        });
        // Original instance data and activation marker preserved byte-for-byte.
        expect(await readFile(path.join(instance.home, 'sentinel'), 'utf8')).toBe('original');
        expect(await readFile(path.join(instance.home, '.oria-initialized.json'), 'utf8')).toBe(
          markerBefore
        );
        expect(
          await readFile(path.join(instance.home, 'SOUL.md'), 'utf8').catch(() => undefined)
        ).toBeUndefined();
        // Recovery complete: the failed transaction's journal is gone.
        await expect(
          readFile(path.join(instance.controlDir, 'initialization-journal.json'))
        ).rejects.toMatchObject({ code: 'ENOENT' });
        // Closeout M1: a failed import never silently restarts anything — zero
        // additional spawns from either state. The running one is marked
        // 'import-failed' (original instance kept, manual start); a deliberate
        // pre-stop keeps its 'user' marker.
        expect(spawnEvents(events)).toEqual(['spawn:1']);
        expect(children).toHaveLength(1);
        expect(service.getStatus().state).toBe('stopped');
        expect(service.getStatus().stopReason).toBe(
          initial === 'stopped' ? 'user' : 'import-failed'
        );
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'restore while running restarts the gateway exactly once, awaited before initialize() returns',
    async () => {
      const { backup, service, events, children } = await restoreFixture(
        'newcc-restore-restart-running-'
      );
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        expect(children).toHaveLength(1);
        const api = getOriaCoreInitializationApi(service)!;

        const result = await api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id });
        expect(result).toEqual({ ok: true });
        // The restart is part of initialize()'s return path: when it resolves
        // the one F-2 respawn has already run (strictly after the maintenance's
        // final importer.status()) and the gateway is ready again.
        expect(spawnEvents(events)).toEqual(['spawn:1', 'spawn:2']);
        expect(events.indexOf('spawn:2')).toBeGreaterThan(events.lastIndexOf('status:exit'));
        expect(children).toHaveLength(2);
        expect(service.getStatus().state).toBe('ready');
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'restore before a manual stop stays stopped with no respawn',
    async () => {
      const { backup, service, events, children, supervisor } = await restoreFixture(
        'newcc-restore-restart-stopped-'
      );
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        // Closest to a user manual stop: the composition exposes no per-runtime
        // stop RPC (service.shutdown closes the whole service), so stop the
        // underlying supervisor directly — the same stop() a manual stop runs.
        await (
          supervisor as unknown as {
            stop(options?: { graceMs?: number }): Promise<void>;
          }
        ).stop();
        expect(service.getStatus().state).toBe('stopped');
        const api = getOriaCoreInitializationApi(service)!;

        const result = await api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id });
        expect(result).toEqual({ ok: true });
        expect(spawnEvents(events)).toEqual(['spawn:1']);
        expect(children).toHaveLength(1);
        expect(service.getStatus()).toMatchObject({ state: 'stopped', stopReason: 'user' });
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'a failed restore never restarts the gateway and records the restore-failed stop reason',
    async () => {
      const { service, events, children } = await restoreFixture('newcc-restore-restart-fail-');
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        const api = getOriaCoreInitializationApi(service)!;
        // The renderer reads the stop reason through the same status channel.
        const seen: Array<{ state: string; stopReason?: string }> = [];
        const unsubscribe = service.onStatus((status) => seen.push(status));

        const result = await api.initialize({ mode: 'restore', backupId: randomUUID() });
        expect(result).toEqual({
          ok: false,
          code: 'RESTORE_FAILED',
          error: '备份恢复失败，请检查兼容性与可用空间。',
          // Additive sanitized diagnostic: missing backup surfaces as SOURCE_MISSING.
          diagnostic: { stage: 'upgrade', reason: 'SOURCE_MISSING' },
        });
        expect(spawnEvents(events)).toEqual(['spawn:1']);
        expect(children).toHaveLength(1);
        expect(service.getStatus()).toMatchObject({
          state: 'stopped',
          stopReason: 'restore-failed',
        });
        // F-8: a failed restore never introduces an upgrade failure.
        expect(service.getStatus().failure).toBeUndefined();
        // One synthetic status push carries the recorded stop reason — the
        // supervisor itself never changes state on a failed restore.
        expect(seen.at(-1)).toMatchObject({ state: 'stopped', stopReason: 'restore-failed' });
        unsubscribe();
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'startGateway after a failed restore starts the gateway once and clears the stop reason',
    async () => {
      const { service, events, children } = await restoreFixture('newcc-start-gateway-recover-');
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        const api = getOriaCoreInitializationApi(service)!;
        expect(await api.initialize({ mode: 'restore', backupId: randomUUID() })).toMatchObject({
          ok: false,
          code: 'RESTORE_FAILED',
        });
        expect(service.getStatus()).toMatchObject({
          state: 'stopped',
          stopReason: 'restore-failed',
        });
        // The explicit start runs the normal gateway start flow exactly once.
        expect(await api.startGateway()).toEqual({ ok: true });
        expect(spawnEvents(events)).toEqual(['spawn:1', 'spawn:2']);
        expect(children).toHaveLength(2);
        expect(service.getStatus().state).toBe('ready');
        expect(service.getStatus().stopReason).toBeUndefined();
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'startGateway during an in-flight restore is refused as BUSY with no spawn',
    async () => {
      const { backup, service, events, supervisor } = await restoreFixture(
        'newcc-start-gateway-busy-'
      );
      const inFlight: { maintenance?: Promise<unknown> } = {};
      let section: ReturnType<typeof holdNextMaintenanceSection> | undefined;
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        await (supervisor as unknown as { stop(): Promise<void> }).stop();
        expect(service.getStatus().state).toBe('stopped');
        const api = getOriaCoreInitializationApi(service)!;

        section = holdNextMaintenanceSection();
        inFlight.maintenance = api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id });
        await section.entered;
        // The maintenance lock is held: starting is refused up front, no spawn.
        expect(await api.startGateway()).toEqual({
          ok: false,
          code: 'BUSY',
          error: '维护正在进行中。',
        });
        expect(spawnEvents(events)).toEqual(['spawn:1']);

        section.release();
        expect(await inFlight.maintenance).toEqual({ ok: true });
        // The user-stopped runtime stays stopped through the successful restore.
        expect(spawnEvents(events)).toEqual(['spawn:1']);
        expect(service.getStatus()).toMatchObject({ state: 'stopped', stopReason: 'user' });
      } finally {
        section?.release();
        if (inFlight.maintenance) await Promise.allSettled([inFlight.maintenance]);
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'startGateway after shutdown is refused as CLOSING with no spawn',
    async () => {
      const { service, events } = await restoreFixture('newcc-start-gateway-closing-');
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        const api = getOriaCoreInitializationApi(service)!;
        await service.shutdown();
        expect(await api.startGateway()).toEqual({
          ok: false,
          code: 'CLOSING',
          error: '应用正在退出。',
        });
        expect(spawnEvents(events)).toEqual(['spawn:1']);
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'startGateway after an instance switch is refused as RESTART_REQUIRED with no spawn',
    async () => {
      const { backup, service, events } = await restoreFixture('newcc-start-gateway-restart-');
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        const api = getOriaCoreInitializationApi(service)!;
        // A running restore restarts once (F-2) and leaves a recovered instance
        // ready for selection.
        expect(await api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id })).toEqual({
          ok: true,
        });
        expect(spawnEvents(events)).toEqual(['spawn:1', 'spawn:2']);
        const recovered = (await api.status()).recoveredName!;
        expect(
          await api.initialize({
            mode: 'switch',
            instanceId: recovered.slice('oria-core-recovered-'.length),
          })
        ).toEqual({ ok: true, restartRequired: true });
        expect(await api.startGateway()).toEqual({
          ok: false,
          code: 'RESTART_REQUIRED',
          error: '实例已切换，正在等待应用重启。',
        });
        expect(spawnEvents(events)).toEqual(['spawn:1', 'spawn:2']);
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'a failed start after a failed restore surfaces a crashed or invalid runtime, not a silent stop',
    async () => {
      const { service, events, supervisor } = await restoreFixture('newcc-start-gateway-fail-');
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        const api = getOriaCoreInitializationApi(service)!;
        expect(await api.initialize({ mode: 'restore', backupId: randomUUID() })).toMatchObject({
          ok: false,
          code: 'RESTORE_FAILED',
        });
        // Script the next gateway spawn to fail at the process level.
        const failing: FakeGateway[] = [];
        (
          compositionMocks.supervisorInput as { processFactory: { spawn: () => unknown } }
        ).processFactory.spawn = () => {
          const child = new FakeGateway(5300 + failing.length);
          failing.push(child);
          events.push(`spawn:${spawnEvents(events).length + 1}`);
          queueMicrotask(() => child.emit('error', new Error('spawn boom /usr/bin/secret-path')));
          return child;
        };

        const result = await api.startGateway();
        // The spawn error records crash forensics unawaited; drain its append
        // before the temp cleanup so it cannot race the recursive rm.
        await Promise.allSettled([supervisor.forensicsTail]);
        expect(result).toEqual({
          ok: false,
          error: 'Oria 核心引擎启动失败，请在运行时修复页查看原因。',
        });
        // Sanitized: no raw spawn output, paths or filenames leak to the renderer.
        expect(result.error).not.toMatch(/spawn boom|secret-path/);
        // The failed start lands on the repair ladder — never a silent stop.
        expect(['crashed', 'invalid']).toContain(service.getStatus().state);
        expect(service.getStatus().state).not.toBe('stopped');
        // The failed-restore marker survives failed starts so the banner persists.
        expect(service.getStatus().stopReason).toBe('restore-failed');
        expect(spawnEvents(events)).toEqual(['spawn:1', 'spawn:2']);
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'a successful restore after a failed restore stays stopped and start brings it back once',
    async () => {
      const { backup, service, events, children } = await restoreFixture('newcc-restore-recover-');
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        const api = getOriaCoreInitializationApi(service)!;
        expect(await api.initialize({ mode: 'restore', backupId: randomUUID() })).toMatchObject({
          ok: false,
          code: 'RESTORE_FAILED',
        });
        expect(service.getStatus()).toMatchObject({
          state: 'stopped',
          stopReason: 'restore-failed',
        });
        // Follow-through: a later successful restore while stopped never
        // auto-starts (F-2) and replaces the failure marker with the user one.
        expect(await api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id })).toEqual({
          ok: true,
        });
        expect(spawnEvents(events)).toEqual(['spawn:1']);
        expect(children).toHaveLength(1);
        expect(service.getStatus()).toMatchObject({ state: 'stopped', stopReason: 'user' });
        // The explicit start then brings the gateway back exactly once.
        expect(await api.startGateway()).toEqual({ ok: true });
        expect(spawnEvents(events)).toEqual(['spawn:1', 'spawn:2']);
        expect(children).toHaveLength(2);
        expect(service.getStatus().state).toBe('ready');
        expect(service.getStatus().stopReason).toBeUndefined();
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'maintenance queued behind a held restore ends with exactly one restarted gateway',
    async () => {
      const { backup, service, events, children } = await restoreFixture(
        'newcc-restore-restart-queued-'
      );
      const inFlight: { maintenance?: Promise<unknown> } = {};
      let section: ReturnType<typeof holdNextMaintenanceSection> | undefined;
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        const api = getOriaCoreInitializationApi(service)!;

        section = holdNextMaintenanceSection();
        inFlight.maintenance = api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id });
        await section.entered;
        // While the restore holds the critical section every other maintenance
        // is refused up front — never two sections at once (PR-3).
        expect(
          await api.setBackupPinned({ backupId: backup.backups[0]!.id, pinned: true })
        ).toEqual({ ok: false, code: 'BUSY' });
        expect(await api.initialize({ mode: 'fresh' })).toEqual({
          ok: false,
          code: 'BUSY',
          error: '导入正在进行中。',
        });
        expect(spawnEvents(events)).toEqual(['spawn:1']);

        section.release();
        expect(await inFlight.maintenance).toEqual({ ok: true });
        // Release ends the last maintenance, which fires the queued restart —
        // and only that one restart.
        expect(spawnEvents(events)).toEqual(['spawn:1', 'spawn:2']);
        expect(children).toHaveLength(2);
        expect(service.getStatus().state).toBe('ready');
      } finally {
        section?.release();
        if (inFlight.maintenance) await Promise.allSettled([inFlight.maintenance]);
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'a pin maintenance right after a restore ends with exactly one gateway',
    async () => {
      const { backup, service, events, children } = await restoreFixture(
        'newcc-restore-restart-pin-'
      );
      try {
        await service.initialize();
        expect(service.getStatus().state).toBe('ready');
        const api = getOriaCoreInitializationApi(service)!;

        expect(await api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id })).toEqual({
          ok: true,
        });
        expect(children).toHaveLength(2);
        // Immediately followed by a pin maintenance: metadata-only, never
        // spawns on its own and the restore's restart is already consumed —
        // after all maintenance ends there is still exactly one gateway.
        expect(
          await api.setBackupPinned({ backupId: backup.backups[0]!.id, pinned: true })
        ).toEqual({ ok: true });
        expect(spawnEvents(events)).toEqual(['spawn:1', 'spawn:2']);
        expect(children).toHaveLength(2);
        expect(service.getStatus().state).toBe('ready');
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );
  // Review regression: the F-2 restart starts synchronously at the idle check,
  // so a shutdown or a new maintenance scheduled right after the restore's last
  // maintenance step can never slip in before the spawn.
  const armAfterLastMaintenanceStatus = (action: () => void) => {
    const mock = vi.mocked(OriaCoreInstanceImport.prototype.status);
    const original = mock.getMockImplementation()!;
    let armed = true;
    mock.mockImplementation(async function (this: OriaCoreInstanceImport, ...args) {
      const result = await original.apply(this, args);
      if (armed) {
        armed = false;
        queueMicrotask(() => queueMicrotask(action));
      }
      return result;
    });
  };

  it.skipIf(!hostRuntimeAvailable)(
    'no restart spawns after a shutdown begins at the restore boundary',
    async () => {
      const { backup, service, events } = await restoreFixture('newcc-restore-restart-shutdown-');
      let shutdown: Promise<void> | undefined;
      try {
        await service.initialize();
        const api = getOriaCoreInitializationApi(service)!;
        armAfterLastMaintenanceStatus(() => {
          events.push('shutdown:begin');
          shutdown = service.shutdown();
        });
        await api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id });
        await shutdown;
        const spawns = spawnEvents(events);
        expect(spawns.length).toBeLessThanOrEqual(2);
        if (spawns.length === 2)
          expect(events.indexOf('spawn:2')).toBeLessThan(events.indexOf('shutdown:begin'));
        expect(service.getStatus().state).toBe('stopped');
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'a pin started at the restore boundary never runs before the single restart spawn',
    async () => {
      const { backup, service, events } = await restoreFixture('newcc-restore-restart-pin-race-');
      let pin: Promise<unknown> | undefined;
      try {
        await service.initialize();
        const api = getOriaCoreInitializationApi(service)!;
        armAfterLastMaintenanceStatus(() => {
          events.push('pin:begin');
          pin = api
            .setBackupPinned({ backupId: backup.backups[0]!.id, pinned: true })
            .then((result) => {
              events.push('pin:end');
              return result;
            });
        });
        expect(await api.initialize({ mode: 'restore', backupId: backup.backups[0]!.id })).toEqual({
          ok: true,
        });
        await pin;
        expect(spawnEvents(events)).toEqual(['spawn:1', 'spawn:2']);
        expect(events.indexOf('spawn:2')).toBeLessThan(events.indexOf('pin:begin'));
        expect(service.getStatus().state).toBe('ready');
      } finally {
        await service.shutdown();
      }
    },
    30_000
  );
});

/**
 * Closeout M1: leftover SQLite sidecars of our own gateway's close order must
 * never trip copyTarget's fail-closed sidecar check on a same-source reimport,
 * while a genuinely live external holder must still fail closed with
 * INSTANCE_BUSY — and a failed reimport must never silently restart anything.
 * Real subprocesses throughout: the fixture gateway exits in the three
 * historical close orders (writer-last clean, reader-last leaving WAL/SHM,
 * abrupt EOF) and the quiesce helper runs its bundled-Python protocol against
 * the real instance state.db before copyTarget.
 */
describe('Hermes reimport WAL quiesce (closeout M1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const fixtureGateway = path.resolve('tests/fixtures/oria-core/db-close-modes-gateway.py');
  const oriaCoreSourceRoot = path.resolve('runtime/oria-engine');
  type GatewayCloseMode = 'close' | 'reader-last' | 'abrupt';

  /** Seed a source home with one importable session through the real schema. */
  function seedSourceHome(sourceHome: string) {
    const seeded = spawnSync(
      hostPythonExecutable!,
      [
        '-I',
        '-B',
        '-c',
        "import os,sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);os.environ['ORIA_CORE_HOME']=sys.argv[2];from oria_core_state import SessionDB;db=SessionDB(Path(sys.argv[2])/'state.db');assert db.import_sessions([{'id':'fixture-session','source':'cli','started_at':1,'messages':[{'role':'user','content':'fixture','timestamp':2}]}])['ok'];db.close()",
        oriaCoreSourceRoot,
        sourceHome,
      ],
      { encoding: 'utf8' }
    );
    expect(seeded.status, seeded.stderr ?? '').toBe(0);
  }

  /** Read-only session count of the active instance state.db. */
  function sessionCount(instanceHome: string): number {
    const probed = spawnSync(
      hostPythonExecutable!,
      [
        '-I',
        '-B',
        '-c',
        "import sqlite3,sys;conn=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True);print(conn.execute('SELECT count(*) FROM sessions').fetchone()[0]);conn.close()",
        path.join(instanceHome, 'state.db'),
      ],
      { encoding: 'utf8' }
    );
    expect(probed.status, probed.stderr ?? '').toBe(0);
    return Number(probed.stdout.trim());
  }

  interface M1Fixture {
    root: string;
    sourceHome: string;
    instance: OriaCoreInstance;
    service: Awaited<ReturnType<typeof createOriaCoreRuntimeComposition>>;
    events: string[];
    children: ChildProcess[];
  }

  /** Composition with a real-subprocess gateway closing in the given order. */
  async function m1Fixture(
    prefix: string,
    gatewayMode: GatewayCloseMode,
    readyDelaySec = 0.2
  ): Promise<M1Fixture> {
    const recorder = d7Diagnostics;
    const root = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
    tempDirs.push(root);
    const sourceHome = path.join(root, 'source');
    await mkdir(sourceHome);
    await writeFile(path.join(sourceHome, 'config.yaml'), 'model: fixture\n');
    await writeFile(path.join(sourceHome, 'SOUL.md'), 'fixture\n');
    seedSourceHome(sourceHome);
    const userDataPath = path.join(root, 'app');
    const instance = resolveOriaCoreInstance({ userDataPath });
    const service = await createOriaCoreRuntimeComposition({
      userDataPath,
      appPath: path.resolve('.'),
      resourcesPath: path.resolve('.'),
      isPackaged: false,
      platform: process.platform,
      arch: process.arch,
      env: { HOME: root, NEW_CC_E2E: '1' },
    });
    const events: string[] = [];
    const children: ChildProcess[] = [];
    const input = compositionMocks.supervisorInput as { processFactory: { spawn: () => unknown } };
    input.processFactory.spawn = () => {
      const phaseName = children.length === 0 ? 'gateway_spawn' : 'gateway_spawn_2';
      recorder.markPhase(phaseName, 'start');
      const child = spawn(
        hostPythonExecutable!,
        ['-B', fixtureGateway, instance.home, gatewayMode, String(readyDelaySec)],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
      children.push(child);
      events.push(`spawn:${children.length}`);
      recorder.trackChild(child);
      recorder.markPhase(phaseName, 'complete');
      if (children.length === 1) {
        child.once('exit', (code, signal) => {
          recorder.recordPhaseLifecycle('gateway_abrupt_exit', 'exit', {
            exitCode: code,
            signal,
          });
        });
        child.once('close', (code, signal) => {
          recorder.recordPhaseLifecycle('gateway_abrupt_exit', 'close', {
            exitCode: code,
            signal,
          });
        });
      }
      return child;
    };
    return { root, sourceHome, instance, service, events, children };
  }

  const spawnEvents = (events: string[]) => events.filter((event) => event.startsWith('spawn:'));

  const reimportSelection = (sourceHome: string) => ({
    mode: 'import' as const,
    sourceHome,
    reimport: true,
    config: true,
    history: true,
    memories: true,
  });

  it.skipIf(!hostRuntimeAvailable).each(['close', 'reader-last', 'abrupt'] as const)(
    'a same-source reimport succeeds after a %s gateway exit (leftover WAL quiesced)',
    async (gatewayMode) => {
      const recorder = d7Diagnostics;
      recorder.markPhase('quiesce', 'unavailable');
      recorder.markPhase('fixture', 'start');
      let fixture: M1Fixture | undefined;
      let primary: unknown;
      try {
        fixture = await m1Fixture(`newcc-m1-${gatewayMode}-`, gatewayMode);
        recorder.markPhase('fixture', 'complete');
        const api = getOriaCoreInitializationApi(fixture.service)!;
        recorder.markPhase('first_initialize', 'start');
        const first = await api.initialize({
          mode: 'import',
          sourceHome: fixture.sourceHome,
          config: true,
          history: true,
          memories: true,
        });
        recorder.markPhase('first_initialize', 'complete');
        expect(first.ok).toBe(true);
        recorder.markPhase('first_ready', 'start');
        await vi.waitFor(() => expect(fixture!.service.getStatus().state).toBe('ready'), {
          timeout: 15_000,
        });
        recorder.markPhase('first_ready', 'complete');
        recorder.markPhase('persist', 'start');
        expect(sessionCount(fixture.instance.home)).toBe(1);
        recorder.markPhase('persist', 'complete');
        recorder.markPhase('reimport_initialize', 'start');
        const second = await api.initialize(reimportSelection(fixture.sourceHome));
        recorder.markPhase('reimport_initialize', 'complete');
        expect(second, JSON.stringify(second)).toMatchObject({
          ok: true,
          // Same-source dedupe: the original session is kept and skipped.
          report: {
            history: { importedSessions: 0, skippedSessions: 1, conflictSessions: 0 },
          },
        });
        // Without losing the original logical sessions.
        expect(sessionCount(fixture.instance.home)).toBe(1);
        recorder.markPhase('second_ready', 'start');
        await vi.waitFor(() => expect(fixture!.service.getStatus().state).toBe('ready'), {
          timeout: 15_000,
        });
        recorder.markPhase('second_ready', 'complete');
        expect(spawnEvents(fixture.events)).toEqual(['spawn:1', 'spawn:2']);
        expect(fixture.service.getStatus().stopReason).toBeUndefined();
      } catch (error) {
        primary = error;
      }
      await recorder.settleShutdown(async () => {
        if (fixture) await fixture.service.shutdown();
      }, primary);
    },
    45_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'a live external holder still fails the reimport with INSTANCE_BUSY and keeps the original instance',
    async () => {
      const f = await m1Fixture('newcc-m1-live-holder-', 'close');
      try {
        const api = getOriaCoreInitializationApi(f.service)!;
        expect(
          (
            await api.initialize({
              mode: 'import',
              sourceHome: f.sourceHome,
              config: true,
              history: true,
              memories: true,
            })
          ).ok
        ).toBe(true);
        await vi.waitFor(() => expect(f.service.getStatus().state).toBe('ready'), {
          timeout: 15_000,
        });
        await writeFile(path.join(f.instance.home, 'sentinel'), 'original');
        // A live external read-only holder (one SELECT, connection held open
        // until its stdin closes) is never ignored just because we stopped our
        // own gateway: quiesce fails closed and the import rolls back to the
        // untouched original instance.
        const holder = spawn(
          hostPythonExecutable!,
          [
            '-I',
            '-B',
            '-c',
            "import sqlite3,sys;conn=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True);conn.execute('SELECT count(*) FROM sessions').fetchall();print('ready',flush=True);sys.stdin.read();conn.close()",
            path.join(f.instance.home, 'state.db'),
          ],
          { stdio: ['pipe', 'pipe', 'pipe'] }
        );
        try {
          await new Promise<void>((resolve, reject) => {
            if (holder.exitCode !== null) return reject(new Error('holder exited before ready'));
            holder.stdout.setEncoding('utf8');
            holder.stdout.on('data', (chunk: string) => {
              if (chunk.includes('ready')) resolve();
            });
            holder.once('error', reject);
            holder.once('exit', () => reject(new Error('holder exited before ready')));
          });
          const result = await api.initialize(reimportSelection(f.sourceHome));
          expect(result).toMatchObject({
            ok: false,
            code: 'IMPORT_FAILED',
            diagnostic: { stage: 'stop', reason: 'INSTANCE_BUSY', entry: 'state.db' },
          });
          // Data in place: nothing copied over the original instance.
          expect(await readFile(path.join(f.instance.home, 'sentinel'), 'utf8')).toBe('original');
          expect(sessionCount(f.instance.home)).toBe(1);
          // No silent restart from a failed import.
          expect(spawnEvents(f.events)).toEqual(['spawn:1']);
          expect(f.children).toHaveLength(1);
          expect(f.service.getStatus().state).toBe('stopped');
          expect(f.service.getStatus().stopReason).toBe('import-failed');
          // Releasing the holder restores manual operation: Start Hermes works
          // and clears the session-only stop marker.
          holder.stdin.end();
          await new Promise<void>((resolve) => {
            if (holder.exitCode !== null) return resolve();
            holder.once('exit', () => resolve());
          });
          expect(await api.startGateway()).toEqual({ ok: true });
          await vi.waitFor(() => expect(f.service.getStatus().state).toBe('ready'), {
            timeout: 15_000,
          });
          expect(f.service.getStatus().stopReason).toBeUndefined();
          expect(spawnEvents(f.events)).toEqual(['spawn:1', 'spawn:2']);
        } finally {
          try {
            holder.stdin.end();
          } catch {
            /* already closed */
          }
        }
      } finally {
        await f.service.shutdown();
      }
    },
    60_000
  );

  it.skipIf(!hostRuntimeAvailable)(
    'a successful first import returns its report before the gateway is ready (background start)',
    async () => {
      const f = await m1Fixture('newcc-m1-bg-start-', 'close', /* readyDelaySec */ 2.5);
      try {
        const api = getOriaCoreInitializationApi(f.service)!;
        const result = await api.initialize({
          mode: 'import',
          sourceHome: f.sourceHome,
          config: true,
          history: true,
          memories: true,
        });
        expect(result.ok).toBe(true);
        expect(result.report).toMatchObject({ history: { importedSessions: 1 } });
        // The report must not wait for gateway readiness.
        expect(f.service.getStatus().state).not.toBe('ready');
        // The background start happens on its own and finishes later.
        await vi.waitFor(
          () => {
            expect(spawnEvents(f.events)).toEqual(['spawn:1']);
            expect(f.service.getStatus().state).toBe('ready');
          },
          { timeout: 15_000 }
        );
      } finally {
        await f.service.shutdown();
      }
    },
    30_000
  );
});
