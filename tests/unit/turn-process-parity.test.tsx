import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunBlock } from '../../src/entities/run';
import {
  BotMessageTimeline,
  type BotMessageTimelineProps,
} from '../../src/modules/bot-shell/components/BotMessageTimeline';
import { BotTurnProcessRow } from '../../src/modules/bot-shell/components/BotTurnProcessRow';
import { getBotAppearance } from '../../src/modules/bot-shell/model/botAppearance';
import type { BotMessage } from '../../src/modules/bot-shell/model/types';
import { OriaCoreTurnProcessBlock } from '../../src/modules/chat-shell/components/OriaCoreTurnProcessBlock';
import {
  singleToolRowSummary,
  totalThinkingElapsedMs,
} from '../../src/modules/chat-shell/components/oriaCoreProcessSummary';
import { collapseConsecutiveToolBlocks } from '../../src/modules/chat-shell/components/runActivityPresentation';
import { useDisplayedProposalReceipts } from '../../src/shared/ui/ProposalDecisionPill';

afterEach(cleanup);

function tool(id: string, toolName: string, input: RunBlock['input']): RunBlock {
  return { id, kind: 'tool', status: 'complete', title: toolName, toolName, input };
}

describe('Workbench process disclosure', () => {
  it.each([
    ['zh', '已执行 18s · 4 步操作'],
    ['en', 'Worked for 18s · 4 steps'],
  ] as const)('uses concise %s copy and sums the available timing samples', (language, label) => {
    const elapsedMs = totalThinkingElapsedMs([
      { id: 'first', kind: 'thinking', text: 'First', elapsedMs: 12000 },
      { id: 'untimed', kind: 'thinking', text: 'Untimed' },
      { id: 'invalid', kind: 'thinking', text: 'Invalid', elapsedMs: Infinity },
      { id: 'last', kind: 'thinking', text: 'Last', elapsedMs: 6000 },
    ]);
    expect(elapsedMs).toBe(18000);
    const { container } = render(
      <OriaCoreTurnProcessBlock elapsedMs={elapsedMs} toolCount={4} language={language}>
        Process
      </OriaCoreTurnProcessBlock>
    );
    const summary = screen.getByText(label).closest('summary')!;
    const disclosure = container.querySelector('details')!;
    expect(disclosure.open).toBe(false);
    expect(summary.querySelector('svg')?.getAttribute('width')).toBe('12');
    fireEvent.click(summary);
    expect(disclosure.open).toBe(true);
  });

  it.each([
    ['en', 'Read 3 files · Ran 2 commands'],
    ['zh', '阅读了 3 个文件 · 执行了 2 条命令'],
  ] as const)('summarizes consecutive tools by action in %s', (language, summary) => {
    const tools = [
      tool('a', 'read_file', { path: 'src/a' }),
      tool('b', 'mcp__workspace__read_file', { path: 'src/b' }),
      tool('c', 'read_file', { path: 'src/c' }),
      tool('d', 'terminal', { command: 'ls' }),
      tool('e', 'exec_command', { cmd: 'pwd' }),
    ];
    expect(collapseConsecutiveToolBlocks(tools, language)).toEqual([
      { id: 'collapsed-tools-a', kind: 'collapsed', blocks: tools, summary },
    ]);
    expect(
      singleToolRowSummary(tool('x', 'edit_file', { path: 'src/BotInfoDrawer.tsx' }), language)
    ).toBe(language === 'zh' ? '编辑了 BotInfoDrawer.tsx' : 'Edited BotInfoDrawer.tsx');
    expect(
      singleToolRowSummary(tool('y', 'search_files', { pattern: 'FullAccessNotice' }), language)
    ).toBe(language === 'zh' ? '搜索了 "FullAccessNotice"' : 'Searched "FullAccessNotice"');
  });
});

const reasoning = 'Private reasoning for this turn.';
const toolSteps: NonNullable<BotMessage['toolSteps']> = [
  { id: 'read-1', name: 'mcp__workspace__read_file', status: 'complete', summary: 'first.txt' },
  { id: 'read-2', name: 'read_file', status: 'complete', summary: 'second.txt' },
  { id: 'search-1', name: 'search_files', status: 'complete' },
  { id: 'search-2', name: 'web_search', status: 'complete' },
  { id: 'unknown', name: 'internal_lookup_slug', status: 'error' },
];
const answer: BotMessage = { id: 'answer', role: 'assistant', text: 'Done.', reasoning, toolSteps };

