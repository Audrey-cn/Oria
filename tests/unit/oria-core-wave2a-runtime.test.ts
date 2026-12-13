import { describe, expect, it } from 'vitest';

import type {
  OriaCoreGatewayEvent,
  OriaCoreHostEvent,
  OriaCoreRuntimeStatus,
} from '../../electron/modules/oria-engine';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import { historyMessage, sessionSummary } from '../../electron/modules/oria-engine/service-parsers';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';

const runtimeIdentity = { version: 'fixture-version', commit: 'fixture-commit' };
const processExit = { code: 'ORIA_CORE_PROCESS_EXIT', message: 'exit 9', exitCode: 9 };

function stubSupervisor(
  options: {
    profiles?: unknown;
    sessions?: unknown[];
    hiddenSessions?: unknown[];
    rejectHidden?: boolean;
  } = {}
) {
  const statusListeners = new Set<(status: OriaCoreRuntimeStatus) => void>();
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const port: OriaCoreSupervisorPort = {
    start: async () => ({ state: 'ready', ...runtimeIdentity }),
    getStatus: () => ({ state: 'ready', ...runtimeIdentity }),
    async request<T>(method, params) {
      requests.push({ method, params });
      if (method === 'session.create') {
        return {
          session_id: 's1',
          stored_session_id: 's1',
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          info: { cwd: process.cwd() },
        } as T;
      }
      if (method === 'session.list') {
        if (params.include_hidden === true && options.rejectHidden) {
          throw new Error('Legacy host refuses hidden session listing');
        }
        return {
          sessions:
            (params.include_hidden === true ? options.hiddenSessions : undefined) ??
            options.sessions ??
            [],
        } as T;
      }
      if (method === 'profiles.list' && options.profiles !== undefined)
        return options.profiles as T;
      if (method === 'prompt.submit') return { accepted: true } as T;
      throw new Error(`Unexpected fixture request: ${method}`);
    },
    authorizeManagedWorktree: async () => {
      throw new Error('Unexpected worktree authorization');
    },
    stop: async () => undefined,
    onGatewayEvent: (_listener: (event: OriaCoreGatewayEvent) => void) => () => undefined,
    onStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
  };
  return {
    port,
    requests,
    emitStatus(status: OriaCoreRuntimeStatus) {
      for (const listener of statusListeners) listener(status);
    },
  };
}

