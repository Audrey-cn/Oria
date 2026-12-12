import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import {
  ORIA_CORE_RPC_TIMEOUT_MS,
  OriaCoreRuntimeSupervisor,
  isOriaCoreRpcTimeoutExempt,
} from '../../electron/modules/oria-engine/supervisor';
import {
  BoundedSessionMetadataMap,
  createOriaCoreRuntimeService,
} from '../../electron/modules/oria-engine/service';
import type { OriaCoreRpcMethod } from '../../electron/modules/oria-engine/protocol';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';
import { initSentryMain } from '../../electron/services/sentry';
import { projectOriaCoreWorkbenchSessions } from '../../src/modules/oria-shell/components/OriaCoreChatShell';
import { resolveComposerModelAuthority } from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';
import {
  resolveCoreTurnAuthority,
  resolveTurnSubmitReadiness,
} from '../../src/modules/oria-shell/model/coreTurnContract';
import type { ChatSession } from '../../src/entities/session';

const telemetry = vi.hoisted(() => ({ directory: '', init: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => telemetry.directory },
  powerMonitor: undefined,
}));
vi.mock('../../electron/modules/telemetry/crashReporter', () => ({
  initCrashReporter: telemetry.init,
}));

class ManualGateway extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly pid = 9120;
  exitCode: number | null = null;
  readonly frames: Array<{ id: number; method: string; params: Record<string, unknown> }> = [];
  readonly stdin = {
    writable: true,
    write: (line: string) => {
      const frame = JSON.parse(line);
      this.frames.push(frame);
      if (frame.method.endsWith('.capabilities')) this.respond(frame.id, {});
    },
    end: () => this.kill(),
  };
  readonly kill = vi.fn((signal = 'SIGTERM') => {
    if (this.exitCode === null) {
      this.exitCode = 0;
      this.emit('exit', 0, signal);
    }
    return true;
  });
  emitFrame(frame: object) {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`));
  }
  ready() {
    this.emitFrame({ method: 'event', params: { type: 'gateway.ready', payload: {} } });
  }
  respond(id: number, result: unknown) {
    this.emitFrame({ id, result });
  }
}

const directories: string[] = [];
const supervisors: OriaCoreRuntimeSupervisor[] = [];
async function directory() {
  const value = await mkdtemp(join(tmpdir(), 'wave12a-'));
  directories.push(value);
  return value;
}
async function gateway(requestTimeoutMs?: number) {
  const home = await directory();
  vi.useFakeTimers();
  const children: ManualGateway[] = [];
  const supervisor = new OriaCoreRuntimeSupervisor({
    paths: {
      manifestPath: '/runtime/manifest.json',
      sourceRoot: '/runtime/source',
      pythonExecutable: '/runtime/python',
      workingDirectory: '/runtime/source',
    },
    identity: { version: 'test', commit: 'test' },
    instance: resolveNewCCOriaCoreInstance({ userDataPath: home }),
    environment: {},
    requestTimeoutMs,
    restartPolicy: { backoffMs: [20, 40], maxRestarts: 2 },
    processFactory: {
      spawn() {
        const child = new ManualGateway();
        children.push(child);
        return child as never;
      },
    },
  });
  supervisors.push(supervisor);
  const started = supervisor.start();
  children[0]!.ready();
  await started;
  return { supervisor, children };
}

afterEach(async () => {
  for (const supervisor of supervisors.splice(0)) {
    await supervisor.stop({ graceMs: 0 });
    await (supervisor as unknown as { forensicsTail: Promise<void> }).forensicsTail;
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  telemetry.init.mockReset();
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

describe('ordinary RPC hang fuse', () => {
  it('defaults to 60 seconds, rejects coalesced requests and restarts with backoff', async () => {
    const { supervisor, children } = await gateway();
    expect(ORIA_CORE_RPC_TIMEOUT_MS).toBe(60_000);
    const pending = supervisor.request('session.list', {});
    expect(supervisor.request('session.list', {})).toBe(pending);
    const rejected = expect(pending).rejects.toThrow(/session.list timed out after 60000ms/);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(children[0]!.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(children[0]!.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    expect(supervisor.getStatus()).toMatchObject({ state: 'restarting', restartAttempt: 1 });
    await vi.advanceTimersByTimeAsync(19);
    expect(children).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(children).toHaveLength(2);
    children[1]!.ready();
    const fresh = supervisor.request('session.list', {});
    const frame = children[1]!.frames.at(-1)!;
    expect(frame.params).toEqual({ archived: 'exclude' });
    children[1]!.respond(frame.id, { sessions: ['recovered'] });
    await expect(fresh).resolves.toEqual({ sessions: ['recovered'] });
    expect(supervisor.getStatus().state).toBe('ready');
  });

  it.each([
    'prompt.submit',
    'session.submit',
    'session.create',
    'session.resume',
    'turn.run',
    'hub.install',
    'install.runtime',
    'model.auth.start',
    'skills.install',
  ])('exempts %s beyond both the old transport timeout and the ordinary fuse', async (method) => {
    expect(isOriaCoreRpcTimeoutExempt(method)).toBe(true);
    const { supervisor, children } = await gateway(10);
    const pending = supervisor.request(method as OriaCoreRpcMethod, {});
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(60_001);
    expect(settled).toBe(false);
    expect(children[0]!.kill).not.toHaveBeenCalled();
    const frame = children[0]!.frames.at(-1)!;
    children[0]!.respond(frame.id, { ok: true });
    await expect(pending).resolves.toEqual({ ok: true });
    await supervisor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['success', 'rpc-error', 'stop', 'timeout'] as const)(
    'cleans request and transport timers after %s',
    async (outcome) => {
      const { supervisor, children } = await gateway(10);
      const baseline = vi.getTimerCount();
      const pending = supervisor.request('model.options', {});
      const observed = pending.catch((error: Error) => error);
      expect(vi.getTimerCount()).toBe(baseline + 2);
      const frame = children[0]!.frames.at(-1)!;
      if (outcome === 'success') children[0]!.respond(frame.id, { ok: true });
      if (outcome === 'rpc-error')
        children[0]!.emitFrame({
          id: frame.id,
          error: { code: -32000, message: 'rejected by gateway' },
        });
      if (outcome === 'stop') await supervisor.stop();
      if (outcome === 'timeout') await vi.advanceTimersByTimeAsync(10);
      const result = await observed;
      if (outcome !== 'success') expect(result).toBeInstanceOf(Error);
      if (outcome === 'success' || outcome === 'rpc-error') {
        expect(vi.getTimerCount()).toBe(baseline);
        expect(children[0]!.kill).not.toHaveBeenCalled();
      }
      await supervisor.stop();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_001);
      expect(children).toHaveLength(1);
    }
  );

  it('rejects other pending requests when the transport is wedged and kills only once', async () => {
    const { supervisor, children } = await gateway(10);
    const ordinary = supervisor.request('session.list', {}).catch((error: Error) => error);
    const exempt = supervisor.request('prompt.submit', {}).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(10);
    expect((await ordinary).message).toContain('session.list timed out');
    expect((await exempt).message).toContain('session.list timed out');
    expect(children[0]!.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    await supervisor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears old request fuses across stop/start so they cannot kill a replacement', async () => {
    const { supervisor, children } = await gateway(10);
    const old = supervisor.request('model.options', {}).catch((error: Error) => error);
    await supervisor.stop();
    expect(await old).toBeInstanceOf(Error);
    const restarted = supervisor.start();
    children[1]!.ready();
    await restarted;
    await vi.advanceTimersByTimeAsync(11);
    expect(children[1]!.kill).not.toHaveBeenCalled();
    expect(supervisor.getStatus().state).toBe('ready');
  });
});

describe('bounded session metadata', () => {
  it('evicts oldest keys on insert without turning updates into LRU refreshes', () => {
    const map = new BoundedSessionMetadataMap<number>(() => false);
    for (let i = 0; i < 500; i++) map.set(String(i), i);
    map.set('0', 1000);
    map.set('500', 500);
    expect(map.size).toBe(500);
    expect(map.has('0')).toBe(false);
    expect(map.keys().next().value).toBe('1');
  });

  it('preserves live metadata even when live entries alone exceed the cap, then trims', () => {
    const protectedIds = new Set(Array.from({ length: 501 }, (_, i) => String(i)));
    const map = new BoundedSessionMetadataMap<number>((id) => protectedIds.has(id));
    for (let i = 0; i < 501; i++) map.set(String(i), i);
    expect(map.size).toBe(501);
    map.set('historical', 1);
    expect(map.has('historical')).toBe(false);
    expect(map.has('0')).toBe(true);
    protectedIds.delete('0');
    protectedIds.delete('1');
    map.set('new', 1);
    expect(map.size).toBe(500);
    expect(map.has('0')).toBe(false);
    expect(map.has('1')).toBe(false);
    expect(map.has('2')).toBe(true);
  });

  it('wires bounded maps into the service and protects public, stored and durable live aliases', async () => {
    const cwd = await directory();
    let releaseClose!: () => void;
    const closeResponse = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    const maps = new Set<BoundedSessionMetadataMap<unknown>>();
    const original = BoundedSessionMetadataMap.prototype.set;
    vi.spyOn(BoundedSessionMetadataMap.prototype, 'set').mockImplementation(function (key, value) {
      maps.add(this);
      return original.call(this, key, value);
    });
    const port = {
      getStatus: () => ({ state: 'ready', version: 'test', commit: 'test' }),
      onGatewayEvent: () => () => {},
      onStatus: () => () => {},
      stop: async () => {},
      request: vi.fn(async (method: string) => {
        if (method === 'session.close') return closeResponse;
        if (method === 'session.create')
          return {
            session_id: 'live',
            stored_session_id: 'stored',
            workspace_kind: 'project',
            project_id: 'project',
            cwd,
            info: { profile_name: 'writer' },
          };
        if (method === 'session.list')
          return {
            sessions: Array.from({ length: 600 }, (_, i) => ({
              session_id: `history-${i}`,
              workspace_kind: 'projectless',
              profile: 'writer',
            })),
          };
        return {};
      }),
    } as unknown as OriaCoreSupervisorPort;
    const service = createOriaCoreRuntimeService(port);
    try {
      await service.createSession(1, { workspaceKind: 'project', projectId: 'project', cwd });
      // Cwd, workspace kind, project id and profile caches all participate.
      expect(maps.size).toBe(4);
      for (const map of maps) {
        const liveValue = map.get('live');
        map.set('stored', liveValue);
        map.set('writer\0stored', liveValue);
        for (let i = 0; i < 600; i++) map.set(`stale-${i}`, liveValue);
        expect(map.size).toBe(500);
        expect(map.has('stale-0')).toBe(false);
        for (const id of ['live', 'stored', 'writer\0stored']) expect(map.has(id)).toBe(true);
      }
      const listed = await service.listSessions(1);
      expect(listed).toHaveLength(600);
      for (const map of maps) {
        expect(map.size).toBe(500);
        expect(map.has('live')).toBe(true);
        expect(map.has('stored')).toBe(true);
        expect(map.has('writer\0stored')).toBe(true);
      }
      // closeSession removes the last renderer owner before awaiting the RPC.
      // The still-bound session and its aliases must survive that interval.
      const closing = service.closeSession(1, 'live');
      for (const map of maps) {
        for (let i = 0; i < 600; i++) map.set(`closing-${i}`, null);
        for (const id of ['live', 'stored', 'writer\0stored']) expect(map.has(id)).toBe(true);
      }
      releaseClose();
      await closing;
      for (const map of maps) {
        for (let i = 0; i < 600; i++) map.set(`closed-${i}`, null);
        for (const id of ['live', 'stored', 'writer\0stored']) expect(map.has(id)).toBe(false);
        expect(map.size).toBe(500);
      }
    } finally {
      releaseClose();
      await service.shutdown();
    }
  });
});

describe('telemetry opt-out', () => {
  it.each(['1', 'true', 'TRUE'])('skips initialization for env=%s', async (value) => {
    telemetry.directory = await directory();
    vi.stubEnv('NEWCC_DISABLE_TELEMETRY', value);
    initSentryMain();
    expect(telemetry.init).not.toHaveBeenCalled();
  });
  it.each([
    ['{"telemetryEnabled":false}', false],
    ['{"telemetryEnabled":true}', true],
    ['{}', true],
    ['null', true],
    ['invalid json', true],
  ] as const)('reads the existing settings file %s', async (json, enabled) => {
    telemetry.directory = await directory();
    vi.stubEnv('NEWCC_DISABLE_TELEMETRY', '0');
    await writeFile(join(telemetry.directory, 'model-settings.json'), json);
    initSentryMain();
    expect(telemetry.init).toHaveBeenCalledTimes(enabled ? 1 : 0);
  });
  it('keeps the existing initialization when settings do not exist', async () => {
    telemetry.directory = await directory();
    vi.stubEnv('NEWCC_DISABLE_TELEMETRY', '');
    initSentryMain();
    expect(telemetry.init).toHaveBeenCalledOnce();
  });
});

describe('core turn contract live wiring and parity', () => {
  it('preserves the exported Workbench projection, including empty and case-sensitive profiles', () => {
    const sessions = [undefined, null, '', 'default', 'DEFAULT', 'writer'].map(
      (oriaCoreProfile, i) => ({
        id: `s${i}`,
        oriaCoreProfile,
      })
    ) as ChatSession[];
    for (const inspected of [null, 's4', 's5', 'missing']) {
      for (const active of [null, 's4', 's5', 'missing']) {
        const legacy = sessions.filter(
          (session) =>
            !session.oriaCoreProfile ||
            session.oriaCoreProfile === 'default' ||
            session.id === inspected ||
            session.id === active
        );
        expect(projectOriaCoreWorkbenchSessions(sessions, inspected, active)).toEqual(legacy);
      }
    }
    expect(projectOriaCoreWorkbenchSessions(sessions, null)).toEqual(sessions.slice(0, 4));
  });
  it('matches legacy composer authority for draft, idle and historical session identities', () => {
    for (const isDraft of [false, true]) {
      for (const draftProfile of [null, 'draft']) {
        for (const profile of [null, 'writer']) {
          for (const activeSession of [null, { publicSessionId: 'history', profile }]) {
            const input = { isDraft, draftProfile, activeSession, activeProfile: 'global' };
            const { sessionId, profile: authorityProfile } = resolveCoreTurnAuthority(input);
            expect({ sessionId, profile: authorityProfile }).toEqual(
              resolveComposerModelAuthority({ ...input, hasDraft: isDraft })
            );
          }
        }
      }
    }
  });
  it('uses the shared resolvers in live shell/submit code while preserving empty preflight', async () => {
    const shell = await readFile('src/modules/oria-shell/components/OriaCoreChatShell.tsx', 'utf8');
    const models = await readFile(
      'src/modules/oria-shell/hooks/useOriaCoreShellModelSelection.ts',
      'utf8'
    );
    const sessions = await readFile(
      'src/modules/oria-shell/hooks/useOriaCoreShellSessions.ts',
      'utf8'
    );
    const submit = await readFile(
      'src/modules/oria-shell/hooks/useOriaCoreComposerSubmit.ts',
      'utf8'
    );
    expect(shell).toContain('useOriaCoreShellModelSelection(');
    expect(shell).toContain('useOriaCoreShellSessions(');
    expect(models).toMatch(/sessionId: composerSessionId\s*}\s*=\s*resolveCoreTurnAuthority\(/);
    expect(shell).not.toContain('resolveComposerModelAuthority');
    expect(models).not.toContain('resolveComposerModelAuthority');
    expect(sessions).toContain('isSessionVisibleInWorkbench(');
    expect(submit.match(/resolveTurnSubmitReadiness\(\{/g)).toHaveLength(2);
    for (const text of ['', '  ', '\n', 'hello']) {
      expect(resolveTurnSubmitReadiness({ runtimeState: 'ready', text }) === 'blocked_empty').toBe(
        !text.trim()
      );
    }
  });
});
