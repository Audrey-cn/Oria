// @vitest-environment jsdom
import { useState } from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentRunEvent, RunContextPack } from '../../src/entities/run';
import { buildContextView } from '../../src/features/run-activity/model/context-view';
import { buildTimelineView } from '../../src/features/run-activity/model/timeline-view';
import { ContextTab } from '../../src/widgets/detail-panel/ui/tabs/ContextTab';
import { TimelineTab } from '../../src/widgets/detail-panel/ui/tabs/TimelineTab';
import { focusExplorerOrigin } from '../../src/widgets/detail-panel/ui/tabs/explorer-focus';
import {
  createWorkspacePanelState,
  openWorkspaceTabFromRequest,
} from '../../src/widgets/codex-shell/model/workspace-tab-controller';

const contextPack: RunContextPack = {
  version: 1,
  createdAt: '2026-07-30T10:00:00.000Z',
  summary: 'Context ready',
  budget: {
    budgetTokens: 1_000,
    estimatedTokens: 600,
    remainingTokens: 400,
    usageRatio: 0.6,
    warningThreshold: 0.7,
    compactThreshold: 0.9,
    pressure: 'normal',
    itemCount: 1,
    truncatedItemCount: 0,
    byKind: { file: 1 },
    byBucket: {},
  },
  items: [
    {
      id: 'ctx-file',
      kind: 'file',
      title: 'App source',
      source: 'explicit-path',
      target: { type: 'file', relativePath: 'src/App.tsx' },
      estimatedTokens: 600,
      control: { pinned: true },
    },
  ],
};

const events: AgentRunEvent[] = [
  {
    id: 'context-event',
    sessionId: 'session-1',
    kind: 'context',
    title: 'Context',
    status: 'complete',
    timestamp: new Date('2026-07-30T10:00:00.000Z'),
    contextPack,
  },
  {
    id: 'step-event',
    sessionId: 'session-1',
    kind: 'tool',
    title: 'Read file',
    status: 'complete',
    timestamp: new Date('2026-07-30T10:00:01.000Z'),
    stepId: 'step-read',
  },
];

