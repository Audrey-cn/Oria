import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  InFlightRpcDeduper,
  stableJsonStringify,
} from '../../electron/modules/oria-engine/rpc-dedupe';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { OriaCoreRuntimeSupervisor } from '../../electron/modules/oria-engine/supervisor';
import { parseOriaCoreStarmapGraphPayload } from '../../electron/modules/oria-engine/starmap-graph';
import {
  isSessionVisibleInWorkbench,
  resolveCoreTurnAuthority,
  resolveTurnSubmitReadiness,
} from '../../src/modules/oria-shell/model/coreTurnContract';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

describe('InFlightRpcDeduper', () => {
  it.each([
    'session.list',
    'model.options',
    'profile.list',
    'projects.list',
    'toolsets.list',
    'skills.list',
    'mcp.list',
    'cron.list',
    'profiles.list',
    'newcc.profiles.catalog',
    'newcc.profiles.active.get',
    'projects.tree',
  ])('coalesces identical concurrent %s calls into the same promise', async (method) => {
    const deduper = new InFlightRpcDeduper();
    const response = deferred<string[]>();
    let roundtrips = 0;
    const dispatch = () => {
      roundtrips += 1;
      return response.promise;
    };
    const requests = Array.from({ length: 20 }, () =>
      deduper.run(method, { profile: null }, dispatch)
    );
    expect(requests.every((request) => request === requests[0])).toBe(true);
    expect(roundtrips).toBe(1);
    response.resolve(['fresh']);
    expect(await Promise.all(requests)).toEqual(Array.from({ length: 20 }, () => ['fresh']));
  });

  it('does not join a catalog from before or during a profile change', async () => {
    const deduper = new InFlightRpcDeduper();
    const response = deferred<string>();
    const read = () => deduper.run('newcc.profiles.catalog', {}, () => response.promise);
    const before = read();
    const write = deduper.run('newcc.profiles.active.set', {}, async () => true);
    const during = read();
    expect(during).not.toBe(before);
    await write;
    const after = read();
    expect(after).not.toBe(during);
    expect(read()).toBe(after);
    response.resolve('done');
    await Promise.all([before, during, after]);
  });

  it('canonicalizes nested object keys while preserving array order and JSON semantics', async () => {
    expect(stableJsonStringify({ z: undefined, b: [{ y: 2, x: 1 }], a: null })).toBe(
      '{"a":null,"b":[{"x":1,"y":2}]}'
    );
    const deduper = new InFlightRpcDeduper();
    const response = deferred<number>();
    const first = deduper.run(
      'model.options',
      { profile: 'writer', filter: { b: 2, a: 1 } },
      () => response.promise
    );
    const same = deduper.run('model.options', { filter: { a: 1, b: 2 }, profile: 'writer' }, () =>
      Promise.resolve(99)
    );
    const differentProfile = deduper.run(
      'model.options',
      { profile: null, filter: { a: 1, b: 2 } },
      () => Promise.resolve(2)
    );
    const differentMethod = deduper.run(
      'session.list',
      { profile: 'writer', filter: { a: 1, b: 2 } },
      () => Promise.resolve(3)
    );
    expect(same).toBe(first);
    expect(await differentProfile).toBe(2);
    expect(await differentMethod).toBe(3);
    response.resolve(1);
    expect(await first).toBe(1);
    expect(stableJsonStringify({ values: [1, 2] })).not.toBe(
      stableJsonStringify({ values: [2, 1] })
    );
  });

  it('fetches fresh data after successful settlement', async () => {
    const deduper = new InFlightRpcDeduper();
    expect(await deduper.run('session.list', {}, () => Promise.resolve('old'))).toBe('old');
    expect(await deduper.run('session.list', {}, () => Promise.resolve('fresh'))).toBe('fresh');
  });

  it.each([
    'session.create',
    'session.submit',
    'session.mutate',
    'model.set',
    'approval.respond',
    'prompt.submit',
    'unknown.list',
  ])('never coalesces %s', async (method) => {
    const deduper = new InFlightRpcDeduper();
    let roundtrips = 0;
    const dispatch = () => Promise.resolve(++roundtrips);
    const first = deduper.run(method, {}, dispatch);
    const second = deduper.run(method, {}, dispatch);
    expect(first).not.toBe(second);
    expect(await Promise.all([first, second])).toEqual([1, 2]);
  });

  it('releases failed and synchronously throwing requests for retry', async () => {
    const deduper = new InFlightRpcDeduper();
    const response = deferred<number>();
    const first = deduper.run('session.list', {}, () => response.promise);
    expect(deduper.run('session.list', {}, () => Promise.resolve(99))).toBe(first);
    const failed = expect(first).rejects.toThrow('gateway failed');
    response.reject(new Error('gateway failed'));
    await failed;
    await expect(
      deduper.run('session.list', {}, () => {
        throw new Error('write failed');
      })
    ).rejects.toThrow('write failed');
    expect(await deduper.run('session.list', {}, () => Promise.resolve(2))).toBe(2);
  });

  it.each(['resolve', 'reject'] as const)(
    'clears on reset and fences late %s cleanup from a replacement request',
    async (settle) => {
      const deduper = new InFlightRpcDeduper();
      const old = deferred<string>();
      const fresh = deferred<string>();
      const first = deduper.run('session.list', {}, () => old.promise);
      const observed = first.catch(() => 'failed');
      deduper.clear();
      const replacement = deduper.run('session.list', {}, () => fresh.promise);
      expect(replacement).not.toBe(first);
      if (settle === 'resolve') old.resolve('old');
      else old.reject(new Error('old gateway exited'));
      await observed;
      expect(deduper.run('session.list', {}, () => Promise.resolve('wrong'))).toBe(replacement);
      fresh.resolve('fresh');
      expect(await replacement).toBe('fresh');
    }
  );
});

