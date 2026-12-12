import { act, createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createOriaCoreRuntimeService,
  ORIA_CORE_SESSION_METADATA_LIMIT,
} from '../../electron/modules/oria-engine/service';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';
import type { OriaCoreRuntimeStatus } from '../../electron/modules/oria-engine/supervisor';
import { OriaEngineRepair } from '../../src/modules/oria-shell/components/OriaEngineRepair';
import { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import { useOriaCoreProfileHandoff } from '../../src/modules/oria-shell/hooks/useOriaCoreProfileHandoff';
import type {
  OriaCoreProfileHandoffPreview,
  OriaCoreRuntimeStatusView,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';

const crashedStatus: OriaCoreRuntimeStatusView = {
  state: 'crashed',
  version: 'fixture-version',
  commit: 'fixture-commit',
  failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'Gateway exited' },
};
const readyStatus: OriaCoreRuntimeStatusView = {
  state: 'ready',
  version: 'fixture-version',
  commit: 'fixture-commit',
};

function createRuntimeFixture() {
  const listeners = new Set<(status: OriaCoreRuntimeStatus) => void>();
  let status: OriaCoreRuntimeStatus = {
    state: 'ready',
    version: 'fixture-version',
    commit: 'fixture-commit',
  };
  let liveId = 'live-before-restart';
  const scope = { workspace_kind: 'projectless', project_id: null, cwd: null };
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    switch (method) {
      case 'profiles.list':
        return { profiles: [] };
      case 'session.list':
        return {
          sessions:
            params.profile === 'work'
              ? [{ ...scope, session_id: 'stored-work', profile: 'work' }]
              : Array.from({ length: ORIA_CORE_SESSION_METADATA_LIMIT }, (_, index) => ({
                  ...scope,
                  session_id: `stored-launch-${index}`,
                  profile: null,
                })),
        };
      case 'session.resume':
        return { ...scope, session_id: liveId };
      case 'session.semantic_archive.create':
        return {
          state: 'preview',
          operation_id: params.operation_id,
          warnings: [],
          preview: { preview_token: 'archive-token', logical_session_id: 'stored-work' },
        };
      case 'session.semantic_archive.cancel':
        return { cancelled: true };
      default:
        return { accepted: true };
    }
  });
  const port: OriaCoreSupervisorPort = {
    request: request as OriaCoreSupervisorPort['request'],
    getStatus: () => status,
    start: async () => status,
    stop: async () => undefined,
    authorizeManagedWorktree: async () => undefined,
    onGatewayEvent: () => () => undefined,
    onStatus(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    service: createOriaCoreRuntimeService(port),
    request,
    restart(state: 'restarting' | 'stopping') {
      const ready = status;
      status = { ...status, state };
      for (const listener of listeners) listener(status);
      liveId = 'live-after-restart';
      status = ready;
      for (const listener of listeners) listener(status);
    },
  };
}

it.each(['restarting', 'stopping'] as const)(
  'resumes the durable session after leaving ready for %s',
  async (state) => {
    const { service, request, restart } = createRuntimeFixture();
    const [session] = await service.listSessions(1, { profile: 'work' });
    await service.activateSession(1, session.sessionId);
    restart(state);
    request.mockClear();

    await service.activateSession(1, session.sessionId);
    await service.submitPrompt(1, { sessionId: session.sessionId, text: 'Continue' });

    expect(request).toHaveBeenCalledWith(
      'session.resume',
      expect.objectContaining({
        session_id: 'stored-work',
        profile: 'work',
      })
    );
    expect(request).toHaveBeenCalledWith(
      'prompt.submit',
      expect.objectContaining({
        session_id: 'live-after-restart',
        profile: 'work',
      })
    );
  }
);

it('targets the listed profile after cached session metadata has been evicted', async () => {
  const { service, request } = createRuntimeFixture();
  const [session] = await service.listSessions(1, { profile: 'work' });
  await service.listSessions(1);

  const archive = await service.createSemanticArchive(1, session.sessionId);
  await service.cancelSemanticArchive(1, { previewToken: archive.preview.previewToken });
  await service.setSessionArchived(1, session.sessionId, true);
  await service.deleteSession(1, session.sessionId);

  expect(request.mock.calls.slice(-4)).toEqual([
    [
      'session.semantic_archive.create',
      { session_id: 'stored-work', profile: 'work', operation_id: archive.operationId },
    ],
    ['session.semantic_archive.cancel', { preview_token: 'archive-token', profile: 'work' }],
    ['session.archive', { session_id: 'stored-work', profile: 'work', archived: true }],
    ['session.delete', { session_id: 'stored-work', profile: 'work' }],
  ]);
});