describe('context and timeline workspace tabs', () => {
  it('labels provider usage as measured in the Context panel', () => {
    const measuredEvents: AgentRunEvent[] = [
      { ...events[0], runId: 'run-measured' },
      {
        ...events[1],
        runId: 'run-measured',
        tokenUsage: {
          inputTokens: 500,
          outputTokens: 125,
          totalTokens: 625,
          cachedInputTokens: 100,
          cacheWriteInputTokens: 0,
          modelContextWindow: 1_000,
          source: 'provider',
        },
      },
    ];
    const panelMarkup = renderToStaticMarkup(
      <ContextTab
        language="en"
        view={buildContextView(measuredEvents)}
        onSelectionChange={vi.fn()}
      />
    );

    expect(panelMarkup).toContain('625 tokens');
    expect(panelMarkup).toContain('provider reported');
    expect(panelMarkup).not.toContain('~625 tokens');
  });

  it('keeps measured usage on the active budget and restores focus after Escape and Back', async () => {
    const view = buildContextView([
      {
        ...events[0],
        runId: 'earlier',
        tokenUsage: {
          inputTokens: 700,
          outputTokens: 50,
          totalTokens: 750,
          cachedInputTokens: 400,
          cacheWriteInputTokens: 0,
          modelContextWindow: 1_000_000,
          source: 'provider',
        },
      },
    ]);
    function Explorer() {
      const [selection, setSelection] = useState<string>();
      return (
        <ContextTab
          language="en"
          view={view}
          activeModelContext={{
            providerId: 'deepseek',
            modelId: 'deepseek-v4-flash',
            contextWindowTokens: 1_000_000,
            budgetTokens: 950_000,
            contextWindowSource: 'manual-override',
          }}
          selectedItemId={selection}
          onSelectionChange={setSelection}
        />
      );
    }
    const panel = render(<Explorer />);
    try {
      const meter = panel.getByRole('progressbar', { name: 'Context token usage' });
      expect(meter.getAttribute('aria-valuemax')).toBe('950000');
      expect(meter.getAttribute('aria-valuenow')).toBe('750');
      expect(meter.querySelector('[data-context-token-meter]')).toBeTruthy();
      expect(panel.getByText('Earlier run snapshot')).toBeTruthy();
      expect(panel.getByText(/Provider reported 750 tokens/)).toBeTruthy();
      const origin = () => panel.getByRole('button', { name: /App source/ });
      for (const action of ['Escape', 'Back']) {
        fireEvent.click(origin());
        const heading = panel.getByRole('heading', { name: 'App source' });
        expect(document.activeElement).toBe(heading);
        if (action === 'Escape') fireEvent.keyDown(heading, { key: 'Escape' });
        else fireEvent.click(panel.getByRole('button', { name: 'Back to context' }));
        await waitFor(() => expect(document.activeElement).toBe(origin()));
      }
    } finally {
      panel.unmount();
    }
  });

  it('restores focus to the exact stable origin row after Back or Escape', () => {
    const firstFocus = vi.fn();
    const secondFocus = vi.fn();
    const rows = [
      { dataset: { contextItemId: 'ctx-first' }, focus: firstFocus },
      { dataset: { contextItemId: 'ctx-file' }, focus: secondFocus },
    ] as unknown as HTMLButtonElement[];

    expect(focusExplorerOrigin(rows, 'contextItemId', 'ctx-file')).toBe(true);
    expect(firstFocus).not.toHaveBeenCalled();
    expect(secondFocus).toHaveBeenCalledOnce();
    expect(focusExplorerOrigin(rows, 'contextItemId', 'missing')).toBe(false);
  });

  it('keeps Context and Timeline as real singleton tabs while refreshing selection state', () => {
    let state = createWorkspacePanelState();
    state = openWorkspaceTabFromRequest(state, {
      kind: 'context',
      mode: 'ensure',
      source: 'run-step',
      state: { selectedItemId: 'ctx-file', focusRequest: 1 },
    });
    state = openWorkspaceTabFromRequest(state, {
      kind: 'context',
      mode: 'ensure',
      source: 'manual',
      state: { selectedItemId: 'ctx-other', focusRequest: 2 },
    });
    state = openWorkspaceTabFromRequest(state, {
      kind: 'timeline',
      mode: 'ensure',
      source: 'run-step',
      state: { selectedEventKey: 'step:step-read', focusRequest: 3 },
    });
    state = openWorkspaceTabFromRequest(state, {
      kind: 'timeline',
      mode: 'ensure',
      source: 'manual',
      state: { focusRequest: 4 },
    });

    expect(state.tabs.map((tab) => tab.id)).toEqual(['context', 'timeline']);
    expect(state.tabs[0].state).toEqual({ selectedItemId: 'ctx-other', focusRequest: 2 });
    expect(state.tabs[1].state).toEqual({ focusRequest: 4 });
  });

  it('renders Context budget semantics and stable list/detail identifiers', () => {
    const view = buildContextView(events);
    const listMarkup = renderToStaticMarkup(
      <ContextTab language="en" view={view} onSelectionChange={vi.fn()} />
    );
    const detailMarkup = renderToStaticMarkup(
      <ContextTab
        language="en"
        view={view}
        selectedItemId="ctx-file"
        focusRequest={1}
        onSelectionChange={vi.fn()}
      />
    );

    expect(listMarkup).toContain('role="progressbar"');
    expect(listMarkup).toContain('aria-valuenow="600"');
    expect(listMarkup).toContain('role="list"');
    expect(listMarkup).toContain('data-context-item-id="ctx-file"');
    expect(detailMarkup).toContain('data-context-detail-id="ctx-file"');
    expect(detailMarkup).toContain('Back to context');
    expect(detailMarkup).toContain('Pinned');
  });

  it('distinguishes the current model capacity from an earlier run snapshot', () => {
    const view = buildContextView([
      {
        ...events[0],
        contextPack: {
          ...contextPack,
          summary: 'Loaded 1 context item(s), ~600/1000 tokens.',
        },
      },
    ]);
    const markup = renderToStaticMarkup(
      <ContextTab
        language="en"
        view={view}
        activeModelContext={{
          providerId: 'deepseek',
          modelId: 'deepseek-v4-flash',
          contextWindowTokens: 1_000_000,
          budgetTokens: 950_000,
          contextWindowSource: 'built-in-catalog',
        }}
        onSelectionChange={vi.fn()}
      />
    );

    expect(markup).toContain('Current model');
    expect(markup).toContain('deepseek-v4-flash');
    expect(markup).toContain('950000');
    expect(markup).toContain('Earlier run snapshot');
    expect(markup).toContain('aria-valuemax="950000"');
    expect(markup).toContain('949400');
    expect(markup).toContain('Snapshot estimate: ~600 tokens across 1 context item.');
    expect(markup).not.toContain('~600/1000');
  });

  it('redacts every visible Context identifier, source, and absolute target while retaining raw selection data', () => {
    const secretId = 'context-token=sk-secret-123456789';
    const secretPath = '/Users/alice/project/token=sk-path-secret-123456789';
    const secretEvents: AgentRunEvent[] = [
      {
        ...events[0],
        contextPack: {
          ...contextPack,
          items: [
            {
              id: secretId,
              kind: 'file',
              title: 'Secret context',
              source: 'Authorization: Bearer source-secret-123456789',
              target: { type: 'file', path: secretPath },
              estimatedTokens: 600,
            },
          ],
        },
      },
    ];
    const view = buildContextView(secretEvents);
    const markup = renderToStaticMarkup(
      <ContextTab
        language="en"
        view={view}
        selectedItemId={secretId}
        focusRequest={1}
        onSelectionChange={vi.fn()}
      />
    );
    const text = visibleText(markup);

    expect(markup).toContain(`data-context-detail-id="${secretId}"`);
    expect(text).not.toContain(secretId);
    expect(text).not.toContain(secretPath);
    expect(text).not.toContain('source-secret-123456789');
    expect(text).toContain('context-token=[REDACTED]');
    expect(text).toContain('Authorization: Bearer [REDACTED]');
    expect(text).toContain('~/project/token=[REDACTED]');
  });

  it('clamps over-limit progress semantics while announcing the real estimate', () => {
    const overLimitEvents: AgentRunEvent[] = [
      {
        ...events[0],
        contextPack: {
          ...contextPack,
          budget: {
            ...contextPack.budget,
            estimatedTokens: 1_500,
            remainingTokens: -500,
            usageRatio: 1.5,
            pressure: 'over-limit',
          },
        },
      },
    ];
    const markup = renderToStaticMarkup(
      <ContextTab
        language="en"
        view={buildContextView(overLimitEvents)}
        onSelectionChange={vi.fn()}
      />
    );

    expect(markup).toContain('aria-valuemax="1000"');
    expect(markup).toContain('aria-valuenow="1000"');
    expect(markup).toContain('aria-valuetext="1500 / 1000 tokens (150%)"');
  });

  it('renders the full Timeline and exposes accessible structured artifact actions', () => {
    const timelineEvents = Array.from({ length: 18 }, (_, index) => ({
      id: `event-${index}`,
      sessionId: 'session-1',
      kind: 'tool',
      title: `Event ${index}`,
      status: 'complete' as const,
      timestamp: new Date(1_722_333_600_000 + index * 1_000),
      stepId: `step-${index}`,
      turnItem:
        index === 17
          ? {
              itemId: 'artifact-17',
              type: 'artifact' as const,
              target: { type: 'file' as const, value: 'src/final.ts', title: 'Final source' },
            }
          : undefined,
    }));
    const view = buildTimelineView(timelineEvents);
    const listMarkup = renderToStaticMarkup(
      <TimelineTab language="en" view={view} onSelectionChange={vi.fn()} />
    );
    const detail = render(
      <TimelineTab
        language="en"
        view={view}
        selectedEventKey="item:artifact-17"
        focusRequest={1}
        onSelectionChange={vi.fn()}
        onOpenArtifact={vi.fn()}
      />
    );

    expect(listMarkup.match(/data-timeline-event-key=/g) ?? []).toHaveLength(18);
    expect(detail.getByRole('button', { name: 'Back to timeline' })).toBeTruthy();
    expect(detail.getByRole('button', { name: 'Open Final source file' })).toBeTruthy();
  });

  it('announces localized Timeline status text in addition to the color marker', () => {
    const view = buildTimelineView(events);
    const englishMarkup = renderToStaticMarkup(
      <TimelineTab language="en" view={view} onSelectionChange={vi.fn()} />
    );
    const chineseMarkup = renderToStaticMarkup(
      <TimelineTab language="zh" view={view} onSelectionChange={vi.fn()} />
    );

    expect(englishMarkup).toContain('Status: Complete');
    expect(chineseMarkup).toContain('状态：已完成');
  });

  it('keeps last-good Timeline events visible while a failed refresh is retryable', () => {
    const view = buildTimelineView(events);
    const html = renderToStaticMarkup(
      <TimelineTab
        language="en"
        view={view}
        readState={{ status: 'stale', error: 'Timeline refresh failed.' }}
        onRetry={vi.fn()}
        onSelectionChange={vi.fn()}
      />
    );

    expect(html).toContain('data-timeline-read-state="stale"');
    expect(html).toContain('Timeline refresh failed.');
    expect(html).toContain('Retry');
    expect(html).toContain('data-timeline-event-key');
  });

  it('shows an explicit Timeline error instead of presenting a failed read as empty', () => {
    const html = renderToStaticMarkup(
      <TimelineTab
        language="en"
        view={buildTimelineView([])}
        readState={{ status: 'error', error: 'Timeline unavailable.' }}
        onRetry={vi.fn()}
        onSelectionChange={vi.fn()}
      />
    );

    expect(html).toContain('data-timeline-read-state="error"');
    expect(html).toContain('Timeline unavailable.');
    expect(html).not.toContain('No retained events are available');
  });

  it('keeps last-good Context evidence visible with a retryable stale notice', () => {
    const html = renderToStaticMarkup(
      <ContextTab
        language="en"
        view={buildContextView(events)}
        readState={{ status: 'stale', error: 'Context refresh failed.' }}
        onRetry={vi.fn()}
        onSelectionChange={vi.fn()}
      />
    );

    expect(html).toContain('data-context-read-state="stale"');
    expect(html).toContain('Context refresh failed.');
    expect(html).toContain('data-context-item-id="ctx-file"');
    expect(html).toContain('Retry');
  });

  it('shows Context read failure instead of claiming no snapshot exists', () => {
    const html = renderToStaticMarkup(
      <ContextTab
        language="en"
        readState={{ status: 'error', error: 'Context unavailable.' }}
        onRetry={vi.fn()}
        onSelectionChange={vi.fn()}
      />
    );

    expect(html).toContain('data-context-read-state="error"');
    expect(html).toContain('Context unavailable.');
    expect(html).not.toContain('No context snapshot is available');
  });
});

function visibleText(markup: string) {
  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