class ManualGateway extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  exitCode: number | null = null;
  readonly frames: Array<{ id: string; method: string; params: Record<string, unknown> }> = [];
  readonly stdin = {
    writable: true,
    write: (line: string) => {
      this.frames.push(JSON.parse(line));
    },
    end: () => this.kill(),
  };
  readonly pid = 9111;
  ready() {
    this.emitFrame({ method: 'event', params: { type: 'gateway.ready', payload: {} } });
  }
  emitFrame(frame: unknown) {
    this.stdout.emit(
      'data',
      Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', ...(frame as object) })}\n`)
    );
  }
  kill() {
    if (this.exitCode === null) {
      this.exitCode = 0;
      this.emit('exit', 0, null);
    }
    return true;
  }
  requests() {
    return this.frames.filter((frame) => frame.method === 'session.list');
  }
  respond(result: unknown) {
    this.emitFrame({ id: this.requests().at(-1)!.id, result });
  }
}
const supervisors: Array<{ supervisor: OriaCoreRuntimeSupervisor; directory: string }> = [];
afterEach(async () => {
  for (const { supervisor, directory } of supervisors.splice(0)) {
    await supervisor.stop({ graceMs: 0 });
    // Crash reports are deliberately written in the background by the runtime.
    // Drain that owned work before removing the fixture's home directory.
    await (supervisor as unknown as { forensicsTail: Promise<void> }).forensicsTail;
    await rm(directory, { force: true, recursive: true });
  }
});

it.each(['stop', 'crash'] as const)(
  'coalesces supervisor reads before readiness and refreshes after %s/start',
  async (transition) => {
    const directory = await mkdtemp(join(tmpdir(), 'wave11a-dedupe-'));
    const children: ManualGateway[] = [];
    const supervisor = new OriaCoreRuntimeSupervisor({
      paths: {
        manifestPath: '/runtime/manifest.json',
        sourceRoot: '/runtime/source',
        pythonExecutable: '/runtime/python',
        workingDirectory: '/runtime/source',
      },
      identity: { version: 'test', commit: 'test' },
      instance: resolveNewCCOriaCoreInstance({ userDataPath: directory }),
      environment: {},
      autoRestart: false,
      processFactory: {
        spawn() {
          const child = new ManualGateway();
          children.push(child);
          return child as never;
        },
      },
    });
    supervisors.push({ supervisor, directory });
    const started = supervisor.start();
    const first = supervisor.request('session.list', {});
    const second = supervisor.request('session.list', {});
    expect(second).toBe(first);
    expect(children[0]!.requests()).toHaveLength(0);
    children[0]!.ready();
    await started;
    expect(children[0]!.requests()).toHaveLength(1);
    expect(children[0]!.requests()[0]!.params).toEqual({ archived: 'exclude' });
    expect(supervisor.request('session.list', {})).toBe(first);
    children[0]!.respond({ sessions: ['old'] });
    expect(await first).toEqual({ sessions: ['old'] });
    const interrupted = supervisor
      .request('session.list', {})
      .catch((error: Error) => error.message);
    if (transition === 'stop') await supervisor.stop();
    else {
      children[0]!.kill();
      expect(supervisor.getStatus().state).toBe('crashed');
    }
    expect(await interrupted).toMatch(/stopped|exited/);
    const restarted = supervisor.start();
    const fresh = supervisor.request('session.list', {});
    children[1]!.ready();
    await restarted;
    expect(children[1]!.requests()).toHaveLength(1);
    children[1]!.respond({ sessions: ['fresh'] });
    expect(await fresh).toEqual({ sessions: ['fresh'] });
  }
);

