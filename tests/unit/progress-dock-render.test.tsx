import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps, ComponentType, ReactElement } from 'react';
import { createEscapeDismissStack } from '../../src/shared/hooks/useEscapeDismissLayer';
import * as SummarySubagentsModel from '../../src/widgets/codex-shell/model/useSummarySubagents';
import { CodexProgressDock } from '../../src/widgets/codex-shell/ui/CodexProgressDock';
import * as ProgressSectionViews from '../../src/widgets/codex-shell/ui/ProgressPopoverSectionView';
import * as ProgressTimelineViews from '../../src/widgets/codex-shell/ui/ProgressTimeline';
import * as ProgressInspectorViews from '../../src/widgets/codex-shell/ui/ProgressInspectorContent';
import {
  buildProgressPopoverSections,
  type ProgressPopoverSection,
} from '../../src/widgets/codex-shell/ui/ProgressSteps';
import type { TurnOutcomeIndex } from '../../src/entities/run';

const { ProgressInspectorContent } = ProgressInspectorViews;

describe('CodexProgressDock rendering', () => {
  it('renders the pinned summary without a resize handle', () => {
    const html = renderToStaticMarkup(
      <CodexProgressDock
        language="en"
        open
        top={58}
        right={12}
        bottom={12}
        width={316}
        repositionMs={0}
        statusDigest={{
          tone: 'idle',
          title: 'Idle',
          highlights: [],
          hiddenCount: 0,
          hasActivity: false,
          hasActionRequired: false,
        }}
        onClose={() => undefined}
      />
    );

    expect(html).toContain('width:300px');
    expect(html).toContain('max-height:calc(100% - 70px)');
    expect(html).not.toContain('bottom:12px');
    expect(html).toContain('border-radius:24px');
    expect(html).toContain('translateX(0) scale(1)');
    expect(html).toContain('bg-summary-panel');
    expect(html).toContain('shadow-summary-panel');
    expect(html).not.toContain('border-border-subtle');
    expect(html).not.toContain('data-progress-dock-close');
    expect(html).not.toContain('data-workspace-resize-handle');
  });

  it('orders primary sections around the canonical outcome index and preserves navigation kinds', () => {
    const outcomeIndex: TurnOutcomeIndex = {
      all: [],
      byRunId: {},
      latest: {
        id: 'run-1',
        sessionId: 'session-1',
        runId: 'run-1',
        status: 'running',
        startedAt: new Date('2026-08-22T00:00:00Z'),
        updatedAt: new Date('2026-08-22T00:00:01Z'),
        outputs: [
          {
            id: 'file-1',
            kind: 'file',
            value: '/tmp/report.pdf',
            title: 'Report',
            source: 'structured',
          },
          {
            id: 'site-1',
            kind: 'url',
            value: 'https://example.test/site',
            title: 'Published site',
            source: 'structured',
          },
          {
            id: 'code-1',
            kind: 'code',
            value: 'session-1:demo',
            title: 'Demo artifact',
            source: 'registry',
          },
          {
            id: 'terminal-1',
            kind: 'terminal',
            value: 'npm run build',
            title: 'Build',
            source: 'structured',
          },
        ],
        changes: {
          fileCount: 1,
          additions: 4,
          deletions: 1,
          hasChanges: true,
          files: [{ path: 'src/App.tsx', kind: 'modified', additions: 4, deletions: 1 }],
        },
      },
    };
    outcomeIndex.all = [outcomeIndex.latest!];
    outcomeIndex.byRunId = { 'run-1': outcomeIndex.latest! };

    const sections = buildProgressPopoverSections({
      language: 'en',
      statusDigest: {
        tone: 'running',
        title: 'Running',
        highlights: [],
        hiddenCount: 0,
        hasActivity: true,
        hasActionRequired: false,
      },
      taskProgress: {
        id: 'plan-1',
        status: 'running',
        completedCount: 0,
        totalCount: 1,
        steps: [{ id: 'step-1', title: 'Build output', status: 'running' }],
      },
      outcomeIndex,
      subagents: [{ id: 'agent-1', displayName: 'Worker', status: 'running' }],
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        requestCount: 1,
        costUsd: 0,
      },
    });

    expect(sections.map((section) => section.id)).toEqual([
      'progress',
      'output',
      'agents',
      'usage',
    ]);
    const outputRows = sections.find((section) => section.id === 'output')?.rows ?? [];
    expect(outputRows.map((row) => [row.id, row.action, row.target])).toEqual([
      ['outcome:change:run-1', 'changes', undefined],
      ['outcome:file-1', 'file', '/tmp/report.pdf'],
      ['outcome:site-1', 'preview', 'https://example.test/site'],
      ['outcome:code-1', 'artifact', 'session-1:demo'],
      ['outcome:terminal-1', 'terminal', 'npm run build'],
    ]);
  });

  it('opens failed or timed-out children by default while preserving explicit collapse choices', () => {
    const resolveSectionOpen = (
      ProgressInspectorViews as unknown as {
        resolveProgressSectionOpen?: (
          section: ProgressPopoverSection,
          collapsed: boolean | undefined
        ) => boolean;
      }
    ).resolveProgressSectionOpen;
    expect(resolveSectionOpen).toBeTypeOf('function');
    if (!resolveSectionOpen) return;

    const statusDigest = {
      tone: 'idle' as const,
      title: 'Idle',
      highlights: [],
      hiddenCount: 0,
      hasActivity: false,
      hasActionRequired: false,
    };
    const failedSection = buildProgressPopoverSections({
      language: 'en',
      statusDigest,
      subagents: [
        { id: 'error', displayName: 'Error child', status: 'error' },
        { id: 'timeout', displayName: 'Timeout child', status: 'timeout' },
      ],
    })[0];
    const finishedSection = buildProgressPopoverSections({
      language: 'en',
      statusDigest,
      subagents: [
        { id: 'complete', displayName: 'Complete child', status: 'complete' },
        { id: 'cancelled', displayName: 'Cancelled child', status: 'cancelled' },
      ],
    })[0];

    expect(resolveSectionOpen(failedSection, undefined)).toBe(true);
    expect(resolveSectionOpen(finishedSection, undefined)).toBe(false);
    expect(resolveSectionOpen(failedSection, true)).toBe(false);
    expect(resolveSectionOpen(finishedSection, false)).toBe(true);
  });

  it('hydrates an explicit per-session Agents collapse choice into the inspector', () => {
    const subagentSpy = vi.spyOn(SummarySubagentsModel, 'useSummarySubagents').mockReturnValue({
      subagents: [{ id: 'error', displayName: 'Persisted failed child', status: 'error' }],
      cancellingTaskId: undefined,
      cancelTask: vi.fn(async () => undefined),
    });
    const storage = {
      getItem: () =>
        JSON.stringify({
          isPinned: true,
          collapsedSectionsBySession: { 'session-1': { agents: true } },
        }),
      setItem: () => undefined,
    };
    vi.stubGlobal('window', { localStorage: storage });
    try {
      const html = renderToStaticMarkup(
        <ProgressInspectorContent
          language="en"
          sessionId="session-1"
          statusDigest={{
            tone: 'idle',
            title: 'Idle',
            highlights: [],
            hiddenCount: 0,
            hasActivity: false,
            hasActionRequired: false,
          }}
        />
      );

      expect(html).toMatch(
        /aria-expanded="false"[^>]*data-status-inspector-section-toggle="agents"/
      );
      expect(html).not.toContain('data-status-inspector-action="open-subagent"');
    } finally {
      subagentSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('lets an open inspector detail consume Escape before its Popover', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/widgets/codex-shell/ui/ProgressInspectorContent.tsx'),
      'utf8'
    );
    expect(source).toMatch(
      /useEscapeDismissLayer\(\{\s*enabled: Boolean\(selectedActivityRow \|\| selectedSubagentTask \|\| detailView\),\s*onDismiss: restoreSummary,\s*priority: 10000,\s*\}\);/
    );

    const stack = createEscapeDismissStack();
    const closePopover = vi.fn();
    const restoreSummary = vi.fn();
    stack.register({ priority: 9999, onDismiss: closePopover });
    stack.register({ priority: 10000, onDismiss: restoreSummary });
    stack.handleKeyDown({
      key: 'Escape',
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(restoreSummary).toHaveBeenCalledOnce();
    expect(closePopover).not.toHaveBeenCalled();
  });

  it('resolves an open activity detail from the latest row for the current session', () => {
    const resolveSelection = (
      ProgressInspectorViews as unknown as {
        resolveActivityDetailSelection?: (
          selection: { sessionId: string; rowId: string } | undefined,
          sessionId: string,
          rows: Array<{
            id: string;
            title: string;
            time: string;
            status: 'running' | 'complete';
            selected: boolean;
            stepIds: string[];
          }>
        ) => unknown;
      }
    ).resolveActivityDetailSelection;
    expect(resolveSelection).toBeTypeOf('function');
    if (!resolveSelection) return;

    const latestRow = {
      id: 'event-1',
      title: 'Read complete',
      time: '12:01',
      status: 'complete' as const,
      selected: true,
      stepIds: ['step-1'],
    };
    expect(
      resolveSelection({ sessionId: 'session-1', rowId: 'event-1' }, 'session-1', [latestRow])
    ).toBe(latestRow);
    expect(
      resolveSelection({ sessionId: 'session-1', rowId: 'event-1' }, 'session-2', [latestRow])
    ).toBeUndefined();

    const latestReplacementRow = {
      ...latestRow,
      id: 'event-latest',
      title: 'Read complete with fresh context',
    };
    expect(
      resolveSelection({ sessionId: 'session-1', rowId: 'step-1' }, 'session-1', [
        latestReplacementRow,
      ])
    ).toBe(latestReplacementRow);
  });

  it('does not steal detail focus when live row content refreshes under the same id', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/widgets/codex-shell/ui/ProgressInspectorContent.tsx'),
      'utf8'
    );

    expect(source).toMatch(
      /const selectedActivityFocusKey =\s*activitySelection\?\.sessionId === sessionId \? activitySelection\.rowId : undefined;/
    );
    expect(source).toContain('const selectedSubagentTaskId = selectedSubagentTask?.id;');
    expect(source).toContain('[selectedActivityFocusKey, selectedSubagentTaskId, prDetail]');
    expect(source).toContain('returnFocusRowIdRef.current = selectedActivityRowId;');
  });

  it('clears detail and focus-return state when the inspector session changes', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/widgets/codex-shell/ui/ProgressInspectorContent.tsx'),
      'utf8'
    );

    expect(source).toMatch(
      /useEffect\(\(\) => \{\s*setSelectedSubagent\(undefined\);\s*setActivitySelection\(undefined\);\s*setDetailView\(undefined\);\s*setPrDetail\(undefined\);\s*returnFocusRowIdRef\.current = undefined;\s*\}, \[sessionId\]\);/
    );
  });

  it('renders context rows and show-more as actionable inspector controls', () => {
    const contextItem = {
      id: 'file:src/App.tsx',
      kind: 'attachment',
      title: 'src/App.tsx',
      source: 'explicit-path',
      target: { type: 'file' as const, relativePath: 'src/App.tsx' },
      estimatedTokens: 120,
    };
    const SectionView = ProgressSectionViews.ProgressPopoverSectionView as ComponentType<
      ComponentProps<typeof ProgressSectionViews.ProgressPopoverSectionView> & {
        onOpenContextItem?: (item: typeof contextItem) => void;
      }
    >;
    const html = renderToStaticMarkup(
      <SectionView
        {...({
          language: 'en',
          section: {
            id: 'context',
            title: 'Context used',
            rows: [
              {
                id: `context-item:${contextItem.id}`,
                title: contextItem.title,
                subtitle: 'Explicit path · File · src/App.tsx · ~120 tokens',
                detail: 'Kind: attachment\nSource: Explicit path\nTarget: File · src/App.tsx',
                contextItem,
                icon: 'file',
              },
            ],
            hiddenRows: [
              {
                id: 'context-item:file:src/hidden.ts',
                title: 'src/hidden.ts',
                subtitle: 'Recent file · File · src/hidden.ts · ~80 tokens',
                icon: 'file',
              },
            ],
            hiddenCount: 1,
          },
          showDivider: false,
          collapsible: true,
          isOpen: true,
          onToggle: () => undefined,
          actionLabelFor: () => '',
          handlerForAction: () => undefined,
          onOpenContextItem: () => undefined,
        } as unknown as ComponentProps<typeof SectionView>)}
      />
    );

    expect(html).toContain('data-status-inspector-action="open-context-item"');
    expect(html).toContain('data-slot="thread-summary-panel-item"');
    expect(html).toContain('data-slot="thread-summary-panel-section"');
    expect(html).toContain('data-slot="thread-summary-panel-item-trigger"');
    expect(html).toContain('data-slot="thread-summary-panel-item-leading"');
    expect(html).toContain('data-slot="thread-summary-panel-item-label"');
    expect(html).toContain('data-status-inspector-action="show-more"');
    expect(html).toContain('px-3.5');
    expect(html).toContain('pb-3');
    expect(html).toContain('min-h-7');
    expect(html).toContain('text-base');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('src/hidden.ts');
  });

  it('passes the existing context navigation callback into visible inspector rows', () => {
    const storage = {
      getItem: () =>
        JSON.stringify({
          isPinned: true,
          collapsedSectionsBySession: { 'session-1': { context: false } },
        }),
      setItem: () => undefined,
    };
    vi.stubGlobal('window', { localStorage: storage });
    try {
      const Inspector = ProgressInspectorContent as ComponentType<
        ComponentProps<typeof ProgressInspectorContent> & {
          onOpenContextItem?: (item: unknown) => void;
        }
      >;
      const html = renderToStaticMarkup(
        <Inspector
          language="en"
          sessionId="session-1"
          statusDigest={{
            tone: 'complete',
            title: 'Complete',
            highlights: [],
            hiddenCount: 0,
            hasActivity: true,
            hasActionRequired: false,
          }}
          runEvents={[
            {
              id: 'context-loaded',
              sessionId: 'session-1',
              kind: 'thinking',
              status: 'complete',
              title: 'Context loaded',
              timestamp: new Date('2026-07-29T00:00:00Z'),
              contextPack: {
                version: 1,
                createdAt: '2026-07-29T00:00:00Z',
                summary: 'Loaded one context item.',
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
          ]}
          onOpenContextItem={() => undefined}
        />
      );

      expect(html).toContain('data-status-inspector-action="open-context-item"');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('renders timeline rows as focusable current-event buttons', () => {
    const ActivityDetails = ProgressTimelineViews.ProgressPopoverActivityDetails as ComponentType<
      ComponentProps<typeof ProgressTimelineViews.ProgressPopoverActivityDetails> & {
        onSelectRow?: (row: unknown) => void;
      }
    >;
    const html = renderToStaticMarkup(
      <ActivityDetails
        {...({
          hideLabel: 'Hide full run log',
          isOpen: true,
          onToggle: () => undefined,
          onSelectRow: () => undefined,
          rows: [
            {
              id: 'event-1',
              title: 'Read context',
              subtitle: 'Loaded one item',
              time: '12:00',
              status: 'complete',
              selected: true,
              stepIds: ['step-1'],
            },
          ],
          showLabel: 'View full run log',
          title: 'Full run log',
        } as ComponentProps<typeof ActivityDetails>)}
      />
    );

    expect(html).toMatch(/<button[^>]+data-status-inspector-activity-row="event-1"[^>]*>/);
    expect(html).toContain('data-slot="thread-summary-panel-section"');
    expect(html).toContain('data-slot="thread-summary-panel-item-button"');
    expect(html).toContain('data-slot="thread-summary-panel-item-leading"');
    expect(html).toContain('data-slot="thread-summary-panel-item-meta"');
    expect(html).toContain('aria-current="true"');
    const logToggle = html.match(
      /<button[^>]+data-status-inspector-activity-toggle="true"[^>]*>/
    )?.[0];
    const currentRow = html.match(
      /<button[^>]+data-status-inspector-activity-row="event-1"[^>]*>/
    )?.[0];
    expect(logToggle).toContain('aria-expanded="true"');
    expect(currentRow).toContain('aria-current="true"');
    expect(currentRow).not.toContain('aria-expanded');
  });

  it('renders event detail with Back and maps Escape to the same summary return', () => {
    const DetailView = (
      ProgressTimelineViews as unknown as {
        ActivityEventDetailView?: (props: {
          language: 'en';
          row: {
            id: string;
            title: string;
            subtitle: string;
            time: string;
            status: 'complete';
            selected: true;
            detail: {
              kind: string;
              runId: string;
              stepId: string;
              detail: string;
              contextItems: Array<{
                id: string;
                kind: string;
                title: string;
                source: string;
                target: { type: 'file'; relativePath: string };
                estimatedTokens: number;
              }>;
            };
          };
          onBack: () => void;
          onOpenContextItem: (item: unknown) => void;
        }) => ReactElement;
      }
    ).ActivityEventDetailView;
    expect(DetailView).toBeTypeOf('function');
    if (!DetailView) return;

    const onBack = vi.fn();
    const tree = DetailView({
      language: 'en',
      row: {
        id: 'event-1',
        title: 'Read context',
        subtitle: 'Loaded one item',
        time: '12:00',
        status: 'complete',
        selected: true,
        detail: {
          kind: 'tool',
          runId: 'run-1',
          stepId: 'step-1',
          detail: 'Context loaded safely.',
          contextItems: [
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
      onBack,
      onOpenContextItem: () => undefined,
    });
    const html = renderToStaticMarkup(tree);

    expect(html).toContain('data-status-inspector-event-detail');
    expect(html).toContain('Back to summary');
    expect(html).toContain('data-status-inspector-action="open-context-item"');

    const stopPropagation = vi.fn();
    (tree.props as { onKeyDown?: (event: unknown) => void }).onKeyDown?.({
      key: 'Escape',
      stopPropagation,
    });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(onBack).toHaveBeenCalledOnce();
  });

  it.each([
    ['zh', 'complete', 'tool', '状态: 已完成', '类型: 工具'],
    ['zh', 'done', 'model-call', '状态: 已完成', '类型: 模型调用'],
    ['zh', 'failed', 'approval', '状态: 失败', '类型: 审批'],
    ['zh', 'pending', 'plan', '状态: 待处理', '类型: 计划'],
    ['zh', 'running', 'usage', '状态: 进行中', '类型: 用量'],
    ['en', 'error', 'diff', 'Status: Failed', 'Kind: File changes'],
    ['zh', 'future-status', 'constructor', '状态: 未知状态', '类型: 其他'],
  ] as const)(
    'localizes %s activity detail for status %s and kind %s',
    (language, status, kind, statusLabel, kindLabel) => {
      const markup = renderToStaticMarkup(
        <ProgressTimelineViews.ActivityEventDetailView
          language={language}
          row={{
            id: 'event-1',
            title: 'Activity',
            time: '',
            status: status as ProgressTimelineViews.ProgressPopoverActivityDetailRow['status'],
            selected: false,
            stepIds: [],
            detail: { kind, targets: [], contextItems: [] },
          }}
          onBack={() => undefined}
        />
      );

      expect(markup).toContain(`>${statusLabel}</span>`);
      expect(markup).toContain(`>${kindLabel}</span>`);
      expect(markup).not.toContain('<details');
    }
  );

  it.each([
    ['zh', '技术详情'],
    ['en', 'Technical details'],
  ] as const)('puts activity IDs inside collapsed %s technical details', (language, summary) => {
    const markup = renderToStaticMarkup(
      <ProgressTimelineViews.ActivityEventDetailView
        language={language}
        row={{
          id: 'event-1',
          title: 'Read context',
          time: '',
          status: 'complete',
          selected: true,
          stepIds: ['step-498'],
          detail: {
            kind: 'tool',
            runId: 'run-409',
            stepId: 'step-498',
            toolName: 'read_files',
            targets: [],
            contextItems: [],
          },
        }}
        onBack={() => undefined}
      />
    );

    const details = markup.match(/<details\b[^>]*>.*?<\/details>/)?.[0] ?? '';
    expect(details).toContain(`>${summary}</summary>`);
    expect(details).not.toMatch(/<details\b[^>]*\bopen\b/);
    expect(details).toContain('run-409');
    expect(details).toContain('step-498');
    const primaryContent = markup.replace(details, '');
    expect(primaryContent).not.toContain('run-409');
    expect(primaryContent).not.toContain('step-498');
    expect(primaryContent).toContain('read_files');
  });

  it('opens sub-agent rows as a dedicated Codex-style detail surface', () => {
    const html = renderToStaticMarkup(
      <ProgressSectionViews.ProgressPopoverSectionView
        {...({
          language: 'zh',
          section: {
            id: 'agents',
            title: '子代理',
            rows: [
              {
                id: 'agent:worker-1',
                subagentId: 'worker-1',
                title: '检查侧栏',
                subtitle: '检查父子会话关系',
                icon: 'agents',
                tone: 'complete',
              },
            ],
          },
          showDivider: false,
          collapsible: true,
          isOpen: true,
          onToggle: () => undefined,
          actionLabelFor: () => '',
          handlerForAction: () => undefined,
          onSelectSubagent: () => undefined,
        } as unknown as ComponentProps<typeof ProgressSectionViews.ProgressPopoverSectionView>)}
      />
    );

    expect(html).toContain('data-status-inspector-action="open-subagent"');
  });

  it('renders a focused sub-agent detail view with back navigation and lifecycle evidence', () => {
    const DetailView = (
      ProgressSectionViews as unknown as {
        SubagentDetailView?: ComponentType<{
          language: 'zh';
          agent: {
            id: string;
            displayName: string;
            objective: string;
            role: 'worker';
            status: 'complete';
            result: string;
            startedAt: string;
            completedAt: string;
          };
          onBack: () => void;
        }>;
      }
    ).SubagentDetailView;
    if (!DetailView) {
      expect(DetailView).toBeTypeOf('function');
      return;
    }

    const html = renderToStaticMarkup(
      <DetailView
        language="zh"
        agent={{
          id: 'worker-1',
          displayName: '检查侧栏',
          objective: '检查父子会话关系',
          role: 'worker',
          status: 'complete',
          result: '确认子会话不应进入一级导航。',
          startedAt: '2026-07-28T00:00:00.000Z',
          completedAt: '2026-07-28T00:00:02.000Z',
        }}
        onBack={() => undefined}
      />
    );

    expect(html).toContain('data-subagent-detail');
    expect(html).toContain('返回摘要');
    expect(html).toContain('检查父子会话关系');
    expect(html).toContain('确认子会话不应进入一级导航。');
    expect(html).toContain('2 秒');
  });

  it('keeps the session log collapsed without repeating the conversation checklist', () => {
    const markup = renderToStaticMarkup(
      <CodexProgressDock
        language="zh"
        open
        top={48}
        right={8}
        bottom={8}
        width={320}
        minWidth={280}
        maxWidth={520}
        defaultWidth={320}
        closeThreshold={220}
        repositionMs={160}
        onWidthChange={() => undefined}
        statusDigest={{
          tone: 'running',
          title: '正在执行',
          highlights: [],
          hiddenCount: 0,
          hasActivity: true,
          hasActionRequired: false,
        }}
        taskProgress={{
          id: 'task-1',
          status: 'running',
          completedCount: 0,
          totalCount: 1,
          steps: [{ id: 'inspect', title: '检查事件流', status: 'running' }],
        }}
        runEvents={[
          {
            id: 'tool-detail',
            sessionId: 'session-1',
            runId: 'run-1',
            stepId: 'tool-1',
            eventType: 'run:step:complete',
            kind: 'tool',
            title: 'read_files',
            result: 'diagnostic-only-output',
            status: 'complete',
            timestamp: '2026-07-23T00:00:00.000Z',
          },
        ]}
        onClose={() => undefined}
      />
    );

    expect(markup).toContain('会话雷达');
    expect(markup).not.toContain('检查事件流');
    expect(markup).not.toContain('0/1');
    expect(markup).toContain('查看完整运行日志');
    expect(markup).not.toContain('收起完整运行日志');
    expect(markup).not.toContain('diagnostic-only-output');
    expect(markup).not.toContain('<button disabled=""');
  });

  it('leaves live linear steps in the conversation without an empty todo placeholder', () => {
    const markup = renderToStaticMarkup(
      <CodexProgressDock
        language="en"
        open
        top={48}
        right={8}
        bottom={8}
        width={320}
        minWidth={280}
        maxWidth={520}
        defaultWidth={320}
        closeThreshold={220}
        repositionMs={160}
        onWidthChange={() => undefined}
        statusDigest={{
          tone: 'running',
          title: 'Running',
          highlights: [],
          hiddenCount: 0,
          hasActivity: true,
          hasActionRequired: false,
        }}
        taskProgress={{
          id: 'task-1',
          status: 'running',
          completedCount: 0,
          totalCount: 2,
          steps: [
            { id: 'inspect', title: 'Inspect event flow', status: 'running' },
            { id: 'verify', title: 'Verify Electron output', status: 'pending' },
          ],
        }}
        onClose={() => undefined}
      />
    );

    expect(markup).toContain('Session radar');
    expect(markup).not.toContain('Inspect event flow');
    expect(markup).not.toContain('Verify Electron output');
    expect(markup).not.toContain('No todos yet');
  });
});
