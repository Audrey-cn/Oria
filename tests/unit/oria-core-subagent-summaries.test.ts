import { describe, expect, it } from 'vitest';

import {
  buildOriaCoreSubagentSummaries,
  oriaCoreSubagentProjectionToSummary,
} from '../../src/modules/oria-shell/model/oriaCoreSubagentSummaries';
import {
  closeOriaCoreSubagentActivity,
  emptyOriaCoreSubagentActivityProjection,
  projectOriaCoreSubagentActivity,
} from '../../src/modules/oria-shell/model/projectOriaCoreSubagentActivity';
import type { OriaCoreHostEventView } from '../../src/modules/oria-shell/model/types';

function event(type: string, payload: Record<string, unknown>): OriaCoreHostEventView {
  return { ownerId: 1, receivedAt: 1, type, payload, session_id: 'session-1' };
}

describe('buildOriaCoreSubagentSummaries · 状态映射（契约 §2.2）', () => {
  it('maps active → running, updated → running, done → complete, interrupted → cancelled', () => {
    const projection = {
      open: [
        { id: 'sub-running', displayName: 'Runner', status: 'active' as const },
        { id: 'sub-updated', displayName: 'Updater', status: 'updated' as const },
        { id: 'sub-done', displayName: 'Done', status: 'done' as const },
        { id: 'sub-interrupted', displayName: 'Interrupted', status: 'interrupted' as const },
      ],
      groups: [],
    };
    const rows = buildOriaCoreSubagentSummaries(projection);
    expect(rows.map((row) => [row.id, row.status])).toEqual([
      ['sub-running', 'running'],
      ['sub-updated', 'running'],
      ['sub-done', 'complete'],
      ['sub-interrupted', 'cancelled'],
    ]);
  });

  it('produces empty rows for the empty projection', () => {
    expect(buildOriaCoreSubagentSummaries(emptyOriaCoreSubagentActivityProjection())).toEqual([]);
  });

  it.each([
    ['failed', 'error'],
    ['error', 'error'],
    ['timeout', 'timeout'],
    ['cancelled', 'cancelled'],
  ])('projects a %s Gateway result as %s and ignores tardy progress', (status, expected) => {
    const id = 'worker';
    const completed = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      event('subagent.complete', { subagent_id: id, status, summary: 'Execution ended' })
    );
    const tardy = event('subagent.progress', { subagent_id: id });
    const refreshed = projectOriaCoreSubagentActivity(completed, tardy);
    expect(buildOriaCoreSubagentSummaries(refreshed)).toMatchObject([
      { id, status: expected, result: 'Execution ended' },
    ]);
    expect(oriaCoreSubagentProjectionToSummary(refreshed)).toMatchObject({
      finished: 0,
      running: 0,
      needsAttention: 1,
    });
    const settled = closeOriaCoreSubagentActivity(refreshed, 'assistant-message');
    expect(projectOriaCoreSubagentActivity(settled, tardy)).toBe(settled);
  });

  it('settles an asynchronous child in its original message group', () => {
    const id = 'async-worker';
    const activity = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      event('subagent.start', { subagent_id: id })
    );
    const waiting = closeOriaCoreSubagentActivity(activity, 'parent-reply');
    const finished = projectOriaCoreSubagentActivity(
      waiting,
      event('subagent.complete', { subagent_id: id, status: 'timeout' })
    );
    expect(finished.open).toEqual([]);
    expect(finished.groups).toMatchObject([
      { anchorMessageId: 'parent-reply', items: [{ id, status: 'timeout' }] },
    ]);
  });
});