const emptyGraph = { nodes: [], edges: [], clusters: [], memory: [], stats: {} };

it('keeps reads waiting for automatic restart coalesced through the replacement startup', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wave11a-restart-dedupe-'));
  const children: ManualGateway[] = [];
  const replacementSpawned = deferred<ManualGateway>();
  const supervisor = new OriaCoreRuntimeSupervisor({
    paths: {
      manifestPath: '/runtime/manifest.json',
      sourceRoot: '/runtime/source',
      pythonExecutable: '/runtime/python',
      workingDirectory: '/runtime/source',
    },
    identity: { version: 'test', commit: 'test' },
    instance: resolveNewCCOriaCoreInstance({ userDataPath: directory }),
    environment: {},
    restartPolicy: { backoffMs: [1], maxRestarts: 1 },
    processFactory: {
      spawn() {
        const child = new ManualGateway();
        children.push(child);
        if (children.length === 2) replacementSpawned.resolve(child);
        return child as never;
      },
    },
  });
  supervisors.push({ supervisor, directory });
  const started = supervisor.start();
  children[0]!.ready();
  await started;
  children[0]!.kill();
  expect(supervisor.getStatus().state).toBe('restarting');
  const waiting = supervisor.request('session.list', {});
  // Observe failures even when the identity assertion detects a regression.
  void waiting.catch(() => undefined);
  const replacement = await replacementSpawned.promise;
  expect(supervisor.getStatus().state).toBe('starting');
  const duringStartup = supervisor.request('session.list', {});
  void duringStartup.catch(() => undefined);
  expect(duringStartup).toBe(waiting);
  replacement.ready();
  await Promise.resolve();
  expect(replacement.requests()).toHaveLength(1);
  replacement.respond({ sessions: ['recovered'] });
  expect(await waiting).toEqual({ sessions: ['recovered'] });
});

describe('starmap optional sections', () => {
  it.each([
    {},
    null,
    undefined,
    { nodes: [] },
    { memory: [] },
    { edges: [], stats: { density: 0 } },
  ])('defaults absent sections for %j', (payload) => {
    expect(parseOriaCoreStarmapGraphPayload(payload)).toEqual({
      ...emptyGraph,
      ...(payload ?? {}),
    });
  });
  it('preserves a full graph and the learning producer memory fingerprint', () => {
    const graph = {
      nodes: [
        {
          id: 'memory-1',
          label: 'Preference',
          kind: 'memory',
          memorySource: 'profile',
          timestamp: null,
          category: 'memory',
          useCount: 0,
          state: 'active',
          createdBy: null,
          pinned: false,
        },
      ],
      edges: [{ source: 'memory-1', target: 'memory-1' }],
      clusters: [{ category: 'memory', count: 1 }],
      memory: [
        { source: 'profile', title: 'Preference', body: 'Brief answers', fingerprint: 'abc123' },
      ],
      stats: { density: 0.5 },
    };
    expect(parseOriaCoreStarmapGraphPayload(graph)).toEqual(graph);
  });
  it.each([false, 7, 'invalid', [], { nodes: null }, { nodes: [{ id: 'bad' }] }])(
    'rejects malformed graph data %j',
    (payload) => {
      expect(() => parseOriaCoreStarmapGraphPayload(payload)).toThrow(
        /invalid learning graph payload/
      );
    }
  );
});

const idleAuthority = {
  isDraft: false,
  draftProfile: null,
  activeSession: null,
  activeProfile: 'writer',
} as const;
describe('core turn authority', () => {
  it('preserves a default-profile active session despite a named global profile', () => {
    expect(
      resolveCoreTurnAuthority({
        ...idleAuthority,
        activeSession: { sessionId: 'default-session', profile: null },
      })
    ).toEqual({
      mode: 'session',
      sessionId: 'default-session',
      profile: null,
      canMutateSessionModel: true,
    });
  });
  it('uses a named active session and accepts composer public identities', () => {
    expect(
      resolveCoreTurnAuthority({
        ...idleAuthority,
        activeSession: { publicSessionId: 'session-1', profile: 'planner' },
      })
    ).toEqual({
      mode: 'session',
      sessionId: 'session-1',
      profile: 'planner',
      canMutateSessionModel: true,
    });
  });
  it.each([null, 'draft-profile'])(
    'gives a draft with profile %j precedence over the historical session',
    (draftProfile) => {
      expect(
        resolveCoreTurnAuthority({
          ...idleAuthority,
          isDraft: true,
          draftProfile,
          activeSession: { sessionId: 'old-session', profile: 'old-profile' },
        })
      ).toEqual({
        mode: 'draft',
        sessionId: null,
        profile: draftProfile,
        canMutateSessionModel: false,
      });
    }
  );
  it.each([null, 'writer'])('uses the global profile %j only when idle', (activeProfile) => {
    expect(resolveCoreTurnAuthority({ ...idleAuthority, activeProfile })).toEqual({
      mode: 'idle',
      sessionId: null,
      profile: activeProfile,
      canMutateSessionModel: false,
    });
  });
});

