import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type TestSession = { id: string; project_id: string; workspace_root: string };

const mocks = vi.hoisted(() => ({
  userData: '',
  sessions: new Map<string, TestSession>(),
  sendMessage: vi.fn(),
  recordInboxItem: vi.fn(),
  requestApproval: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../../electron/services/database', () => ({
  databaseService: {
    createSession: async (session: TestSession) => {
      if (mocks.sessions.has(session.id)) throw new Error('Duplicate session');
      mocks.sessions.set(session.id, session);
    },
  },
}));

vi.mock('../../electron/modules/workspace-authority/default', () => {
  const resolve = async (sessionId: string) => {
    const session = mocks.sessions.get(sessionId);
    if (!session) throw new Error('Session was not found.');
    return {
      sessionId,
      workspaceKind: 'project',
      workspaceRoot: session.workspace_root,
      projectId: session.project_id,
    };
  };
  return {
    getDefaultSessionWorkspaceAuthority: () => ({
      resolve,
      acquireStartupLease: async (sessionId: string) => ({
        workspace: await resolve(sessionId),
        release: () => undefined,
      }),
    }),
  };
});

vi.mock('../../electron/modules/agent-bridge', () => ({
  agentBridgeService: {
    sendMessage: mocks.sendMessage,
    sendAutomationMessage: mocks.sendMessage,
  },
  subscribeAgentRunEvents: () => () => undefined,
}));

vi.mock('../../electron/modules/tool-registry', () => ({
  toolRegistryService: {
    requestApprovalForExecution: mocks.requestApproval,
    consumeAuthorizedExecution: () => ({}),
    consumeVerifiedExecution: () => true,
  },
}));

vi.mock('../../electron/modules/inbox/service', () => ({
  recordAutomationRunInboxItem: mocks.recordInboxItem,
  subscribeInboxStatusChange: () => () => undefined,
}));

vi.mock('../../electron/modules/automations/unattended-service', () => ({
  migrateLegacyUnattendedGrants: async () => undefined,
  resolveUnattendedExecutionContext: async (job: { id: string }) => ({
    ok: true,
    context: { ...owner, projectId: 'project-1', automationId: job.id },
    release: () => undefined,
  }),
  matchingAgentGrant: async () => ({ grant: {} }),
  unattendedAuthorizationService: {},
}));

import { automationService } from '../../electron/modules/automations/service';
import type { AddAutomationRequest } from '../../electron/modules/automations/types';

const owner = { sessionId: 'owner-session', workspaceRoot: '/workspace' };

function addJob(overrides: Partial<AddAutomationRequest> = {}) {
  return automationService.add({
    name: 'Project report',
    command: 'echo ok',
    agentPrompt: 'Summarize the project',
    modelProvider: 'test-provider',
    modelName: 'test-model',
    modelIntelligence: 'standard',
    modelSpeed: 'standard',
    modelThinkingMode: 'auto',
    ...overrides,
  });
}

function sentSessionIds() {
  return mocks.sendMessage.mock.calls.map(([request]) => request.sessionId);
}