describe('buildOriaCoreSubagentSummaries · 来源与顺序（契约 §2.3）', () => {
  it('lists open docs first, then completed groups newest-first', () => {
    const started = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      event('subagent.start', { subagent_id: 'sub-first', text: 'First' })
    );
    const closedFirst = closeOriaCoreSubagentActivity(started, 'anchor-1');
    const restarted = projectOriaCoreSubagentActivity(
      closedFirst,
      event('subagent.start', {
        subagent_id: 'sub-second',
        text: 'Second',
      })
    );
    const afterFirstTurn = closeOriaCoreSubagentActivity(restarted, 'anchor-2');
    const withOpen = projectOriaCoreSubagentActivity(
      afterFirstTurn,
      event('subagent.start', {
        subagent_id: 'sub-third',
        text: 'Third',
      })
    );
    const rows = buildOriaCoreSubagentSummaries(withOpen);
    expect(rows.map((row) => row.id)).toEqual(['sub-third', 'sub-second', 'sub-first']);
  });

  it('deduplicates by id across open and groups', () => {
    const projection = {
      open: [{ id: 'sub-1', displayName: 'Runner', status: 'active' as const }],
      groups: [
        {
          anchorMessageId: 'anchor-1',
          items: [{ id: 'sub-1', displayName: 'Runner', status: 'done' as const }],
        },
      ],
    };
    const rows = buildOriaCoreSubagentSummaries(projection);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'sub-1', status: 'running' });
  });

  it('falls back to the doc id when the display name is empty', () => {
    const projection = {
      open: [{ id: 'task-0', displayName: '', status: 'active' as const }],
      groups: [],
    };
    expect(buildOriaCoreSubagentSummaries(projection)[0].displayName).toBe('task-0');
  });
});

describe('buildOriaCoreSubagentSummaries · 富集字段透传（契约勘误三 B1-B3）', () => {
  it('passes objective/result/startedAt/completedAt through to the row model', () => {
    const projection = {
      open: [
        {
          id: 'sub-1',
          displayName: 'Worker',
          status: 'done' as const,
          objective: 'Review fixtures',
          result: 'All green',
          startedAt: '2026-08-27T01:00:00.000Z',
          completedAt: '2026-08-27T01:05:00.000Z',
        },
      ],
      groups: [],
    };
    expect(buildOriaCoreSubagentSummaries(projection)[0]).toEqual({
      id: 'sub-1',
      displayName: 'Worker',
      status: 'complete',
      objective: 'Review fixtures',
      result: 'All green',
      startedAt: '2026-08-27T01:00:00.000Z',
      completedAt: '2026-08-27T01:05:00.000Z',
    });
  });

  it('omits the enriched fields when the projection doc has none (legacy docs)', () => {
    const projection = {
      open: [{ id: 'sub-1', displayName: 'Worker', status: 'active' as const }],
      groups: [],
    };
    const row = buildOriaCoreSubagentSummaries(projection)[0];
    expect(row).toEqual({ id: 'sub-1', displayName: 'Worker', status: 'running' });
    expect(row.objective).toBeUndefined();
    expect(row.result).toBeUndefined();
    expect(row.startedAt).toBeUndefined();
    expect(row.completedAt).toBeUndefined();
  });

  it('end-to-end: gateway payloads land as enriched rows via the projection', () => {
    let state = emptyOriaCoreSubagentActivityProjection();
    state = projectOriaCoreSubagentActivity(state, {
      ownerId: 1,
      receivedAt: 1700000000000,
      type: 'subagent.start',
      payload: { subagent_id: 'sub-1', goal: 'Review fixtures', text: 'Worker' },
      session_id: 'session-1',
    });
    state = projectOriaCoreSubagentActivity(state, {
      ownerId: 1,
      receivedAt: 1700000005000,
      type: 'subagent.complete',
      payload: { subagent_id: 'sub-1', status: 'done', summary: 'All green' },
      session_id: 'session-1',
    });
    expect(buildOriaCoreSubagentSummaries(state)).toEqual([
      {
        id: 'sub-1',
        displayName: 'Review fixtures',
        status: 'complete',
        objective: 'Review fixtures',
        result: 'All green',
        startedAt: new Date(1700000000000).toISOString(),
        completedAt: new Date(1700000005000).toISOString(),
      },
    ]);
  });
});