describe('Workbench session visibility', () => {
  it.each([null, 'default', 'DEFAULT'])(
    'includes default profile %j independently of the global profile',
    (profile) => {
      expect(isSessionVisibleInWorkbench({ sessionId: 's', profile }, {})).toBe(true);
    }
  );
  it('shows an active non-default session and hides unrelated non-default sessions', () => {
    expect(
      isSessionVisibleInWorkbench(
        { sessionId: 'active', profile: 'writer' },
        { activeSessionId: 'active' }
      )
    ).toBe(true);
    expect(
      isSessionVisibleInWorkbench(
        { sessionId: 'other', profile: 'writer' },
        { activeSessionId: 'active' }
      )
    ).toBe(false);
  });
  it('excludes active/default bot-owned sessions until explicitly inspected', () => {
    const session = { sessionId: 'bot', profile: null, discoveryOwner: 'bot' as const };
    expect(isSessionVisibleInWorkbench(session, { activeSessionId: 'bot' })).toBe(false);
    expect(isSessionVisibleInWorkbench(session, { inspectedBotSessionId: 'bot' })).toBe(true);
  });
  it('recognizes canonical Bot identity, caller-projected descendants and product session identity', () => {
    expect(
      isSessionVisibleInWorkbench(
        {
          sessionId: 'bot',
          storedSessionId: 'raw',
          profile: null,
          workspaceKind: 'projectless',
          canonicalSessionId: 'raw',
        },
        {}
      )
    ).toBe(false);
    expect(
      isSessionVisibleInWorkbench(
        { sessionId: 'child', profile: null },
        { botOwnedSessionIds: new Set(['child']) }
      )
    ).toBe(false);
    expect(
      isSessionVisibleInWorkbench(
        { id: 'inspected', oriaCoreProfile: 'writer', discoveryOwner: 'bot' },
        { inspectedBotSessionId: 'inspected' }
      )
    ).toBe(true);
    expect(
      isSessionVisibleInWorkbench(
        { sessionId: 'bot', profile: null, discoveryOwner: 'bot' },
        { inspectedBotSessionId: 'different' }
      )
    ).toBe(false);
  });
});

describe('turn submit readiness', () => {
  const ready = { runtimeState: 'ready' as const, text: 'Hello', modelConfigured: true };
  it('allows configured submissions even when advisory capability UI is stale', () => {
    const input = { ...ready, capabilities: { canSubmit: false }, capabilityLoading: true };
    expect(resolveTurnSubmitReadiness(input)).toBe('ready');
  });
  it.each([null, undefined])(
    'does not mistake an unresolved model catalog %j for an unconfigured model',
    (modelConfigured) => {
      expect(resolveTurnSubmitReadiness({ ...ready, modelConfigured })).toBe('ready');
    }
  );
  it('blocks a known unconfigured model', () => {
    expect(resolveTurnSubmitReadiness({ ...ready, modelConfigured: false })).toBe(
      'blocked_unconfigured_model'
    );
  });
  it.each(['stopped', 'starting', 'stopping', 'restarting', 'crashed', 'invalid'] as const)(
    'blocks runtime state %s',
    (runtimeState) => {
      expect(resolveTurnSubmitReadiness({ ...ready, runtimeState })).toBe(
        'blocked_runtime_not_ready'
      );
    }
  );
  it.each(['', '   ', '\n\t'])('blocks empty content %j', (text) => {
    expect(resolveTurnSubmitReadiness({ ...ready, text })).toBe('blocked_empty');
  });
  it('allows attachment-only input and has deterministic empty/runtime/model precedence', () => {
    expect(resolveTurnSubmitReadiness({ ...ready, text: '', attachmentCount: 1 })).toBe('ready');
    expect(
      resolveTurnSubmitReadiness({ runtimeState: 'stopped', text: '', modelConfigured: false })
    ).toBe('blocked_empty');
    expect(
      resolveTurnSubmitReadiness({ ...ready, runtimeState: 'stopped', modelConfigured: false })
    ).toBe('blocked_runtime_not_ready');
  });
});