describe('automation threads and Cron Inbox', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T00:00:00.000Z'));
    mocks.userData = mkdtempSync(join(tmpdir(), 'oria-automation-inbox-'));
    mocks.sessions.clear();
    mocks.sessions.set(owner.sessionId, {
      id: owner.sessionId,
      project_id: 'project-1',
      workspace_root: owner.workspaceRoot,
    });
    mocks.sendMessage.mockReset().mockImplementation(async ({ sessionId }) => {
      if (!mocks.sessions.has(sessionId)) throw new Error('Session was not found.');
      return { content: 'Project report is ready.' };
    });
    mocks.recordInboxItem.mockReset();
    mocks.requestApproval.mockReset().mockResolvedValue({
      approved: true,
      authorizedExecution: {},
      authorizationClaims: {},
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(mocks.userData, { recursive: true, force: true });
  });

  it('persists the first thread before dispatch and reuses it on subsequent cron runs', async () => {
    const job = await addJob({
      schedule: 'cron',
      cronExpression: '* * * * *',
      threadMode: 'continue-thread',
    });

    await automationService.setEnabled(job.id, true);

    let persistedAtDispatch: string | null | undefined;
    mocks.sendMessage.mockImplementationOnce(async () => {
      const { automations } = await automationService.list();
      persistedAtDispatch = automations[0].persistentThreadId;
      return { content: 'First report.' };
    });
    const first = await automationService.run(job.id, 'schedule');
    const second = await automationService.run(job.id, 'schedule');
    const third = await automationService.run(job.id, 'schedule');

    const threadId = first.persistentThreadId;
    expect(threadId).toEqual(expect.any(String));
    expect(threadId).not.toBe(owner.sessionId);
    expect(persistedAtDispatch).toBe(threadId);
    expect(second.persistentThreadId).toBe(threadId);
    expect(third.persistentThreadId).toBe(threadId);
    expect(sentSessionIds()).toEqual([threadId, threadId, threadId]);
    expect(mocks.sessions.size).toBe(2);
    expect(mocks.recordInboxItem).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: threadId })
    );
    expect(mocks.requestApproval).toHaveBeenLastCalledWith(
      owner.sessionId,
      'automation_subagent_prompt',
      expect.anything(),
      expect.anything()
    );
    expect(third).toMatchObject({ status: 'success', unreadRunCount: 3 });
  });

  it('creates separate threads in explicit new-thread mode', async () => {
    const job = await addJob();
    await automationService.update({ id: job.id, threadMode: 'new-thread' });

    const first = await automationService.run(job.id, 'manual', owner);
    const second = await automationService.run(job.id, 'manual', owner);

    expect(first.status).toBe('success');
    expect(second.status).toBe('success');
    expect(second.persistentThreadId ?? null).toBeNull();
    expect(new Set(sentSessionIds()).size).toBe(2);
    expect(sentSessionIds()).not.toContain(owner.sessionId);
  });

  it('keeps the authorized session routing when thread mode is omitted', async () => {
    const job = await addJob();

    await automationService.run(job.id, 'manual', owner);

    expect(sentSessionIds()).toEqual([owner.sessionId]);
    expect(mocks.sessions.size).toBe(1);
  });

  it('leaves the thread unallocated when scheduled launch approval is denied', async () => {
    const job = await addJob({ threadMode: 'continue-thread' });
    mocks.requestApproval.mockResolvedValueOnce({ approved: false });

    const rejected = await automationService.run(job.id, 'schedule');

    expect(rejected.lastErrorCode).toBe('automation_needs_authorization');
    expect(rejected.persistentThreadId ?? null).toBeNull();
    expect(sentSessionIds()).toEqual([]);
    expect(mocks.sessions.size).toBe(1);
  });

  it('fails closed when the saved thread belongs to a different workspace', async () => {
    const job = await addJob({ threadMode: 'continue-thread' });
    const first = await automationService.run(job.id, 'manual', owner);
    const threadId = first.persistentThreadId!;
    mocks.sessions.set(threadId, {
      id: threadId,
      project_id: 'other-project',
      workspace_root: '/other-workspace',
    });

    const second = await automationService.run(job.id, 'manual', owner);

    expect(second).toMatchObject({ status: 'error', persistentThreadId: threadId });
    expect(sentSessionIds()).toEqual([threadId]);
    expect(mocks.sessions.size).toBe(2);
  });

  it('lists completed runs by activity and keeps recently read jobs visible', async () => {
    const older = await addJob({ name: 'Older report' });
    const newer = await addJob({ name: 'Newer report' });
    await addJob({ name: 'Never run' });

    await automationService.run(older.id, 'manual', owner);
    await automationService.run(older.id, 'manual', owner);
    vi.setSystemTime(new Date('2026-12-04T00:01:00.000Z'));
    mocks.sendMessage.mockRejectedValueOnce(new Error('Report failed.'));
    await automationService.run(newer.id, 'manual', owner);

    expect(await automationService.listCronInbox()).toMatchObject([
      {
        id: newer.id,
        unreadRunCount: 1,
        lastRunSummary: 'Report failed.',
        lastRunAt: '2026-12-04T00:01:00.000Z',
      },
      { id: older.id, unreadRunCount: 2, lastRunSummary: 'Project report is ready.' },
    ]);

    await automationService.markCronInboxRead(older.id);
    await automationService.markCronInboxRead(older.id);
    expect(await automationService.listCronInbox()).toMatchObject([
      { id: newer.id, unreadRunCount: 1 },
      { id: older.id, unreadRunCount: 0, lastRunSummary: 'Project report is ready.' },
    ]);

    vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'));
    expect(await automationService.listCronInbox()).toMatchObject([
      { id: newer.id, unreadRunCount: 1 },
    ]);
  });

  it('defaults missing legacy unread counts to zero before incrementing them', async () => {
    const job = await addJob();
    const path = join(mocks.userData, 'automations.json');
    const stored = JSON.parse(readFileSync(path, 'utf8'));
    delete stored.automations[0].unreadRunCount;
    stored.automations[0].lastRunAt = null;
    writeFileSync(path, JSON.stringify(stored));

    expect((await automationService.list()).automations[0].unreadRunCount).toBe(0);
    expect(await automationService.listCronInbox()).toEqual([]);
    expect(await automationService.run(job.id, 'manual', owner)).toMatchObject({
      unreadRunCount: 1,
    });
  });

  it('counts a run that completes after older runs were marked read', async () => {
    const job = await addJob();
    await automationService.run(job.id, 'manual', owner);
    vi.setSystemTime(new Date('2026-12-04T00:05:00.000Z'));
    mocks.sendMessage.mockImplementationOnce(async () => {
      await automationService.markCronInboxRead(job.id);
      expect(await automationService.listCronInbox()).toMatchObject([
        { id: job.id, unreadRunCount: 0, lastRunAt: '2026-12-04T00:00:00.000Z' },
      ]);
      vi.setSystemTime(new Date('2026-12-04T00:06:00.000Z'));
      return { content: 'New report.' };
    });

    await automationService.run(job.id, 'manual', owner);

    expect(await automationService.listCronInbox()).toMatchObject([
      {
        id: job.id,
        unreadRunCount: 1,
        lastRunSummary: 'New report.',
        lastRunAt: '2026-12-04T00:06:00.000Z',
      },
    ]);
  });
});