function BotTimeline({
  showProcessTrace,
  archivesAndDigest = false,
  active = 'thread',
  hasDraftProcess = true,
  language = 'en',
  draft = '',
  activeToolIds,
  draftToolSteps,
  appearance,
  decisionPending = false,
  error,
}: {
  showProcessTrace: boolean;
  archivesAndDigest?: boolean;
  active?: 'thread' | 'controller' | 'settled';
  hasDraftProcess?: boolean;
  language?: BotMessageTimelineProps['language'];
  draft?: string;
  activeToolIds?: readonly string[];
  draftToolSteps?: BotMessage['toolSteps'];
  appearance?: BotMessageTimelineProps['bot']['appearance'];
  decisionPending?: boolean;
  error?: string;
}) {
  const proposalReceipts = useDisplayedProposalReceipts();
  const controller = {
    archivedContexts: archivesAndDigest
      ? [{ id: 'archived', messages: [{ ...answer, id: 'archive', text: 'Earlier answer.' }] }]
      : [],
    running: active === 'controller',
    thread: {
      running: active === 'thread',
      error,
      draft,
      draftReasoning: active !== 'settled' && hasDraftProcess ? reasoning : undefined,
      draftToolSteps:
        draftToolSteps ?? (active !== 'settled' && hasDraftProcess ? toolSteps : undefined),
      activeToolIds,
      messages: archivesAndDigest
        ? [{ ...answer, kind: 'digest', digestSource: 'routine', text: 'Heartbeat.' }]
        : active === 'settled'
          ? [answer]
          : [],
    },
  } as BotMessageTimelineProps['controller'];
  return (
    <BotMessageTimeline
      controller={controller}
      bot={
        {
          kind: 'direct',
          profile: 'specialist',
          displayName: 'Bot',
          appearance,
        } as BotMessageTimelineProps['bot']
      }
      language={language}
      slug="specialist"
      conversationKey="parity"
      isVisible
      stageCanvasOpen={false}
      timelineRef={createRef<HTMLDivElement>()}
      latestAssistantNodeRef={createRef<HTMLDivElement>()}
      scrolledAway={false}
      decisionPending={decisionPending}
      voiceListening={false}
      composerDisabled={false}
      onApplyStarterPrompt={vi.fn()}
      showProcessTrace={showProcessTrace}
      draftChangesCount={0}
      hasDraftProcess={active !== 'settled' && hasDraftProcess}
      activityDelegations={[]}
      settledApprovals={[]}
      renderApprovalCard={() => null}
      pendingPrompt={null}
      currentReceipts={new Map()}
      onRefreshPendingPrompt={vi.fn()}
      latestAssistant={active === 'settled' ? answer : null}
      proposalReceipts={proposalReceipts}
    />
  );
}

describe('Object companion in a direct reply', () => {
  it('keeps the selected portrait beside streamed and finished prose without duplicating the live indicator', () => {
    const appearance = { ...getBotAppearance(null), persona: 'paper-plane' as const };
    const { container, rerender } = render(
      <BotTimeline appearance={appearance} draft="A partial reply" showProcessTrace={false} />
    );
    const turn = '.bot-turn--assistant[data-portrait-gutter]';
    const avatar = '[data-object-companion="paper-plane"]';
    expect(container.querySelectorAll(`${turn} ${avatar}`)).toHaveLength(1);
    expect(container.querySelector('.bot-live-turn-orb')).toBeNull();

    rerender(<BotTimeline appearance={appearance} active="settled" showProcessTrace={false} />);
    expect(container.querySelectorAll(`${turn} ${avatar}`)).toHaveLength(1);
    rerender(<BotTimeline active="settled" showProcessTrace={false} />);
    expect(
      container
        .querySelector(`${turn} [data-object-companion]`)
        ?.getAttribute('data-object-companion')
    ).toBe(getBotAppearance('specialist').persona);
    const photoDataUrl = 'data:image/png;base64,YQ==';
    rerender(
      <BotTimeline
        active="settled"
        showProcessTrace={false}
        appearance={{ ...appearance, photoDataUrl }}
      />
    );
    expect(container.querySelector(`${turn} img`)?.getAttribute('src')).toBe(photoDataUrl);
    expect(container.querySelector(`${turn} [data-object-companion]`)).toBeNull();
  });
});