describe('Wave 2A runtime payload preservation', () => {
  const storedSession = (profile: string | null, overrides: Record<string, unknown> = {}) => ({
    id: 'canonical-root',
    session_id: 'live-tip',
    stored_session_id: 'live-tip',
    resolved_id: 'live-tip',
    profile,
    workspace_kind: 'projectless',
    project_id: null,
    cwd: null,
    ...overrides,
  });
  const nativeProfile = (name: string, sessionFields: Record<string, unknown>) => ({
    name,
    path: `/profiles/${name}`,
    is_default: name === 'default',
    skill_count: 0,
    has_avatar: false,
    ...sessionFields,
  });

  it('bridges the native canonical root and tip across compressed session listing identities', async () => {
    const stub = stubSupervisor({
      profiles: {
        profiles: [
          nativeProfile('default', {
            canonical_session: { id: 'default-root', resolved_id: 'default-tip' },
          }),
          nativeProfile('work', {
            canonical_session: { id: 'canonical-root', resolved_id: 'live-tip' },
            preferred_session: { id: 'legacy-root', resolved_id: 'legacy-tip' },
          }),
          nativeProfile('other', { canonical_session: null }),
        ],
      },
      sessions: [
        storedSession('work', { running: true }),
        storedSession(null, {
          id: 'default-root',
          session_id: 'default-tip',
          stored_session_id: 'default-tip',
          resolved_id: 'default-tip',
        }),
        storedSession('other'),
      ],
    });

    const sessions = await createOriaCoreRuntimeService(stub.port).listSessions(9);

    expect(sessions).toHaveLength(3);
    expect(sessions[0]).toMatchObject({
      profile: 'work',
      storedSessionId: 'live-tip',
      canonicalSessionId: 'canonical-root',
      canonicalSessionResolvedId: 'live-tip',
      running: true,
    });
    expect(sessions[0].sessionId).toBe('oria-core-profile:work:live-tip');
    expect(sessions[1]).toMatchObject({
      profile: null,
      storedSessionId: 'default-tip',
      canonicalSessionId: 'default-root',
      canonicalSessionResolvedId: 'default-tip',
    });
    expect(sessions[0].sessionId).not.toBe(sessions[1].sessionId);
    expect(sessions[2]).not.toHaveProperty('canonicalSessionId');
    expect(sessions[2]).not.toHaveProperty('canonicalSessionResolvedId');
    expect(stub.requests.filter(({ method }) => method === 'session.list')).toEqual([
      { method: 'session.list', params: {} },
      { method: 'session.list', params: { profile: 'work' } },
      { method: 'session.list', params: { profile: 'other' } },
    ]);
  });

  it('recovers only missing hidden canonical chats and deduplicates their profile-scoped identities', async () => {
    const canonical = storedSession('work', { hidden: true });
    const stub = stubSupervisor({
      profiles: {
        profiles: [
          nativeProfile('work', {
            canonical_session: { id: 'canonical-root', resolved_id: 'live-tip' },
          }),
        ],
      },
      sessions: [
        storedSession('work', {
          id: 'ordinary-root',
          session_id: 'ordinary-tip',
          stored_session_id: 'ordinary-tip',
          resolved_id: 'ordinary-tip',
        }),
      ],
      hiddenSessions: [
        { ...canonical, workspace_kind: 'invalid' },
        storedSession('work', {
          id: 'unrelated-hidden',
          session_id: 'unrelated-hidden',
          stored_session_id: 'unrelated-hidden',
          resolved_id: 'unrelated-hidden',
          hidden: true,
        }),
        storedSession('other', { hidden: true }),
        { ...canonical, archived: true },
        canonical,
        canonical,
      ],
    });

    const sessions = await createOriaCoreRuntimeService(stub.port).listSessions(9, {
      profile: 'work',
    });

    expect(sessions).toHaveLength(2);
    expect(sessions[1]).toMatchObject({
      profile: 'work',
      sessionId: 'oria-core-profile:work:live-tip',
      storedSessionId: 'live-tip',
      canonicalSessionId: 'canonical-root',
      canonicalSessionResolvedId: 'live-tip',
    });
    expect(stub.requests.filter(({ method }) => method === 'session.list')).toEqual([
      { method: 'session.list', params: { profile: 'work' } },
      { method: 'session.list', params: { profile: 'work', include_hidden: true } },
    ]);
  });

  it('replaces an archived primary snapshot with the recovered active canonical row', async () => {
    const stub = stubSupervisor({
      profiles: {
        profiles: [
          nativeProfile('work', {
            canonical_session: { id: 'canonical-root', resolved_id: 'live-tip' },
          }),
        ],
      },
      sessions: [storedSession('work', { archived: true })],
      hiddenSessions: [storedSession('work', { archived: false })],
    });

    const sessions = await createOriaCoreRuntimeService(stub.port).listSessions(9, {
      archived: 'include',
    });

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ storedSessionId: 'live-tip', archived: false });
  });

  it('does not recover missing canonical chats outside the requested profile', async () => {
    const stub = stubSupervisor({
      profiles: {
        profiles: [
          nativeProfile('other', {
            canonical_session: { id: 'other-root', resolved_id: 'other-tip' },
          }),
        ],
      },
      sessions: [storedSession('work')],
      hiddenSessions: [storedSession('other')],
    });

    const sessions = await createOriaCoreRuntimeService(stub.port).listSessions(9, {
      profile: 'work',
    });

    expect(sessions).toHaveLength(1);
    expect(stub.requests.filter(({ method }) => method === 'session.list')).toEqual([
      { method: 'session.list', params: { profile: 'work' } },
    ]);
  });

  it('keeps archived-only listings free of active canonical recovery', async () => {
    const stub = stubSupervisor({
      profiles: {
        profiles: [
          nativeProfile('work', {
            canonical_session: { id: 'canonical-root', resolved_id: 'live-tip' },
          }),
        ],
      },
      hiddenSessions: [storedSession('work')],
    });

    expect(
      await createOriaCoreRuntimeService(stub.port).listSessions(9, {
        archived: 'only',
        profile: 'work',
      })
    ).toEqual([]);
    expect(stub.requests.filter(({ method }) => method === 'session.list')).toEqual([
      { method: 'session.list', params: { archived: 'only', profile: 'work' } },
    ]);
  });

  it('keeps ordinary sessions available when a legacy host rejects hidden canonical recovery', async () => {
    const stub = stubSupervisor({
      profiles: {
        profiles: [
          nativeProfile('work', {
            canonical_session: { id: 'missing-root', resolved_id: 'missing-tip' },
          }),
        ],
      },
      sessions: [storedSession('work')],
      rejectHidden: true,
    });

    const sessions = await createOriaCoreRuntimeService(stub.port).listSessions(9);

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ storedSessionId: 'live-tip' });
    expect(stub.requests.filter(({ method }) => method === 'session.list')).toEqual([
      { method: 'session.list', params: {} },
      { method: 'session.list', params: { profile: 'work' } },
      { method: 'session.list', params: { include_hidden: true } },
    ]);
  });

  it('bridges a legacy preferred root when the roster predates canonical_session', async () => {
    const stub = stubSupervisor({
      profiles: {
        profiles: [
          nativeProfile('work', {
            preferred_session: { id: 'legacy-root', resolved_id: 'legacy-tip' },
          }),
        ],
      },
      sessions: [storedSession('work')],
    });

    expect(await createOriaCoreRuntimeService(stub.port).listSessions(9)).toEqual([
      expect.objectContaining({
        canonicalSessionId: 'legacy-root',
        canonicalSessionResolvedId: 'legacy-tip',
      }),
    ]);
  });

  it.each([undefined, null, '', 42, false])(
    'keeps canonical root without a resolved annotation or borrowed legacy tip (%j)',
    async (resolvedId) => {
      const stub = stubSupervisor({
        profiles: {
          profiles: [
            nativeProfile('work', {
              canonical_session: { id: 'canonical-root', resolved_id: resolvedId },
              preferred_session: { id: 'legacy-root', resolved_id: 'legacy-tip' },
            }),
          ],
        },
        sessions: [storedSession('work')],
      });

      const [session] = await createOriaCoreRuntimeService(stub.port).listSessions(9);

      expect(session).toMatchObject({ canonicalSessionId: 'canonical-root' });
      expect(session).not.toHaveProperty('canonicalSessionResolvedId');
    }
  );

  it.each([undefined, null, { profiles: ['legacy-profile-name'] }])(
    'keeps session listing available when the rich roster is unavailable (%j)',
    async (profiles) => {
      const stub = stubSupervisor({ profiles, sessions: [storedSession('work')] });

      const [session] = await createOriaCoreRuntimeService(stub.port).listSessions(9);

      expect(session).toMatchObject({ profile: 'work', storedSessionId: 'live-tip' });
      expect(session).not.toHaveProperty('canonicalSessionId');
    }
  );

  it.each(['hidden', 'internal_notification', 'failed_turn'])(
    'preserves native %s history presentation typing alongside valid reactions',
    (displayKind) => {
      expect(
        historyMessage({
          role: 'user',
          content: 'native control message',
          display_kind: displayKind,
          display_metadata: {
            reactions: [
              { emoji: '👍', author: 'agent', at: 1_786_407_600 },
              { emoji: 'bad', author: 'unknown', at: 1_786_407_600 },
            ],
          },
        })
      ).toEqual({
        role: 'user',
        content: 'native control message',
        display_kind: displayKind,
        reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
      });
    }
  );

  it.each([undefined, null, 42, false])('omits invalid history display typing (%j)', (kind) => {
    expect(historyMessage({ role: 'user', content: 'hello', display_kind: kind })).toEqual({
      role: 'user',
      content: 'hello',
    });
  });

  it.each([true, false])(
    'preserves the native session-controls running boolean (%s)',
    (running) => {
      expect(
        sessionSummary({
          session_id: 's1',
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          running,
        })
      ).toMatchObject({ sessionId: 's1', running });
    }
  );

  it.each([undefined, null, 1, 'true'])(
    'omits non-boolean session running values (%j)',
    (running) => {
      expect(
        sessionSummary({
          session_id: 's1',
          workspace_kind: 'projectless',
          project_id: null,
          cwd: null,
          running,
        })
      ).not.toHaveProperty('running');
    }
  );
});