let root: Root | undefined;
let container: HTMLDivElement;

async function mount(Component: ComponentType) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(createElement(Component)));
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  container?.remove();
  vi.unstubAllGlobals();
});

const preview: OriaCoreProfileHandoffPreview = {
  previewToken: 'review-token',
  workflowId: 'workflow-1',
  source: { profile: null, storedSessionId: 'stored-source' },
  targetProfile: 'work',
  packageHash: 'a'.repeat(64),
  sourceRevision: 'b'.repeat(64),
  context: {
    schemaVersion: 1,
    objective: 'Review the report',
    originalRequest: 'Check the report',
    facts: [],
    decisions: [],
    completed: [],
    remaining: ['Review findings'],
    risks: [],
    workspace: null,
    attachments: [{ id: `sha256:${'c'.repeat(64)}`, filename: 'report.pdf' }],
  },
  capabilities: { profileAvailable: true, sameWorkspace: false },
  expiresAt: '2026-12-08T12:00:00.000Z',
};
const target = { sessionId: 'public-target', storedSessionId: 'stored-target', profile: 'work' };

async function beginHandoff() {
  const cancelProfileHandoff = vi.fn(async () => undefined);
  const reportError = vi.fn();
  const refreshSessions = vi.fn<Parameters<typeof useOriaCoreProfileHandoff>[0]['refreshSessions']>(
    async () => ({ status: 'committed', sessions: [] })
  );
  const activateSession = vi.fn<Parameters<typeof useOriaCoreProfileHandoff>[0]['activateSession']>(
    async () => ({ status: 'error', message: 'Target history unavailable' })
  );
  const onStatus = vi.fn(
    (_listener: (status: OriaCoreRuntimeStatusView) => void) => () => undefined
  );
  vi.stubGlobal('electronAPI', {
    oriaCore: {
      onStatus,
      prepareProfileHandoff: async () => preview,
      commitProfileHandoff: async () => ({
        ...target,
        workflowId: 'workflow-1',
        handoffId: 'handoff-1',
      }),
      cancelProfileHandoff,
    },
  });
  let handoff!: ReturnType<typeof useOriaCoreProfileHandoff>;
  await mount(function Harness() {
    handoff = useOriaCoreProfileHandoff({ refreshSessions, activateSession, reportError });
    return null;
  });
  await act(async () => {
    await handoff.begin({
      sourceSessionId: 'public-source',
      targetProfile: 'work',
      attachmentIds: [],
    });
  });
  expect(handoff.phase).toBe('review');
  return { current: () => handoff, cancelProfileHandoff, reportError, refreshSessions, onStatus };
}

describe('Profile handoff recovery', () => {
  it('dismisses a committed handoff in recovery-required without cancelling it on the gateway', async () => {
    const handoff = await beginHandoff();
    await act(async () => {
      await handoff.current().commit();
    });
    expect(handoff.current()).toMatchObject({
      phase: 'recovery-required',
      recoveryTargetSessionId: 'public-target',
    });

    await act(async () => {
      await handoff.current().cancel();
    });

    expect(handoff.current()).toMatchObject({
      phase: 'idle',
      preview: null,
      recoveryTargetSessionId: null,
      approvedAttachments: [],
    });
    expect(handoff.cancelProfileHandoff).not.toHaveBeenCalled();
  });

  it('dismisses the review even when the gateway rejects an expired token', async () => {
    const handoff = await beginHandoff();
    handoff.cancelProfileHandoff.mockRejectedValueOnce(new Error('Preview token expired'));

    await act(async () => {
      await handoff.current().cancel();
    });

    expect(handoff.current()).toMatchObject({
      phase: 'idle',
      preview: null,
      approvedAttachments: [],
    });
    expect(handoff.cancelProfileHandoff).toHaveBeenCalledWith({ previewToken: 'review-token' });
    expect(handoff.reportError).toHaveBeenLastCalledWith('Preview token expired');
  });

  it('reports recovery both when the target is missing and when activation fails', async () => {
    const handoff = await beginHandoff();
    await act(async () => {
      await handoff.current().commit();
      handoff.reportError.mockClear();
      expect(await handoff.current().openRecoveryTarget()).toBe(false);
    });
    expect(handoff.reportError).toHaveBeenLastCalledWith(expect.stringMatching(/target/i));

    handoff.refreshSessions.mockResolvedValueOnce({ status: 'committed', sessions: [target] });
    await act(async () => {
      expect(await handoff.current().openRecoveryTarget()).toBe(false);
    });
    expect(handoff.reportError).toHaveBeenLastCalledWith('Target history unavailable');
    expect(handoff.current().phase).toBe('recovery-required');
  });

  it('clears an open review when the runtime leaves ready', async () => {
    const handoff = await beginHandoff();
    act(() => handoff.onStatus.mock.calls[0]?.[0](crashedStatus));

    expect(handoff.current()).toMatchObject({
      phase: 'idle',
      preview: null,
      approvedAttachments: [],
    });
    expect(handoff.cancelProfileHandoff).not.toHaveBeenCalled();
  });
});