describe('Bot process disclosure', () => {
  it('hands the live indicator to a pending decision or failure and keeps timer ticks silent', () => {
    const { container, rerender } = render(<BotTimeline showProcessTrace={false} />);
    expect(container.querySelector('.bot-live-turn time')?.getAttribute('aria-hidden')).toBe(
      'true'
    );
    rerender(<BotTimeline showProcessTrace={false} decisionPending />);
    expect(container.querySelector('.bot-live-turn')).toBeNull();
    rerender(<BotTimeline showProcessTrace={false} error="Could not finish" />);
    expect(container.querySelector('.bot-live-turn')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Could not finish');
    rerender(<BotTimeline showProcessTrace decisionPending />);
    expect(
      container
        .querySelector('[data-bot-turn-process]')
        ?.getAttribute('data-bot-turn-process-state')
    ).toBe('waiting');
    expect(container.querySelector('.bot-turn-process [data-oria-mascot]')).toBeNull();
  });

  it.each(['thread', 'controller'] as const)('uses one live status for %s streaming', (active) => {
    const { container, rerender } = render(<BotTimeline showProcessTrace active={active} />);
    expect(container.querySelectorAll('[data-bot-turn-process]')).toHaveLength(1);
    expect(container.querySelector('.bot-live-turn')).toBeNull();
    expect(screen.getByText(reasoning)).toBeTruthy();

    rerender(<BotTimeline showProcessTrace={false} active={active} />);
    expect(container.querySelector('[data-bot-turn-process]')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(
      /^Completed 4 steps, drafting reply…\s+0s$/
    );
    expect(screen.queryByText(reasoning)).toBeNull();

    rerender(<BotTimeline showProcessTrace active={active} hasDraftProcess={false} />);
    expect(container.querySelector('[data-bot-turn-process]')).toBeNull();
    expect(container.querySelectorAll('.bot-live-turn')).toHaveLength(1);
  });

  it.each([
    ['en', 'Completed 2 steps, drafting reply…'],
    ['zh', '已完成 2 步，正在整理回复…'],
  ] as const)('shows the %s 3-phase stage progression after tools complete', (language, copy) => {
    const completedSteps: NonNullable<BotMessage['toolSteps']> = [
      { id: 'one', name: 'read_file', status: 'complete', summary: 'first.txt' },
      { id: 'two', name: 'search_files', status: 'complete' },
    ];
    render(
      <BotTimeline showProcessTrace={false} language={language} draftToolSteps={completedSteps} />
    );
    expect(screen.getByRole('status').textContent).toMatch(new RegExp(`^${copy}\\s+0s$`));
  });

  it.each([
    ['en', 'Run command… · ssh prod', 'ssh prod'],
    ['zh', '正在执行命令…', 'ssh prod'],
  ] as const)(
    'keeps %s live status below streaming prose while a tool runs',
    (language, copy, summary) => {
      const runningSteps: NonNullable<BotMessage['toolSteps']> = [
        { id: 'done', name: 'read_file', status: 'complete', summary: 'first.txt' },
        { id: 'run', name: 'exec_command', status: 'running', summary },
      ];
      const { container } = render(
        <BotTimeline
          showProcessTrace={false}
          language={language}
          draft="Interim paragraph."
          activeToolIds={['run']}
          draftToolSteps={runningSteps}
        />
      );
      const live = container.querySelector('.bot-live-turn');
      expect(live).toBeTruthy();
      expect(live?.textContent).toMatch(new RegExp(`^${copy}\\s+0s$`));
      expect(live?.previousElementSibling?.classList.contains('bot-turn-bubble')).toBe(true);
      expect(container.querySelector('[data-bot-turn-process]')).toBeNull();
    }
  );

  it('applies the process switch to archived replies and routine digests without hiding their text', () => {
    const { container, rerender } = render(
      <BotTimeline archivesAndDigest showProcessTrace={false} active="settled" />
    );
    expect(screen.getByText('Earlier answer.')).toBeTruthy();
    expect(screen.getByText('Heartbeat.')).toBeTruthy();
    expect(container.querySelector('[data-bot-turn-process]')).toBeNull();
    rerender(<BotTimeline archivesAndDigest showProcessTrace active="settled" />);
    expect(container.querySelectorAll('[data-bot-turn-process]')).toHaveLength(2);
    rerender(<BotTimeline archivesAndDigest showProcessTrace={false} active="settled" />);
    expect(container.querySelector('[data-bot-turn-process]')).toBeNull();
  });

  it('hides the settled process header when the reasoning trace is off', () => {
    const { container, rerender } = render(
      <BotTimeline showProcessTrace={false} active="settled" />
    );
    expect(container.querySelector('[data-bot-turn-process]')).toBeNull();
    expect(screen.queryByRole('button', { name: '5 steps' })).toBeNull();
    expect(screen.getByText('Done.')).toBeTruthy();

    rerender(<BotTimeline showProcessTrace active="settled" />);
    expect(screen.getByRole('button', { name: /Completed 5 steps/ })).toBeTruthy();
  });

  it.each([
    ['en', 18000, toolSteps.slice(0, 2), 'Worked for 18s · 2 steps'],
    ['zh', 18000, toolSteps.slice(0, 2), '已执行 18s · 2 步操作'],
    ['en', 12000, [], 'Thought for 12s'],
    ['zh', 12000, [], '已思考 12s'],
  ] as const)('uses concise %s duration copy', (language, durationMs, toolSteps, title) => {
    render(
      <BotTurnProcessRow
        message={{ ...answer, toolSteps }}
        language={language}
        durationMs={durationMs}
      />
    );
    expect(screen.getByRole('button', { name: title })).toBeTruthy();
  });
});
