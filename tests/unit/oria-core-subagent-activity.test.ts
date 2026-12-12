import { describe, expect, it } from 'vitest';

import {
  closeOriaCoreSubagentActivity,
  emptyOriaCoreSubagentActivityProjection,
  oriaCoreSubagentActivityId,
  projectOriaCoreSubagentActivity,
} from '../../src/modules/oria-shell/model/projectOriaCoreSubagentActivity';
import type { OriaCoreHostEventView } from '../../src/modules/oria-shell/model/types';

function event(type: string, payload: Record<string, unknown>): OriaCoreHostEventView {
  return { ownerId: 1, receivedAt: 1, type, payload, session_id: 'session-1' };
}

function eventAt(
  type: string,
  payload: Record<string, unknown>,
  receivedAt: number
): OriaCoreHostEventView {
  return { ownerId: 1, receivedAt, type, payload, session_id: 'session-1' };
}

describe('oriaCoreSubagentActivityId', () => {
  it('prefers subagent_id, then child_session_id, then task-{task_index}', () => {
    expect(oriaCoreSubagentActivityId({ subagent_id: 'sub-1', child_session_id: 'child-1' })).toBe(
      'sub-1'
    );
    expect(oriaCoreSubagentActivityId({ child_session_id: 'child-1', task_index: 2 })).toBe(
      'child-1'
    );
    expect(oriaCoreSubagentActivityId({ child_session_id: '', task_index: 3 })).toBe('task-3');
    expect(oriaCoreSubagentActivityId({})).toBe('');
  });

  it('synthesizes sa:{task_index}:{goal} fallback for legacy gateway payloads', () => {
    // 旧版网关不发 subagent_id、task_index 非整数，但带 goal —— 不再静默丢失。
    expect(oriaCoreSubagentActivityId({ goal: 'Review fixtures' })).toBe('sa:0:Review fixtures');
    // task_index 为有限数（含浮点）时也合成，对齐后端 num() 宽松判定。
    expect(oriaCoreSubagentActivityId({ task_index: 1.5, goal: 'Lint' })).toBe('sa:1.5:Lint');
    // goal 缺省回退 'subagent'，但仅当 task_index 有效（非零有限数）时才合成。
    expect(oriaCoreSubagentActivityId({ task_index: 2.5 })).toBe('sa:2.5:subagent');
    // 完全无标识（无 task_index 且 goal 空）仍返回空，避免 'sa:0:subagent' 串台。
    expect(oriaCoreSubagentActivityId({ goal: '' })).toBe('');
  });
});

describe('projectOriaCoreSubagentActivity', () => {
  it('opens a doc on subagent.start with the goal text as displayName', () => {
    const next = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      event('subagent.start', {
        subagent_id: 'sub-1',
        task_index: 0,
        text: 'Verify fixture behavior',
        task_count: 1,
      })
    );
    expect(next.open).toEqual([
      {
        id: 'sub-1',
        displayName: 'Verify fixture behavior',
        status: 'active',
        startedAt: '1970-01-01T00:00:00.001Z',
      },
    ]);
  });

  it('falls back to the goal field for the display name', () => {
    const next = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      event('subagent.start', {
        subagent_id: 'sub-1',
        goal: 'Review fixture behavior',
        text: '',
      })
    );
    expect(next.open[0]).toMatchObject({ displayName: 'Review fixture behavior' });
  });

  it('marks a running doc updated on subagent.thinking and subagent.tool', () => {
    const started = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      event('subagent.start', { subagent_id: 'sub-1', text: 'Worker' })
    );
    const thinking = projectOriaCoreSubagentActivity(
      started,
      event('subagent.thinking', {
        subagent_id: 'sub-1',
        text: 'reasoning…',
      })
    );
    expect(thinking.open[0]).toMatchObject({ id: 'sub-1', status: 'updated' });
    const tool = projectOriaCoreSubagentActivity(
      thinking,
      event('subagent.tool', {
        subagent_id: 'sub-1',
        tool_name: 'bash',
        tool_preview: 'ls',
      })
    );
    expect(tool.open[0]).toMatchObject({ id: 'sub-1', status: 'updated' });
  });

  it('closes a doc as done on subagent.complete and interrupted on the interrupted status', () => {
    const started = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      event('subagent.start', { subagent_id: 'sub-1', text: 'Worker' })
    );
    expect(
      projectOriaCoreSubagentActivity(
        started,
        event('subagent.complete', {
          subagent_id: 'sub-1',
          status: 'done',
          summary: 'ok',
        })
      ).open[0]
    ).toMatchObject({ id: 'sub-1', status: 'done' });
    expect(
      projectOriaCoreSubagentActivity(
        started,
        event('subagent.complete', {
          subagent_id: 'sub-1',
          status: 'interrupted',
        })
      ).open[0]
    ).toMatchObject({ id: 'sub-1', status: 'interrupted' });
  });

  it('keeps the displayName across events that omit the text field', () => {
    const started = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      event('subagent.start', { subagent_id: 'sub-1', text: 'Named worker' })
    );
    const complete = projectOriaCoreSubagentActivity(
      started,
      event('subagent.complete', {
        subagent_id: 'sub-1',
        status: 'done',
      })
    );
    expect(complete.open[0]).toMatchObject({
      id: 'sub-1',
      displayName: 'Named worker',
      status: 'done',
    });
  });

  it('ignores subagent.text (not emitted on the parent session) and unknown events', () => {
    const empty = emptyOriaCoreSubagentActivityProjection();
    expect(projectOriaCoreSubagentActivity(empty, event('subagent.text', { text: 'tokens' }))).toBe(
      empty
    );
    expect(projectOriaCoreSubagentActivity(empty, event('tool.started', { name: 'bash' }))).toBe(
      empty
    );
    expect(projectOriaCoreSubagentActivity(empty, event('message.delta', { text: 'x' }))).toBe(
      empty
    );
  });

  it('ignores events without any usable id', () => {
    const empty = emptyOriaCoreSubagentActivityProjection();
    expect(
      projectOriaCoreSubagentActivity(empty, event('subagent.start', { text: 'Anonymous' }))
    ).toBe(empty);
  });
});