it.each(['restore-failed', 'import-failed'] as const)(
  'shows settled restore feedback on the crashed repair gate with %s',
  async (stopReason) => {
    vi.stubGlobal('electronAPI', {
      oriaCore: { getCrashForensics: async () => [] },
      oriaCoreInitialization: {
        status: async () => ({
          busy: false,
          backups: [{ id: 'backup-1', createdAt: 1, schema: 32 }],
        }),
        initialize: async () => ({ ok: false }),
      },
    });
    await mount(() =>
      createElement(OriaEngineRepair, { language: 'en', status: { ...crashedStatus, stopReason } })
    );
    expect(container.querySelector('[data-oria-core-repair-compat-prompt]')).toBeNull();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-oria-core-restore-other]')!.click()
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[data-oria-core-gateway-restore="backup-1"]')!
        .click()
    );

    const message = container.querySelector('[data-oria-core-repair-recovery-message]');
    expect(message?.getAttribute('role')).toBe('status');
    expect(message?.textContent).toBe('Restore failed.');
  }
);

const openSession: OriaCoreSessionView = {
  sessionId: 'public-source',
  storedSessionId: 'stored-source',
  parentSessionId: null,
  title: 'Report',
  workspaceKind: 'projectless',
  cwd: null,
  profile: null,
  updatedAt: '2026-12-08T11:00:00.000Z',
  pinned: false,
  semanticArchive: null,
};

async function mountChat() {
  const onStatus = vi.fn(
    (_listener: (status: OriaCoreRuntimeStatusView) => void) => () => undefined
  );
  const activateSession = vi.fn(async (_sessionId: string) => undefined);
  const getHistory = vi.fn(async (_sessionId: string) => []);
  const listSessions = vi.fn(async ({ archived }: { archived: string }) =>
    archived === 'only' ? [] : [openSession]
  );
  vi.stubGlobal('electronAPI', {
    oriaCore: {
      onStatus,
      activateSession,
      getHistory,
      listSessions,
      onEvent: () => () => undefined,
      getStatus: async () => readyStatus,
      listProfiles: async () => [],
      listProfileHandoffWorkflows: async () => ({ workflows: [], handoffs: [], tombstones: [] }),
      reconcileProfileHandoffs: async () => ({ repaired: [], recoveryRequired: [] }),
      listApprovals: async () => [],
      activateWorkspace: async () => ({ ok: true, cwd: null }),
    },
  });
  let chat!: ReturnType<typeof useOriaCoreChat>;
  await mount(function Harness() {
    chat = useOriaCoreChat();
    return null;
  });
  return { current: () => chat, onStatus, activateSession, getHistory, listSessions };
}

it.each([openSession.sessionId, openSession.storedSessionId])(
  'rehydrates the open conversation as %s when the runtime returns to ready',
  async (sessionId) => {
    const chat = await mountChat();
    await act(async () => {
      await chat.current().activateSession(openSession.sessionId);
    });
    expect(chat.current().projection.activeSessionId).toBe(openSession.sessionId);
    chat.activateSession.mockClear();
    chat.getHistory.mockClear();
    chat.listSessions.mockImplementation(async ({ archived }) =>
      archived === 'only' ? [] : [{ ...openSession, sessionId }]
    );

    const receiveStatus = chat.onStatus.mock.calls[0][0];
    act(() => receiveStatus(crashedStatus));
    await act(async () => receiveStatus(readyStatus));

    expect(chat.activateSession).toHaveBeenCalledWith(sessionId);
    expect(chat.getHistory).toHaveBeenCalledWith(sessionId);
    expect(chat.current().projection.activeSessionId).toBe(sessionId);
  }
);

it('surfaces a session reload failure through the composer error state', async () => {
  const chat = await mountChat();
  chat.listSessions.mockRejectedValueOnce(new Error('Session catalog unavailable'));

  await act(async () => {
    await expect(chat.current().reloadSessions()).resolves.toBeUndefined();
  });

  expect(chat.current().error).toBe('Session catalog unavailable');
});
