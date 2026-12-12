import { describe, expect, it } from 'vitest';
import {
  buildTaskProgressFromPrompt,
  buildTaskProgressFromRunState,
  compactHumanRunSummary,
  findTaskProgressForConversation,
  formatRunDiffSummary,
} from '../../src/features/run-activity';
import {
  buildProgressPopoverSections,
  redactProgressInspectorText,
  resolveProgressPopoverAction,
} from '../../src/widgets/codex-shell/ui/ProgressSteps';
import {
  buildActivityDetailRows,
  compactProgressActivityEvents,
} from '../../src/widgets/codex-shell/ui/ProgressTimeline';

describe('progress popover activity actions', () => {
  it('keeps progress activity chronological while compacting live step updates', () => {
    const base = {
      sessionId: 'session-1',
      runId: 'run-1',
      kind: 'thinking' as const,
      eventType: 'run:step:update' as const,
      status: 'running' as const,
    };
    const events = [
      {
        ...base,
        id: 'context-start',
        stepId: 'context',
        order: 1,
        title: 'Loading context',
        summary: '1 item',
        timestamp: new Date('2026-06-08T01:00:00Z'),
      },
      {
        ...base,
        id: 'context-latest',
        stepId: 'context',
        order: 1,
        title: 'Loading context',
        summary: '3 items',
        timestamp: new Date('2026-06-08T01:00:01Z'),
      },
      {
        ...base,
        id: 'tool-start',
        stepId: 'tool:read',
        order: 2,
        kind: 'tool' as const,
        title: 'Read files',
        timestamp: new Date('2026-06-08T01:00:02Z'),
      },
    ];

    const compacted = compactProgressActivityEvents(events);

    expect(compacted.map((event) => event.id)).toEqual(['context-latest', 'tool-start']);
    expect(compacted.map((event) => event.summary)).toEqual(['3 items', undefined]);
  });

  it('routes changed activity to the changes workspace', () => {
    expect(
      resolveProgressPopoverAction({
        kind: 'summary',
        diffSummary: { hasChanges: true },
      })
    ).toBe('changes');
  });

  it('routes terminal and preview signals to their matching workspace', () => {
    expect(resolveProgressPopoverAction({ kind: 'command' })).toBe('terminal');
    expect(
      resolveProgressPopoverAction({
        kind: 'tool',
        targets: ['http://127.0.0.1:4188/'],
      })
    ).toBe('preview');
  });

  it('does not expose generic tool activity as a timeline action', () => {
    expect(resolveProgressPopoverAction({ kind: 'tool' })).toBeUndefined();
  });

  it('projects live sub-agents, terminal processes, and current task usage into dedicated sections', () => {
    const sections = buildProgressPopoverSections({
      language: 'en',
      runEvents: [
        {
          id: 'agent-a-start',
          sessionId: 'session-1',
          runId: 'subagent-agent-a',
          stepId: 'subagent:agent-a:started',
          eventType: 'run:step:update',
          kind: 'tool',
          status: 'running',
          title: 'Sub-agent: Inspect renderer',
          timestamp: new Date('2026-07-28T00:00:00Z'),
        },
        {
          id: 'agent-b-start',
          sessionId: 'session-1',
          runId: 'subagent-agent-b',
          stepId: 'subagent:agent-b:started',
          eventType: 'run:step:update',
          kind: 'tool',
          status: 'running',
          title: 'Sub-agent: Verify IPC',
          timestamp: new Date('2026-07-28T00:00:01Z'),
        },
        {
          id: 'agent-b-done',
          sessionId: 'session-1',
          runId: 'subagent-agent-b',
          stepId: 'subagent:agent-b:complete',
          eventType: 'run:step:complete',
          kind: 'done',
          status: 'complete',
          title: 'Sub-agent: Verify IPC',
          detail: 'IPC verified',
          timestamp: new Date('2026-07-28T00:00:02Z'),
        },
      ],
      subagents: [
        {
          id: 'agent-a',
          displayName: 'Inspect renderer',
          status: 'running',
          startedAt: '2026-07-28T00:00:00Z',
        },
        {
          id: 'agent-b',
          displayName: 'Verify IPC',
          status: 'complete',
          result: 'IPC verified',
          completedAt: '2026-07-28T00:00:02Z',
        },
      ],
      processes: [{ id: 'terminal-1', name: 'Frontend', cwd: '/workspace', status: 'running' }],
      usage: {
        inputTokens: 1200,
        outputTokens: 340,
        cacheReadTokens: 800,
        requestCount: 2,
        costUsd: 0.014,
        tokenBudget: 4000,
        tokensUsed: 1540,
      },
      statusDigest: {
        tone: 'running',
        title: 'Running',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(sections.map((section) => section.id)).toEqual(['agents', 'usage', 'processes']);
    expect(sections.find((section) => section.id === 'agents')?.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Inspect renderer', tone: 'running' }),
        expect.objectContaining({ title: 'Verify IPC', tone: 'complete' }),
      ])
    );
    expect(sections.find((section) => section.id === 'agents')?.agentCounts).toEqual({
      working: 1,
      done: 1,
      failed: 0,
      stopped: 0,
    });
    expect(sections.find((section) => section.id === 'agents')?.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ subagentId: 'agent-a' }),
        expect.objectContaining({ subagentId: 'agent-b' }),
      ])
    );
    expect(sections.find((section) => section.id === 'processes')?.rows[0]).toEqual(
      expect.objectContaining({ title: 'Frontend', action: 'terminal', tone: 'running' })
    );
    expect(sections.find((section) => section.id === 'usage')?.rows[0]?.subtitle).toContain(
      '1,540 / 4,000 tokens'
    );
  });

  it('does not fabricate agents from legacy delegation events without structured tasks', () => {
    const sections = buildProgressPopoverSections({
      language: 'en',
      runEvents: [
        {
          id: 'delegate-start',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'run-1:tool:4',
          toolUseId: 'delegate-1',
          toolName: 'runSubagent',
          eventType: 'run:step:start',
          kind: 'tool',
          status: 'running',
          title: 'runSubagent',
          input: { description: 'Inspect renderer' },
          timestamp: new Date('2026-07-28T00:00:00Z'),
        },
        {
          id: 'delegate-error',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'run-1:tool:4',
          toolUseId: 'delegate-1',
          toolName: 'runSubagent',
          eventType: 'run:step:error',
          kind: 'tool',
          status: 'error',
          title: 'runSubagent',
          error: 'Permission denied',
          timestamp: new Date('2026-07-28T00:00:01Z'),
        },
      ],
      statusDigest: {
        tone: 'error',
        title: 'Needs attention',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: true,
      },
    });

    expect(sections.some((section) => section.id === 'agents')).toBe(false);
  });

  it('uses one structured task when delegation and coordinator events also exist', () => {
    const sections = buildProgressPopoverSections({
      language: 'en',
      runEvents: [
        {
          id: 'delegate-start',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'run-1:tool:4',
          toolUseId: 'delegate-1',
          toolName: 'runSubagent',
          eventType: 'run:step:start',
          kind: 'tool',
          status: 'running',
          title: 'runSubagent',
          input: { description: 'Inspect renderer' },
          timestamp: new Date('2026-07-28T00:00:00Z'),
        },
        {
          id: 'agent-complete',
          sessionId: 'session-1',
          runId: 'subagent-agent-a',
          stepId: 'subagent:agent-a:complete',
          eventType: 'run:step:complete',
          kind: 'done',
          status: 'complete',
          title: 'Sub-agent: Inspect renderer',
          timestamp: new Date('2026-07-28T00:00:01Z'),
        },
      ],
      subagents: [
        {
          id: 'agent-a',
          displayName: 'Inspect renderer',
          status: 'complete',
          completedAt: '2026-07-28T00:00:01Z',
        },
      ],
      statusDigest: {
        tone: 'complete',
        title: 'Done',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(sections.find((section) => section.id === 'agents')?.rows).toHaveLength(1);
    expect(sections.find((section) => section.id === 'agents')?.rows[0]).toEqual(
      expect.objectContaining({ title: 'Inspect renderer', tone: 'complete' })
    );
  });

  it('falls back to streamed usage events when provider telemetry stored zero tokens', () => {
    const sections = buildProgressPopoverSections({
      language: 'en',
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        requestCount: 1,
        costUsd: 0,
      },
      runEvents: [
        {
          id: 'usage-1',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'run-1:usage:1',
          eventType: 'run:tool-result',
          kind: 'usage',
          status: 'complete',
          title: 'Token usage',
          input: { inputTokens: 22000, outputTokens: 640, cacheReadTokens: 4000 },
          timestamp: new Date('2026-07-28T00:00:00Z'),
        },
      ],
      statusDigest: {
        tone: 'complete',
        title: 'Complete',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(sections.find((section) => section.id === 'usage')?.rows[0]?.subtitle).toContain(
      '22,640 tokens'
    );
  });

  it('formats diff summaries for the current UI language', () => {
    const diff = {
      fileCount: 2,
      additions: 60,
      deletions: 3,
      hasChanges: true,
    };

    expect(formatRunDiffSummary(diff, 'zh')).toBe('2 \u4e2a\u6587\u4ef6\u53d8\u66f4\uff0c+60 / -3');
    expect(formatRunDiffSummary(diff, 'en')).toBe('2 files changed, +60 / -3');
  });

  it('suppresses raw tool metadata summaries', () => {
    expect(
      compactHumanRunSummary(
        'Tool: preview.read_context Status: complete Target: C:/workspace Result: Loaded context.'
      )
    ).toBeUndefined();
    expect(compactHumanRunSummary('Read src/app.ts')).toBe('Read src/app.ts');
  });

  it('uses task checklist rows as progress and keeps outputs separate', () => {
    const sections = buildProgressPopoverSections({
      language: 'zh',
      taskProgress: {
        id: 'plan-message',
        status: 'running',
        completedCount: 1,
        totalCount: 3,
        steps: [
          {
            id: 'step-1',
            title: '\u5b9a\u4f4d\u6d41\u5f0f\u8f93\u51fa\u95ee\u9898',
            status: 'complete',
          },
          {
            id: 'step-2',
            title: '\u91cd\u6784\u8fdb\u5ea6\u5f39\u7a97\u8bed\u4e49',
            status: 'running',
          },
          { id: 'step-3', title: '\u56de\u5f52\u9a8c\u8bc1', status: 'pending' },
        ],
      },
      statusDigest: {
        tone: 'complete',
        title: 'Plan complete',
        subtitle: 'Done',
        metric: '5/5',
        current: undefined,
        attention: undefined,
        highlights: [
          {
            id: 'plan',
            kind: 'plan',
            status: 'complete',
            title: '\u8ba1\u5212\u6267\u884c\u5b8c\u6210',
            summary: '\u5df2\u5b8c\u6210 4 \u4e2a\u8ba1\u5212\u6b65\u9aa4\u3002',
          },
          {
            id: 'diff',
            kind: 'changes',
            status: 'complete',
            title: '\u68c0\u6d4b\u5230\u6587\u4ef6\u53d8\u66f4',
            diffSummary: {
              additions: 60,
              deletions: 3,
              fileCount: 2,
              files: [],
              hasChanges: true,
            },
            targets: ['src/app.ts', 'http://127.0.0.1:4188/'],
          },
        ],
        outcome: {
          id: 'outcome',
          kind: 'outcome',
          status: 'complete',
          title: '\u4efb\u52a1\u5df2\u5b8c\u6210',
          summary: '2 \u4e2a\u6587\u4ef6\u53d8\u66f4\uff0c+60 / -3',
          diffSummary: {
            additions: 60,
            deletions: 3,
            fileCount: 2,
            files: [],
            hasChanges: true,
          },
        },
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(sections.map((section) => section.id)).toEqual(['progress', 'output']);
    expect(sections[0].rows.map((row) => row.title)).toEqual([
      '\u5b9a\u4f4d\u6d41\u5f0f\u8f93\u51fa\u95ee\u9898',
      '\u91cd\u6784\u8fdb\u5ea6\u5f39\u7a97\u8bed\u4e49',
      '\u56de\u5f52\u9a8c\u8bc1',
    ]);
    expect(sections[0].rows.some((row) => row.title.includes('+60'))).toBe(false);
    expect(
      sections[1].rows.some((row) => row.title === '2 \u4e2a\u6587\u4ef6\u53d8\u66f4\uff0c+60 / -3')
    ).toBe(true);
    expect(sections[1].rows.some((row) => row.title === 'http://127.0.0.1:4188/')).toBe(true);
  });

  it('does not use generic current tool activity as task progress', () => {
    const sections = buildProgressPopoverSections({
      language: 'zh',
      runEvents: [
        {
          id: 'tool-1',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'tool-1',
          order: 1,
          eventType: 'run:step:complete',
          kind: 'tool',
          status: 'complete',
          title: 'Read file',
          summary: 'src/app.ts',
          timestamp: new Date('2026-05-25T00:00:00Z'),
        },
      ],
      statusDigest: {
        tone: 'running',
        title: 'Running',
        current: {
          id: 'current',
          kind: 'plan',
          status: 'running',
          title: '\u6b63\u5728\u6267\u884c\u4efb\u52a1',
        },
        highlights: [
          {
            id: 'read-file',
            kind: 'tool',
            status: 'complete',
            title: '\u6587\u4ef6\u8bfb\u53d6\u5b8c\u6210',
            targets: ['src/app.ts'],
          },
        ],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(sections.map((section) => section.id)).toEqual(['output']);
    expect(sections[0].rows.some((row) => row.title === 'src/app.ts')).toBe(true);
  });

  it('renders progress only from an explicit plan and exposes human-readable status labels', () => {
    const sections = buildProgressPopoverSections({
      language: 'en',
      taskProgress: {
        id: 'plan-1',
        completedCount: 1,
        totalCount: 3,
        status: 'running',
        steps: [
          { id: 'inspect', title: 'Inspect the current architecture', status: 'complete' },
          { id: 'implement', title: 'Connect persisted plan state', status: 'running' },
          { id: 'verify', title: 'Verify the Electron workflow', status: 'pending' },
        ],
      },
      statusDigest: {
        tone: 'running',
        title: 'Running',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(sections.map((section) => section.id)).toEqual(['progress']);
    expect(sections[0].rows.map((row) => row.title)).toEqual([
      'Inspect the current architecture',
      'Connect persisted plan state',
      'Verify the Electron workflow',
    ]);
    expect(sections[0].rows.map((row) => row.meta)).toEqual(['Done', 'In progress', 'Pending']);
  });

  it('prefers structured subagent lifecycle data over tool-log heuristics', () => {
    const sections = buildProgressPopoverSections({
      language: 'en',
      subagents: [
        {
          id: 'agent-a',
          displayName: 'Inspect renderer architecture',
          objective: 'Trace the summary panel data flow',
          role: 'worker',
          status: 'running',
          startedAt: '2026-07-28T00:00:00.000Z',
        },
        {
          id: 'agent-b',
          displayName: 'Review IPC contracts',
          role: 'reviewer',
          status: 'complete',
          completedAt: '2026-07-28T00:01:00.000Z',
        },
      ],
      statusDigest: {
        tone: 'running',
        title: 'Running',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(sections.map((section) => section.id)).toEqual(['agents']);
    expect(sections[0].rows).toEqual([
      expect.objectContaining({
        id: 'agent:agent-a',
        title: 'Inspect renderer architecture',
        meta: 'Running',
        avatarSeed: 'agent-a',
        cancelTaskId: 'agent-a',
      }),
      expect.objectContaining({
        id: 'agent:agent-b',
        title: 'Review IPC contracts',
        meta: 'Done',
        avatarSeed: 'agent-b',
      }),
    ]);
    expect(sections[0].rows[1].cancelTaskId).toBeUndefined();
  });

  it('does not promote raw run events into popover outputs without structured turn items', () => {
    const sections = buildProgressPopoverSections({
      language: 'zh',
      runEvents: [
        {
          id: 'tool-raw',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'tool-raw',
          order: 1,
          eventType: 'run:step:complete',
          kind: 'tool',
          status: 'complete',
          title: 'Reading preview context',
          summary: 'Tool: preview.read_context Status: complete Target: C:/workspace',
          timestamp: new Date('2026-05-25T00:00:00Z'),
        },
      ],
      statusDigest: {
        tone: 'running',
        title: 'Running',
        current: {
          id: 'current',
          kind: 'tool',
          status: 'running',
          title: '\u6b63\u5728\u8c03\u7528\u5de5\u5177',
        },
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(sections.map((section) => section.id)).toEqual([]);
    expect(
      sections.flatMap((section) => section.rows).some((row) => row.title.includes('preview'))
    ).toBe(false);
  });

  it('shows context as a compact progress section instead of a workspace action', () => {
    const sections = buildProgressPopoverSections({
      language: 'zh',
      runEvents: [
        {
          id: 'context-1',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'context-1',
          order: 1,
          eventType: 'run:step:complete',
          kind: 'thinking',
          status: 'complete',
          title: 'Context loaded',
          summary: 'Loaded 3 context item(s), ~1200/8000 tokens.',
          timestamp: new Date('2026-05-25T00:00:00Z'),
          contextPack: {
            version: 1,
            createdAt: '2026-05-25T00:00:00Z',
            summary: 'Loaded 3 context item(s), ~1200/8000 tokens.',
            budget: {
              budgetTokens: 8000,
              estimatedTokens: 1200,
              remainingTokens: 6800,
              usageRatio: 0.15,
              warningThreshold: 0.7,
              compactThreshold: 0.85,
              pressure: 'normal',
              itemCount: 3,
              truncatedItemCount: 0,
              byKind: { memory: 1 },
              byBucket: {},
            },
            items: [],
          },
        },
      ],
      statusDigest: {
        tone: 'running',
        title: 'Running',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(sections.map((section) => section.id)).toContain('context');
    const contextSection = sections.find((section) => section.id === 'context');
    expect(contextSection?.rows[0]?.title).toBe('已加载 3 项上下文');
    expect(contextSection?.rows[0]?.action).toBeUndefined();
  });

  it('shows context item source and truncation state in the inspector', () => {
    const sections = buildProgressPopoverSections({
      language: 'zh',
      runEvents: [
        {
          id: 'context-loaded',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'context-1',
          order: 1,
          eventType: 'run:step:complete',
          kind: 'thinking',
          status: 'complete',
          title: 'Context loaded',
          summary: 'Loaded 2 context items.',
          timestamp: new Date('2026-05-25T00:00:00Z'),
          contextPack: {
            version: 1,
            createdAt: '2026-05-25T00:00:00Z',
            summary: 'Loaded 2 context items.',
            budget: {
              budgetTokens: 8000,
              estimatedTokens: 1800,
              remainingTokens: 6200,
              usageRatio: 0.225,
              warningThreshold: 0.7,
              compactThreshold: 0.85,
              pressure: 'normal',
              itemCount: 2,
              truncatedItemCount: 1,
              byKind: { attachment: 1600, 'tool-digest': 200 },
              byBucket: {},
            },
            items: [
              {
                id: 'file:src/App.tsx',
                kind: 'attachment',
                title: 'src/App.tsx',
                source: 'explicit-path',
                target: { type: 'file', relativePath: 'src/App.tsx' },
                estimatedTokens: 1600,
                truncated: true,
              },
              {
                id: 'tool-digest:terminal',
                kind: 'tool-digest',
                title: 'terminal.command digest',
                source: 'tool_digests',
                target: { type: 'tool', toolDigestId: 'digest-1' },
                estimatedTokens: 200,
                truncated: false,
              },
            ],
          },
        },
      ],
      statusDigest: {
        tone: 'running',
        title: 'Running',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    const contextRows = sections.find((section) => section.id === 'context')?.rows ?? [];
    expect(contextRows.map((row) => row.title)).toContain('src/App.tsx');
    expect(contextRows.find((row) => row.id === 'context-item:file:src/App.tsx')?.subtitle).toBe(
      '显式路径 · 文件 · src/App.tsx · 已截断 · ~1600 tokens'
    );
    expect(
      contextRows.find((row) => row.id === 'context-item:tool-digest:terminal')?.subtitle
    ).toBe('工具摘要 · 工具 · ~200 tokens');
  });

  it('reports hidden context item count when the inspector only shows a sample', () => {
    const contextItems = Array.from({ length: 7 }, (_, index) => ({
      id: `file:${index}`,
      kind: 'attachment',
      title: `src/file-${index}.ts`,
      source: 'recent-open-file',
      target: { type: 'file' as const, relativePath: `src/file-${index}.ts` },
      estimatedTokens: 100 + index,
      truncated: false,
    }));

    const sections = buildProgressPopoverSections({
      language: 'en',
      runEvents: [
        {
          id: 'context-loaded',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'context-1',
          order: 1,
          eventType: 'run:step:complete',
          kind: 'thinking',
          status: 'complete',
          title: 'Context loaded',
          summary: 'Loaded 7 context items.',
          timestamp: new Date('2026-05-25T00:00:00Z'),
          contextPack: {
            version: 1,
            createdAt: '2026-05-25T00:00:00Z',
            summary: 'Loaded 7 context items.',
            budget: {
              budgetTokens: 8000,
              estimatedTokens: 900,
              remainingTokens: 7100,
              usageRatio: 0.1125,
              warningThreshold: 0.7,
              compactThreshold: 0.85,
              pressure: 'normal',
              itemCount: 7,
              truncatedItemCount: 0,
              byKind: { attachment: 900 },
              byBucket: {},
            },
            items: contextItems,
          },
        },
      ],
      statusDigest: {
        tone: 'running',
        title: 'Running',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    const contextSection = sections.find((section) => section.id === 'context');
    // Context items are capped at MAX_CONTEXT_ITEM_ROWS (3) to keep the inspector short;
    // 7 items → 3 shown, 4 hidden.
    expect(contextSection?.rows.filter((row) => row.id.startsWith('context-item:'))).toHaveLength(
      3
    );
    expect(contextSection?.rows.find((row) => row.id === 'context-item:file:0')?.subtitle).toBe(
      'Recent file · File · src/file-0.ts · ~100 tokens'
    );
    expect(contextSection?.hiddenCount).toBe(4);
  });

  it('retains hidden context rows with redacted metadata for an actionable show-more control', () => {
    const exposedSecret = 'supersecretvalue';
    const contextItems = Array.from({ length: 5 }, (_, index) => ({
      id: `tool-digest:${index}`,
      kind: 'tool-digest',
      title: `Tool digest ${index}`,
      source: 'tool_digests',
      target: {
        type: 'tool' as const,
        toolDigestId: `digest-${index}`,
        runId: `run-${index}`,
        stepId: `step-${index}`,
      },
      estimatedTokens: 200 + index,
      truncated: index === 3,
      control:
        index === 3
          ? { pinned: true, locked: true, reason: `api_key=${exposedSecret}` }
          : undefined,
    }));
    const sections = buildProgressPopoverSections({
      language: 'en',
      runEvents: [
        {
          id: 'context-loaded',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'context-1',
          kind: 'thinking',
          status: 'complete',
          title: 'Context loaded',
          timestamp: new Date('2026-07-29T00:00:00Z'),
          contextPack: {
            version: 1,
            createdAt: '2026-07-29T00:00:00Z',
            summary: 'Loaded 5 context items from /Users/private-user/project.',
            budget: {
              budgetTokens: 8000,
              estimatedTokens: 1010,
              remainingTokens: 6990,
              usageRatio: 0.126,
              warningThreshold: 0.7,
              compactThreshold: 0.85,
              pressure: 'normal',
              itemCount: 5,
              truncatedItemCount: 1,
              byKind: { 'tool-digest': 1010 },
              byBucket: {},
            },
            items: contextItems,
          },
        },
      ],
      statusDigest: {
        tone: 'complete',
        title: 'Complete',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });
    const contextSection = sections.find((section) => section.id === 'context') as
      | (NonNullable<(typeof sections)[number]> & {
          hiddenRows?: Array<{
            contextItem?: (typeof contextItems)[number];
            detail?: string;
          }>;
        })
      | undefined;

    expect(contextSection?.rows[0]?.subtitle).toContain('~/project');
    expect(contextSection?.rows[0]?.subtitle).not.toContain('private-user');
    expect(contextSection?.hiddenRows).toHaveLength(2);
    expect(contextSection?.hiddenRows?.[0]?.contextItem).toEqual(contextItems[3]);
    expect(contextSection?.hiddenRows?.[0]?.detail).toContain('ID: tool-digest:3');
    expect(contextSection?.hiddenRows?.[0]?.detail).toContain('Kind: tool-digest');
    expect(contextSection?.hiddenRows?.[0]?.detail).toContain('Source: Tool digest');
    expect(contextSection?.hiddenRows?.[0]?.detail).toContain('Target: Tool');
    expect(contextSection?.hiddenRows?.[0]?.detail).toContain('Step: step-3');
    expect(contextSection?.hiddenRows?.[0]?.detail).toContain('[REDACTED]');
    expect(contextSection?.hiddenRows?.[0]?.detail).not.toContain(exposedSecret);
  });

  it('builds redacted timeline detail with the existing step and context navigation seams', () => {
    const exposedSecret = 'abcdef123456';
    const exposedTitleSecret = 'title-secret-987654';
    const rows = buildActivityDetailRows({
      activeEventId: 'event-1',
      language: 'en',
      runEvents: [
        {
          id: 'event-1',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'step-1',
          eventType: 'run:step:complete',
          kind: 'artifact',
          status: 'complete',
          title: `Read context api_key=${exposedTitleSecret}`,
          detail: `Authorization: Bearer ${exposedSecret}`,
          timestamp: new Date('2026-07-29T00:00:00Z'),
          contextPack: {
            version: 1,
            createdAt: '2026-07-29T00:00:00Z',
            summary: 'Loaded one item.',
            budget: {
              budgetTokens: 8000,
              estimatedTokens: 120,
              remainingTokens: 7880,
              usageRatio: 0.015,
              warningThreshold: 0.7,
              compactThreshold: 0.85,
              pressure: 'normal',
              itemCount: 1,
              truncatedItemCount: 0,
              byKind: { attachment: 120 },
              byBucket: {},
            },
            items: [
              {
                id: 'file:src/App.tsx',
                kind: 'attachment',
                title: 'src/App.tsx',
                source: 'explicit-path',
                target: { type: 'file', relativePath: 'src/App.tsx' },
                estimatedTokens: 120,
              },
            ],
          },
        },
      ],
      statusDigest: {
        tone: 'complete',
        title: 'Complete',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });
    const row = rows[0] as (typeof rows)[number] & {
      stepIds?: string[];
      detail?: {
        detail?: string;
        contextItems?: unknown[];
      };
    };

    expect(row.stepIds).toEqual(['step-1']);
    expect(row.title).toContain('[REDACTED]');
    expect(row.title).not.toContain(exposedTitleSecret);
    expect(row.detail?.contextItems).toHaveLength(1);
    expect(row.detail?.detail).toContain('Bearer [REDACTED]');
    expect(row.detail?.detail).not.toContain(exposedSecret);
  });

  it('matches the active timeline event through its existing step navigation seam', () => {
    const rows = buildActivityDetailRows({
      activeEventId: 'step-1',
      language: 'en',
      runEvents: [
        {
          id: 'event-1',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'step-1',
          kind: 'tool',
          status: 'complete',
          title: 'Read context',
          timestamp: new Date('2026-07-29T00:00:00Z'),
        },
      ],
      statusDigest: {
        tone: 'complete',
        title: 'Complete',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.selected).toBe(true);
  });

  it('marks only the latest timeline event current when navigation targets a run', () => {
    const rows = buildActivityDetailRows({
      activeEventId: 'run-1',
      language: 'en',
      runEvents: [
        {
          id: 'event-1',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'step-1',
          kind: 'tool',
          status: 'complete',
          title: 'First step',
          timestamp: new Date('2026-07-29T00:00:00Z'),
        },
        {
          id: 'event-2',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'step-2',
          kind: 'tool',
          status: 'complete',
          title: 'Second step',
          timestamp: new Date('2026-07-29T00:00:01Z'),
        },
      ],
      statusDigest: {
        tone: 'complete',
        title: 'Complete',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(rows.filter((row) => row.selected).map((row) => row.id)).toEqual(['event-2']);
  });

  it('derives a focusable step key for timeline events without an explicit step id', () => {
    const rows = buildActivityDetailRows({
      language: 'en',
      runEvents: [
        {
          id: 'model-event',
          sessionId: 'session-1',
          runId: 'run-1',
          kind: 'model',
          status: 'complete',
          title: 'Response generated',
          timestamp: new Date('2026-07-29T00:00:00Z'),
        },
      ],
      statusDigest: {
        tone: 'complete',
        title: 'Complete',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    expect(rows[0]?.stepIds).toEqual(['model:response']);
  });

  it('redacts quoted secrets, JSON credentials, and Basic authorization values', () => {
    const redacted = redactProgressInspectorText(
      `{"password":"secret value"} password='another secret value' Authorization: Basic dXNlcjpwYXNz`
    );
    const redactedEscapedJson = redactProgressInspectorText(
      '{"access_token":"secret \\"quoted\\" value","safe":true}'
    );

    expect(redacted).toContain('"password":"[REDACTED]"');
    expect(redacted).toContain("password='[REDACTED]'");
    expect(redacted).toContain('Authorization: Basic [REDACTED]');
    expect(redacted).not.toContain('secret value');
    expect(redacted).not.toContain('dXNlcjpwYXNz');
    expect(redactedEscapedJson).toContain('"access_token":"[REDACTED]"');
    expect(redactedEscapedJson).toContain('"safe":true');
    expect(redactedEscapedJson).not.toContain('quoted');
  });

  it('redacts prefixed environment variables and command-line credential flags', () => {
    const redacted = redactProgressInspectorText(
      'OPENAI_API_KEY=sk-supersecretvalue GITHUB_TOKEN=ghp_supersecretvalue --api-key sk-cli-secretvalue'
    );

    expect(redacted).toContain('OPENAI_API_KEY=[REDACTED]');
    expect(redacted).toContain('GITHUB_TOKEN=[REDACTED]');
    expect(redacted).toContain('--api-key [REDACTED]');
    expect(redacted).not.toContain('sk-supersecretvalue');
    expect(redacted).not.toContain('ghp_supersecretvalue');
    expect(redacted).not.toContain('sk-cli-secretvalue');
  });

  it('preserves ordinary token usage and budget prose', () => {
    expect(redactProgressInspectorText('token: 1,024 tokens used')).toBe(
      'token: 1,024 tokens used'
    );
    expect(redactProgressInspectorText('my token: budget estimate')).toBe(
      'my token: budget estimate'
    );
    expect(redactProgressInspectorText('design_token: primary-blue')).toBe(
      'design_token: primary-blue'
    );
  });

  it('redacts dynamic digest fallback titles and summaries', () => {
    const rows = buildActivityDetailRows({
      language: 'en',
      runEvents: [],
      statusDigest: {
        tone: 'error',
        title: 'Failed',
        current: {
          id: 'digest-current',
          kind: 'attention',
          status: 'error',
          title: 'Credential password="digest title secret"',
          summary: 'Authorization: Basic ZGlnZXN0OnNlY3JldA==',
        },
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: true,
      },
    });

    expect(rows[0]?.title).toContain('password="[REDACTED]"');
    expect(rows[0]?.subtitle).toContain('Authorization: Basic [REDACTED]');
    expect(rows[0]?.title).not.toContain('digest title secret');
    expect(rows[0]?.subtitle).not.toContain('ZGlnZXN0OnNlY3JldA==');
  });

  it('uses structured turn item artifacts for compact popover outputs', () => {
    const sections = buildProgressPopoverSections({
      language: 'zh',
      runEvents: [
        {
          id: 'tool-raw',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'tool-raw',
          order: 1,
          eventType: 'run:step:complete',
          kind: 'tool',
          status: 'complete',
          title: 'Reading preview context',
          summary: 'Tool: preview.read_context Status: complete Target: C:/workspace',
          timestamp: new Date('2026-05-25T00:00:00Z'),
        },
        {
          id: 'patch',
          sessionId: 'session-1',
          runId: 'run-1',
          stepId: 'diff-1',
          order: 2,
          eventType: 'run:diff',
          kind: 'diff',
          status: 'complete',
          title: 'File changes',
          timestamp: new Date('2026-05-25T00:00:01Z'),
          turnItem: {
            itemId: 'patch:workspace',
            type: 'patch',
            phase: 'complete',
            status: 'complete',
            title: '\u6587\u4ef6\u53d8\u66f4',
            diffSummary: {
              additions: 60,
              deletions: 3,
              fileCount: 2,
              files: [],
              hasChanges: true,
            },
            targets: [
              { type: 'file', value: 'src/app.ts', title: 'src/app.ts' },
              { type: 'url', value: 'http://127.0.0.1:4188/', title: '127.0.0.1:4188' },
            ],
          },
        },
      ],
      statusDigest: {
        tone: 'complete',
        title: 'Task complete',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
    });

    const titles = sections.flatMap((section) => section.rows.map((row) => row.title));
    expect(sections.map((section) => section.id)).toEqual(['output']);
    expect(titles).toContain('2 \u4e2a\u6587\u4ef6\u53d8\u66f4\uff0c+60 / -3');
    expect(titles).toContain('src/app.ts');
    expect(titles).toContain('127.0.0.1:4188');
    expect(titles).not.toContain('Reading preview context');
  });

  it('returns undefined for prompt-based progress (event-driven design)', () => {
    // buildTaskProgressFromPrompt intentionally returns undefined —
    // progress is now purely event-driven, no synthetic step generation.
    const progress = buildTaskProgressFromPrompt(
      '\u91cd\u65b0\u5ba1\u89c6\u4e3b\u8f93\u51fa\u533a\u57df',
      {
        id: 'msg-1',
        runState: {
          id: 'run-1',
          status: 'running',
          steps: [{ id: 'tool-1', type: 'tool', status: 'running', title: 'Reading files' }],
          completedCount: 0,
          failedCount: 0,
          totalCount: 1,
          currentStep: { id: 'tool-1', type: 'tool', status: 'running', title: 'Reading files' },
        },
      }
    );
    expect(progress).toBeUndefined();
  });

  it('uses native AgentBridge task plans before prompt fallback', () => {
    const progress = buildTaskProgressFromRunState({
      id: 'run-1',
      status: 'running',
      steps: [
        {
          id: 'run-1:plan:2',
          type: 'plan',
          status: 'running',
          title: 'Task plan updated',
          input: {
            taskPlan: {
              source: 'agent-bridge',
              summary: 'Task checklist',
              steps: [
                { id: 'task-1', title: 'Study Codex todo-list event flow', status: 'complete' },
                {
                  id: 'task-2',
                  title: 'Split progress popover from raw tool logs',
                  status: 'running',
                },
                { id: 'task-3', title: 'Verify stream ordering', status: 'pending' },
              ],
            },
          },
        },
        {
          id: 'run-1:tool:3',
          type: 'tool',
          status: 'running',
          title: 'Reading file',
        },
      ],
      currentStep: {
        id: 'run-1:tool:3',
        type: 'tool',
        status: 'running',
        title: 'Reading file',
      },
      completedCount: 1,
      failedCount: 0,
      totalCount: 2,
    });

    expect(progress?.steps.map((step) => step.title)).toEqual([
      'Study Codex todo-list event flow',
      'Split progress popover from raw tool logs',
      'Verify stream ordering',
    ]);
    expect(progress?.steps.map((step) => step.status)).toEqual(['complete', 'running', 'pending']);
  });

  it('returns undefined for prompt-based self-check (event-driven design)', () => {
    // buildTaskProgressFromPrompt intentionally returns undefined —
    // no synthetic checklist rows are generated regardless of run state.
    const progress = buildTaskProgressFromPrompt(
      '\u8fdb\u884c\u8be6\u7ec6\u7684\u7a0b\u5e8f\u81ea\u68c0',
      {
        id: 'msg-self-check',
        runState: {
          id: 'run-self-check',
          status: 'running',
          steps: [
            { id: 'cmd-1', type: 'terminal', status: 'complete', title: 'Command finished' },
            { id: 'tool-1', type: 'tool', status: 'running', title: 'search_codebase' },
          ],
          completedCount: 4,
          failedCount: 0,
          totalCount: 6,
          currentStep: { id: 'tool-1', type: 'tool', status: 'running', title: 'search_codebase' },
        },
      }
    );
    expect(progress).toBeUndefined();
  });

  it('preserves completed native task-plan rows while the plan is running', () => {
    const progress = buildTaskProgressFromRunState({
      id: 'run-1',
      status: 'running',
      steps: [
        {
          id: 'run-1:plan:1',
          type: 'plan',
          status: 'running',
          title: 'Task plan updated',
          input: {
            taskPlan: {
              source: 'agent-bridge',
              summary: 'Task checklist',
              steps: [
                { id: 'task-1', title: 'Clarify self-check scope', status: 'complete' },
                { id: 'task-2', title: 'Inspect project logs', status: 'complete' },
                { id: 'task-3', title: 'Run verification commands', status: 'running' },
                { id: 'task-4', title: 'Summarize residual risks', status: 'pending' },
              ],
            },
          },
        },
      ],
      completedCount: 2,
      failedCount: 0,
      totalCount: 3,
    });

    expect(progress?.steps.map((step) => step.status)).toEqual([
      'complete',
      'complete',
      'running',
      'pending',
    ]);
    expect(progress?.completedCount).toBe(2);
  });

  it('does not auto-complete native task plan rows when the run is complete without a final plan update', () => {
    const progress = buildTaskProgressFromRunState({
      id: 'run-1',
      status: 'complete',
      steps: [
        {
          id: 'run-1:plan:1',
          type: 'plan',
          status: 'running',
          title: 'Task plan updated',
          input: {
            taskPlan: {
              source: 'agent-bridge',
              summary: 'Task checklist',
              steps: [
                { id: 'task-1', title: 'Inspect output order', status: 'running' },
                { id: 'task-2', title: 'Fix progress semantics', status: 'pending' },
              ],
            },
          },
        },
      ],
      completedCount: 1,
      failedCount: 0,
      totalCount: 1,
    });

    expect(progress?.steps.map((step) => step.status)).toEqual(['running', 'pending']);
  });

  it('prefers current native task plans for a new run conversation', () => {
    const progress = findTaskProgressForConversation(
      [
        {
          id: 'user-1',
          role: 'user',
          content: 'Fix the progress popover and stream rhythm',
        },
      ],
      {
        id: 'run-1',
        status: 'running',
        steps: [
          {
            id: 'run-1:plan:2',
            type: 'plan',
            status: 'running',
            title: 'Task plan updated',
            input: {
              taskPlan: {
                source: 'agent-bridge',
                summary: 'Task checklist',
                steps: [
                  { id: 'task-1', title: 'Read Codex progress source', status: 'complete' },
                  { id: 'task-2', title: 'Emit native task plan events', status: 'running' },
                ],
              },
            },
          },
        ],
        completedCount: 0,
        failedCount: 0,
        totalCount: 1,
      }
    );

    expect(progress?.steps.map((step) => step.title)).toEqual([
      'Read Codex progress source',
      'Emit native task plan events',
    ]);
    expect(progress?.steps.some((step) => step.title.includes('target outcome'))).toBe(false);
  });

  it('returns undefined when no current plan exists and run has no steps', () => {
    // findTaskProgressForConversation returns undefined when:
    // - explicit plan is stale (older than latest user message)
    // - run has no native plan steps
    // This correctly prevents reusing old plans for new requests.
    const progress = findTaskProgressForConversation(
      [
        {
          id: 'plan-1',
          role: 'assistant',
          content: '1. Old plan',
          planSteps: [{ id: 'old-step', description: 'Old plan step', completed: false }],
        },
        {
          id: 'user-2',
          role: 'user',
          content:
            '\u4fee\u590d\u53f3\u4e0a\u89d2\u8fdb\u5ea6\u5f39\u7a97\u7684\u5c55\u793a\u903b\u8f91',
        },
      ],
      {
        id: 'run-2',
        status: 'running',
        steps: [],
        completedCount: 0,
        failedCount: 0,
        totalCount: 0,
      }
    );
    // Correctly returns undefined — old plan is stale, no native plan in run
    expect(progress).toBeUndefined();
  });

  it('does not treat a historical explicit plan as active progress while idle', () => {
    const progress = findTaskProgressForConversation(
      [
        {
          id: 'plan-1',
          role: 'assistant',
          content: '1. Existing plan',
          planSteps: [
            { id: 'step-1', description: 'Inspect state', completed: true },
            { id: 'step-2', description: 'Implement fix', completed: false, inProgress: true },
          ],
        },
      ],
      {
        id: 'run-idle',
        status: 'idle',
        steps: [],
        completedCount: 0,
        failedCount: 0,
        totalCount: 0,
      }
    );

    expect(progress).toBeUndefined();
  });
});
