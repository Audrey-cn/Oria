import { describe, expect, it } from 'vitest';
import type { AgentRunEvent, RunContextItem } from '../../src/entities/run';
import { buildSourceActivityRows } from '../../src/widgets/codex-shell/ui/ProgressSteps';

/**
 * C 批纯函数单测：buildSourceActivityRows（契约 §5）。
 * 派生规则 §3.3：在对话中提供 N 项 = source==='current-turn' 计数；
 * 已搜索 N 次 = kind==='tool' 事件经 classifyToolAction 归入 tool.search（/search|grep|rg|find/）。
 */

function item(id: string, source?: string): RunContextItem {
  return { id, kind: 'attachment', title: id, source, estimatedTokens: 10 };
}

function toolEvent(
  overrides: Partial<AgentRunEvent> & { kind?: string; title?: string }
): AgentRunEvent {
  const id = overrides.id ?? `ev-${overrides.title ?? 'tool'}-${Math.random()}`;
  return {
    id,
    sessionId: 's1',
    kind: overrides.kind ?? 'tool',
    title: overrides.title ?? 'tool',
    status: 'complete',
    timestamp: new Date('2026-08-25T00:00:00Z'),
    ...overrides,
  };
}

describe('buildSourceActivityRows', () => {
  it('returns no activity rows for empty events and items', () => {
    expect(buildSourceActivityRows([], [], 'zh')).toEqual([]);
    expect(buildSourceActivityRows([], [], 'en')).toEqual([]);
  });

  it('counts items with source===current-turn into the provided row', () => {
    const items = [
      item('a', 'explicit-path'),
      item('b', 'current-turn'),
      item('c'),
      item('d', 'current-turn'),
      item('e', 'recent-open-file'),
    ];
    const rows = buildSourceActivityRows([], items, 'zh');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'source-activity:provided',
      title: '在对话中提供 2 项',
      icon: 'context',
      tone: 'muted',
    });
  });

  it('counts tool events classified as tool.search, respecting the kind gate and read-class precedence', () => {
    const events = [
      toolEvent({ toolName: 'search_code' }),
      toolEvent({ toolName: 'grep_workspace' }),
      // title fallback when toolName missing; lowercased → /find/ matches
      toolEvent({ toolName: undefined, title: 'WebFind artifacts' }),
      // 'read_context' hits the read class first (/read|open|cat|file/) — not a search
      toolEvent({ toolName: 'preview.read_context' }),
      // kind gate: non-tool events never count even when title matches
      toolEvent({ kind: 'thinking', title: 'find files' }),
    ];
    const rows = buildSourceActivityRows(events, [], 'zh');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'source-activity:searched',
      title: '已搜索 3 次',
      icon: 'browser',
      tone: 'muted',
    });
  });

  it('emits provided before searched when both are present', () => {
    const rows = buildSourceActivityRows(
      [toolEvent({ toolName: 'rg "TODO"' })],
      [item('b', 'current-turn')],
      'zh'
    );
    expect(rows.map((row) => row.id)).toEqual([
      'source-activity:provided',
      'source-activity:searched',
    ]);
  });

  it('renders en mirrors under the non-zh path', () => {
    expect(buildSourceActivityRows([], [item('b', 'current-turn')], 'en')[0]?.title).toBe(
      'Provided 1 item in conversation'
    );
    expect(buildSourceActivityRows([toolEvent({ toolName: 'search' })], [], 'en')[0]?.title).toBe(
      'Searched 1 time'
    );
  });
});
