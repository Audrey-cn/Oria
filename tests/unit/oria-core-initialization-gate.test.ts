import { describe, it, expect, vi } from 'vitest';
import {
  gateOriaCoreInitialization,
  waitForOriaCoreCalls,
} from '../../electron/modules/oria-engine/initialization-gate';
import type { OriaCoreRuntimeService } from '../../electron/modules/oria-engine/service-types';

describe('Hermes first-run gate', () => {
  it('does not initialize or allow REST/ops/chat before a choice', async () => {
    let initialized = false;
    const start = vi.fn(async () => ({ state: 'ready' }));
    const operation = vi.fn();
    const service = {
      initialize: start,
      getStatus: () => ({ state: 'stopped' }),
      listSessions: operation,
      runOps: operation,
      listHubSkills: operation,
      onStatus: vi.fn(() => () => undefined),
      shutdown: vi.fn(),
    } as unknown as OriaCoreRuntimeService;
    const gated = gateOriaCoreInitialization(service, { status: async () => ({ initialized }) });
    expect(await gated.initialize()).toEqual({ state: 'stopped' });
    for (const invoke of [
      () => gated.listSessions(),
      () => gated.runOps({ action: 'doctor' }),
      () => gated.listHubSkills({}),
    ]) {
      await expect(invoke()).rejects.toThrow('ORIA_CORE_INITIALIZATION_REQUIRED');
    }
    expect(start).not.toHaveBeenCalled();
    expect(operation).not.toHaveBeenCalled();
    initialized = true;
    await gated.initialize();
    expect(start).toHaveBeenCalledOnce();
    await gated.listSessions();
    expect(operation).toHaveBeenCalledOnce();
  });
  it('revokes a renderer before a delayed gate can dispatch its old calls, and drains cleanup', async () => {
    let allow!: (value: { initialized: boolean }) => void;
    const delayed = new Promise<{ initialized: boolean }>((resolve) => {
      allow = resolve;
    });
    const status = vi.fn(async () => ({ initialized: true })).mockReturnValueOnce(delayed);
    let finishRelease!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      finishRelease = resolve;
    });
    const releaseOwner = vi.fn(() => cleanup);
    const reconcileProfileHandoffs = vi.fn(async () => 'replacement');
    const gated = gateOriaCoreInitialization(
      { releaseOwner, reconcileProfileHandoffs } as unknown as OriaCoreRuntimeService,
      { status }
    );
    const stale = gated.reconcileProfileHandoffs(24);
    const release = gated.releaseOwner(24);
    expect(releaseOwner).toHaveBeenCalledWith(24);
    await expect(gated.reconcileProfileHandoffs(24)).resolves.toBe('replacement');
    allow({ initialized: true });
    await expect(stale).rejects.toThrow(/invalidated after release/);
    expect(reconcileProfileHandoffs).toHaveBeenCalledExactlyOnceWith(24);
    const drained = vi.fn();
    const drain = waitForOriaCoreCalls(gated).then(drained);
    await Promise.resolve();
    expect(drained).not.toHaveBeenCalled();
    finishRelease();
    await Promise.all([drain, release]);
    expect(drained).toHaveBeenCalledOnce();
  });

  it('still revokes an owner when the gate is closed without allowing normal calls', async () => {
    const releaseOwner = vi.fn(async () => undefined);
    const listSessions = vi.fn();
    const gated = gateOriaCoreInitialization(
      { releaseOwner, listSessions } as unknown as OriaCoreRuntimeService,
      { status: async () => ({ initialized: false }) }
    );
    await gated.releaseOwner(24);
    expect(releaseOwner).toHaveBeenCalledExactlyOnceWith(24);
    await expect(gated.listSessions(24)).rejects.toThrow('ORIA_CORE_INITIALIZATION_REQUIRED');
    expect(listSessions).not.toHaveBeenCalled();
  });

  it('fails closed when status recovery fails', async () => {
    const start = vi.fn();
    const gated = gateOriaCoreInitialization(
      { initialize: start } as unknown as OriaCoreRuntimeService,
      {
        status: async () => {
          throw new Error('recovery needed');
        },
      }
    );
    await expect(gated.initialize()).rejects.toThrow('recovery needed');
    expect(start).not.toHaveBeenCalled();
  });
  it('turns the sync cwd accessors async (R9N-D01) so callers must await before fs/path use', async () => {
    const service = {
      getOwnedSessionCwd: vi.fn(() => '/native/cwd'),
      getOwnedProjectSessionCwd: vi.fn(() => '/native/project-cwd'),
    } as unknown as OriaCoreRuntimeService;
    const gated = gateOriaCoreInitialization(service, {
      status: async () => ({ initialized: true }),
    });
    // The gate wraps the historically synchronous accessors in the async call
    // envelope. The raw result is a Promise — handing it to fs/path APIs as a
    // string throws ERR_INVALID_ARG_TYPE (the R9N-D01 crash); callers must await.
    const sessionCwd = gated.getOwnedSessionCwd(1, 's1');
    expect(sessionCwd).toBeInstanceOf(Promise);
    expect(await sessionCwd).toBe('/native/cwd');
    const projectCwd = gated.getOwnedProjectSessionCwd(1, 's1');
    expect(projectCwd).toBeInstanceOf(Promise);
    expect(await projectCwd).toBe('/native/project-cwd');
  });
});

it('drains service calls already running before offline maintenance', async () => {
  let finish!: () => void;
  const running = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const operation = vi.fn(() => running);
  const service = gateOriaCoreInitialization(
    { listSessions: operation } as unknown as OriaCoreRuntimeService,
    { status: async () => ({ initialized: true }) }
  );
  const invocation = service.listSessions();
  await vi.waitFor(() => expect(operation).toHaveBeenCalledOnce());
  let drained = false;
  const draining = waitForOriaCoreCalls(service).then(() => {
    drained = true;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  finish();
  await invocation;
  await draining;
  expect(drained).toBe(true);
});