describe('projectOriaCoreSubagentActivity · 字段富集（契约勘误三 B1-B4）', () => {
  it('captures goal as objective and receivedAt as startedAt on start', () => {
    const next = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      eventAt(
        'subagent.start',
        { subagent_id: 'sub-1', goal: 'Review fixtures', text: '' },
        1700000000000
      )
    );
    expect(next.open[0]).toMatchObject({
      id: 'sub-1',
      objective: 'Review fixtures',
      startedAt: new Date(1700000000000).toISOString(),
    });
    expect(next.open[0].completedAt).toBeUndefined();
  });

  it('keeps startedAt and objective across thinking/tool/progress updates', () => {
    let state = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      eventAt(
        'subagent.start',
        { subagent_id: 'sub-1', goal: 'Review fixtures', text: 'Worker' },
        1700000000000
      )
    );
    state = projectOriaCoreSubagentActivity(
      state,
      eventAt('subagent.thinking', { subagent_id: 'sub-1', text: '…' }, 1700000001000)
    );
    state = projectOriaCoreSubagentActivity(
      state,
      eventAt('subagent.progress', { subagent_id: 'sub-1', task_index: 1 }, 1700000002000)
    );
    expect(state.open[0]).toMatchObject({
      status: 'updated',
      objective: 'Review fixtures',
      startedAt: new Date(1700000000000).toISOString(),
    });
  });

  it('captures summary (fallback output_tail) as result and stamps completedAt on complete', () => {
    let state = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      eventAt(
        'subagent.start',
        { subagent_id: 'sub-1', goal: 'Review fixtures', text: 'Worker' },
        1700000000000
      )
    );
    state = projectOriaCoreSubagentActivity(
      state,
      eventAt(
        'subagent.complete',
        { subagent_id: 'sub-1', status: 'done', summary: 'All green' },
        1700000005000
      )
    );
    expect(state.open[0]).toMatchObject({
      status: 'done',
      result: 'All green',
      completedAt: new Date(1700000005000).toISOString(),
    });

    let tail = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      eventAt('subagent.start', { subagent_id: 'sub-2', text: 'Worker' }, 1700000000000)
    );
    tail = projectOriaCoreSubagentActivity(
      tail,
      eventAt(
        'subagent.complete',
        { subagent_id: 'sub-2', status: 'done', output_tail: 'tail text' },
        1700000006000
      )
    );
    expect(tail.open[0].result).toBe('tail text');
  });

  it('creates a completed doc in one shot when start was gated away', () => {
    const state = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      eventAt(
        'subagent.complete',
        { subagent_id: 'sub-1', status: 'done', summary: 'ok' },
        1700000009000
      )
    );
    expect(state.open[0]).toMatchObject({
      id: 'sub-1',
      status: 'done',
      result: 'ok',
      startedAt: new Date(1700000009000).toISOString(),
      completedAt: new Date(1700000009000).toISOString(),
    });
  });
});

describe('closeOriaCoreSubagentActivity', () => {
  it('anchors the open doc to a group on turn completion', () => {
    const started = projectOriaCoreSubagentActivity(
      emptyOriaCoreSubagentActivityProjection(),
      event('subagent.start', { subagent_id: 'sub-1', text: 'Worker' })
    );
    const closed = closeOriaCoreSubagentActivity(started, 'hermes-100-0');
    expect(closed.open).toEqual([]);
    expect(closed.groups).toEqual([
      {
        anchorMessageId: 'hermes-100-0',
        items: [
          {
            id: 'sub-1',
            displayName: 'Worker',
            status: 'interrupted',
            startedAt: '1970-01-01T00:00:00.001Z',
          },
        ],
      },
    ]);
  });

  it('keeps the state when the open doc is empty', () => {
    const empty = emptyOriaCoreSubagentActivityProjection();
    expect(closeOriaCoreSubagentActivity(empty, 'hermes-100-0')).toBe(empty);
  });
});
