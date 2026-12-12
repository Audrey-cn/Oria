import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  advanceStatus,
  canTransition,
  defaultStatusForType,
  isInboxStatus,
  INBOX_STATUS_ORDER,
} from '@electron/modules/inbox/workflow';

const electronMock = vi.hoisted(() => ({
  userDataPath: `/tmp/new-cc-inbox-${process.pid}-${Math.round(Date.now() / 1000)}`,
}));

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataPath },
}));

describe('inbox workflow state machine', () => {
  it('orders the lifecycle todo → in-progress → needs-review → done', () => {
    expect(INBOX_STATUS_ORDER).toEqual(['todo', 'in-progress', 'needs-review', 'done']);
  });

  it('derives a sensible default status per item type', () => {
    expect(defaultStatusForType('approval-needed')).toBe('todo');
    expect(defaultStatusForType('automation-error')).toBe('needs-review');
    expect(defaultStatusForType('automation-complete')).toBe('done');
    expect(defaultStatusForType('update-available')).toBe('todo');
    expect(defaultStatusForType('unknown')).toBe('todo');
  });

  it('validates transitions and forbids no-ops', () => {
    expect(canTransition('todo', 'in-progress')).toBe(true);
    expect(canTransition('needs-review', 'done')).toBe(true);
    expect(canTransition('done', 'todo')).toBe(true); // reopen
    expect(canTransition('todo', 'todo')).toBe(false);
    expect(canTransition('done', 'needs-review')).toBe(false);
  });

  it('advances to the next status and stops at done', () => {
    expect(advanceStatus('todo')).toBe('in-progress');
    expect(advanceStatus('in-progress')).toBe('needs-review');
    expect(advanceStatus('needs-review')).toBe('done');
    expect(advanceStatus('done')).toBe('done');
  });

  it('guards isInboxStatus', () => {
    expect(isInboxStatus('todo')).toBe(true);
    expect(isInboxStatus('archived')).toBe(false);
  });
});

describe('inbox service status persistence', () => {
  beforeEach(() => {
    electronMock.userDataPath = `/tmp/new-cc-inbox-${process.pid}-${Math.random()
      .toString(36)
      .slice(2)}`;
  });

  afterEach(() => {
    rmSync(electronMock.userDataPath, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it('assigns a default status on add and transitions via setInboxStatus', async () => {
    const svc = await import('@electron/modules/inbox/service');
    const created = svc.addInboxItem({
      type: 'approval-needed',
      title: 'Approve write',
      description: 'tool wants to write',
    });
    expect(created.status).toBe('todo');

    const changes: Array<{ to: string; from: string }> = [];
    const unsub = svc.subscribeInboxStatusChange((c) =>
      changes.push({ to: c.item.status, from: c.previousStatus })
    );

    const moved = svc.setInboxStatus(created.id, 'in-progress');
    expect(moved?.status).toBe('in-progress');
    expect(changes).toEqual([{ from: 'todo', to: 'in-progress' }]);

    // Illegal transition is rejected and emits nothing.
    const rejected = svc.setInboxStatus(created.id, 'in-progress');
    expect(rejected).toBeNull();
    expect(changes).toHaveLength(1);

    unsub();
    expect(svc.getInboxItems()[0].status).toBe('in-progress');
  });

  it('advances through the lifecycle', async () => {
    const svc = await import('@electron/modules/inbox/service');
    const created = svc.addInboxItem({
      type: 'approval-needed',
      title: 't',
      description: 'd',
    });
    expect(svc.advanceInboxStatus(created.id)?.status).toBe('in-progress');
    expect(svc.advanceInboxStatus(created.id)?.status).toBe('needs-review');
    expect(svc.advanceInboxStatus(created.id)?.status).toBe('done');
    // Done is terminal → advancing again is a no-op transition (null).
    expect(svc.advanceInboxStatus(created.id)).toBeNull();
  });

  it('deduplicates durable producer events and exposes entity-owned internal actions', async () => {
    const svc = await import('@electron/modules/inbox/service');
    const first = svc.recordAutomationRunInboxItem({
      automationId: 'automation-1',
      runId: 'run-1',
      name: 'Nightly checks',
      status: 'success',
      output: 'All checks passed',
      sessionId: 'session-1',
    });
    const duplicate = svc.recordAutomationRunInboxItem({
      automationId: 'automation-1',
      runId: 'run-1',
      name: 'Nightly checks',
      status: 'success',
      output: 'All checks passed',
      sessionId: 'session-1',
    });

    expect(duplicate.id).toBe(first.id);
    expect(svc.getInboxItems()).toHaveLength(1);
    expect(first).toMatchObject({
      eventId: 'automation-run:run-1',
      entityRefs: {
        automationId: 'automation-1',
        automationRunId: 'run-1',
        sessionId: 'session-1',
      },
      internalAction: {
        kind: 'open-automation-run',
        automationId: 'automation-1',
        automationRunId: 'run-1',
        sessionId: 'session-1',
      },
    });
  });

  it('persists approval attention until the matching terminal resolution closes it', async () => {
    const svc = await import('@electron/modules/inbox/service');
    const changes: string[] = [];
    const unsubscribe = svc.subscribeInboxChanges((change) => changes.push(change.kind));
    const pending = svc.recordApprovalInboxItem({
      sessionId: 'session-approval',
      toolCallId: 'call-1',
      toolName: 'shell.run',
      riskReason: 'Command execution needs review',
    });

    expect(pending).toMatchObject({
      eventId: 'approval:call-1',
      type: 'approval-needed',
      status: 'todo',
      read: false,
      entityRefs: { sessionId: 'session-approval', toolCallId: 'call-1' },
      internalAction: {
        kind: 'review-approval',
        sessionId: 'session-approval',
        toolCallId: 'call-1',
      },
    });

    const closed = svc.resolveApprovalInboxItem('call-1');
    expect(closed).toMatchObject({ id: pending.id, status: 'done', read: true });
    expect(svc.getUnreadCount()).toBe(0);
    expect(changes).toEqual(['added', 'updated']);
    unsubscribe();
  });
});