describe('Wave 2A runtime process exits', () => {
  it.each(['starting', 'stopping', 'stopped', 'invalid'] as const)(
    'invalidates the old session without a crash event on %s',
    async (state) => {
      const stub = stubSupervisor();
      const service = createOriaCoreRuntimeService(stub.port);
      const events: OriaCoreHostEvent[] = [];
      service.onEvent((event) => events.push(event));
      await service.createSession(9, { workspaceKind: 'projectless' });
      await service.submitPrompt(9, { sessionId: 's1', text: 'long task' });
      stub.emitStatus({ state, ...runtimeIdentity });
      await expect(service.submitPrompt(9, { sessionId: 's1', text: 'stale' })).rejects.toThrow(
        /does not own/
      );
      stub.emitStatus({ state: 'restarting', ...runtimeIdentity, failure: processExit });
      expect(events).toEqual([]);
    }
  );
  it.each(['restarting', 'crashed'] as const)(
    'interrupts active turns once when the stdio process enters %s',
    async (state) => {
      const stub = stubSupervisor();
      const service = createOriaCoreRuntimeService(stub.port);
      const events: OriaCoreHostEvent[] = [];
      service.onEvent((event) => events.push(event));
      await service.createSession(9, { workspaceKind: 'projectless' });
      await service.submitPrompt(9, { sessionId: 's1', text: 'long task' });

      stub.emitStatus({ state, ...runtimeIdentity, failure: processExit });

      expect(events).toEqual([
        expect.objectContaining({
          ownerId: 9,
          type: 'host.runtime-exit',
          session_id: 's1',
          payload: { status: state === 'restarting' ? 'reconnecting' : 'interrupted' },
          transportFailure: processExit,
        }),
      ]);

      stub.emitStatus({ state: 'restarting', ...runtimeIdentity, failure: processExit });
      stub.emitStatus({ state: 'crashed', ...runtimeIdentity, failure: processExit });
      expect(events).toHaveLength(1);
    }
  );

  it('revokes ownership without declaring the turn stopped while reattaching', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: OriaCoreHostEvent[] = [];
    service.onEvent((event) => events.push(event));
    await service.createSession(9, { workspaceKind: 'projectless' });
    await service.submitPrompt(9, { sessionId: 's1', text: 'long task' });
    stub.emitStatus({
      state: 'restarting',
      ...runtimeIdentity,
      failure: { code: 'ORIA_CORE_TRANSPORT_CLOSED', message: 'closed' },
    });
    expect(events).toMatchObject([
      { type: 'host.runtime-exit', payload: { status: 'reconnecting' } },
    ]);
    await expect(service.submitPrompt(9, { sessionId: 's1', text: 'stale' })).rejects.toThrow(
      /does not own/
    );
  });

  it('keeps active turns through ready updates and emits nothing for idle sessions', async () => {
    const stub = stubSupervisor();
    const service = createOriaCoreRuntimeService(stub.port);
    const events: OriaCoreHostEvent[] = [];
    service.onEvent((event) => events.push(event));
    await service.createSession(9, { workspaceKind: 'projectless' });
    stub.emitStatus({ state: 'restarting', ...runtimeIdentity, failure: processExit });
    expect(events).toEqual([]);
    await expect(service.submitPrompt(9, { sessionId: 's1', text: 'stale' })).rejects.toThrow(
      /does not own/
    );
    stub.emitStatus({ state: 'ready', ...runtimeIdentity });
    await service.createSession(9, { workspaceKind: 'projectless' });
    await service.submitPrompt(9, { sessionId: 's1', text: 'long task' });
    stub.emitStatus({ state: 'ready', ...runtimeIdentity });
    expect(events).toEqual([]);

    stub.emitStatus({ state: 'restarting', ...runtimeIdentity, failure: processExit });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'host.runtime-exit' });
  });
});
