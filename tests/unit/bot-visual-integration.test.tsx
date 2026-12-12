import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotTaskInboxModal } from '../../src/modules/bot-shell/components/BotTaskInboxDrawer';
import { BotLiveStatusStrip } from '../../src/modules/bot-shell/components/BotLiveStatusStrip';
import { BotListSidebar } from '../../src/modules/bot-shell/components/BotListSidebar';
import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import type { BotCardView } from '../../src/modules/bot-shell/model/types';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';

afterEach(cleanup);

const botShellStyles = readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8');
const inboxStyles = readFileSync('src/modules/bot-shell/components/bot-task-inbox.css', 'utf8');
const modalStyles = readFileSync('src/modules/bot-shell/components/bot-modals.css', 'utf8');

function task(overrides: Partial<BotTaskRecord> = {}): BotTaskRecord {
  return {
    id: 't1',
    botId: 'alpha',
    title: 'Alpha background task',
    prompt: 'Keep working',
    tier: 'long-running',
    backend: 'oriaCore',
    status: 'running',
    budget: { maxDurationMs: 60000, maxRetries: 1, checkpointIntervalMs: 10000 },
    createdAt: 1,
    updatedAt: 1,
    retryCount: 0,
    approvals: [],
    tokenUsage: { input: 0, output: 0, total: 0 },
    eventSeq: 0,
    ...overrides,
  };
}

function controller(tasks: BotTaskRecord[]): BotTasksController {
  return {
    tasks,
    error: null,
    acknowledgeTask: vi.fn(),
    loadEvents: vi.fn(async () => []),
    resolveApproval: vi.fn(),
    pauseTask: vi.fn(),
    resumeTask: vi.fn(),
    cancelTask: vi.fn(),
  } as unknown as BotTasksController;
}

function stylesheet(text: string) {
  const { container } = render(<style>{text}</style>);
  const rules = Array.from(container.querySelector('style')!.sheet!.cssRules);
  function styles(selector: string) {
    const rule = rules.find(
      (entry) => (entry as CSSStyleRule).selectorText?.replace(/\s+/g, ' ') === selector
    ) as CSSStyleRule | undefined;
    expect(rule, selector).toBeTruthy();
    return rule!.style;
  }
  return { rules, styles };
}

describe('centered glassmorphic task inbox modal', () => {
  it('renders a wide frosted dialog that closes on Esc and backdrop click', () => {
    render(<style>{modalStyles + inboxStyles}</style>);
    const onClose = vi.fn();
    render(<BotTaskInboxModal controller={controller([])} language="en" onClose={onClose} />);
    const modal = screen.getByRole('dialog', { name: 'Task inbox' });
    expect(modal.classList.contains('bot-glass-modal')).toBe(true);
    expect(modal.classList.contains('bot-task-inbox-modal')).toBe(true);
    const style = getComputedStyle(modal);
    expect(style.maxWidth).toBe('620px');
    expect(style.backdropFilter).toContain('blur');
    // jsdom resolves vw to px and drops var() border shorthands: assert the rules.
    const { styles } = stylesheet(inboxStyles);
    expect(styles('.bot-glass-modal.bot-task-inbox-modal').getPropertyValue('width')).toBe('92vw');
    const { styles: modalRules } = stylesheet(modalStyles);
    expect(modalRules('.bot-glass-modal').getPropertyValue('border')).toContain(
      '--oria-border-subtle'
    );
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(document.querySelector('.bot-modal-backdrop')!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('keeps filter count pills monochrome with an amber dot only for pending approvals', () => {
    render(<style>{modalStyles + inboxStyles}</style>);
    const approval = task({
      id: 'ap',
      status: 'awaiting_approval',
      approvals: [
        { id: 'a1', kind: 'command', summary: 'Run script', risk: 'normal', requestedAt: 1 },
      ],
    });
    const { unmount } = render(
      <BotTaskInboxModal controller={controller([approval])} language="en" onClose={vi.fn()} />
    );
    const modal = screen.getByRole('dialog', { name: 'Task inbox' });
    const counts = modal.querySelectorAll('.bot-task-count');
    expect(counts).toHaveLength(4);
    const { styles } = stylesheet(inboxStyles);
    for (const count of counts) {
      expect(count.matches('.bot-task-entry-badge, .bot-task-count')).toBe(true);
      const background = styles('.bot-task-entry-badge, .bot-task-count').getPropertyValue(
        'background'
      );
      expect(background).not.toContain('--oria-accent-teal');
      expect(background).toContain('color-mix');
    }
    const dot = modal.querySelector('[data-bot-approval-dot]')!;
    expect(dot).toBeTruthy();
    expect(dot.matches('.bot-task-count-dot')).toBe(true);
    expect(styles('.bot-task-count-dot').getPropertyValue('background')).toContain(
      '--oria-status-warning'
    );
    expect(dot.closest('[role="tab"]')?.textContent).toContain('Approvals');
    unmount();
    render(<BotTaskInboxModal controller={controller([])} language="en" onClose={vi.fn()} />);
    expect(document.querySelector('[data-bot-approval-dot]')).toBeNull();
  });

  it('jumps to the owning Bot from plain and delivery task titles', () => {
    render(<style>{modalStyles + inboxStyles}</style>);
    const onJumpToTask = vi.fn();
    const plain = task();
    const delivered = task({
      id: 'd1',
      status: 'completed',
      title: 'Delivered result',
      delivery: {
        summary: 'Done',
        artifacts: [],
        pendingApprovals: [],
        durationMs: 1000,
        tokenUsage: { input: 0, output: 0, total: 0 },
        deliveredAt: 2,
        acknowledgedAt: null,
      },
    });
    render(
      <BotTaskInboxModal
        controller={controller([plain, delivered])}
        language="en"
        onClose={vi.fn()}
        onJumpToTask={onJumpToTask}
      />
    );
    const modal = screen.getByRole('dialog', { name: 'Task inbox' });
    fireEvent.click(within(modal).getByRole('button', { name: 'Alpha background task' }));
    expect(onJumpToTask).toHaveBeenCalledWith(plain);
    fireEvent.click(within(modal).getByRole('tab', { name: /Deliveries/ }));
    fireEvent.click(within(modal).getByRole('button', { name: 'Delivered result' }));
    expect(onJumpToTask).toHaveBeenCalledWith(delivered);
  });
});

describe('dynamic dual-width chat column', () => {
  it('aligns the composer with the thread and reserves the docked drawer width', () => {
    const { styles } = stylesheet(botShellStyles);
    expect(styles('.bot-messages').getPropertyValue('max-width')).toBe(
      'var(--thread-content-max-width, 920px)'
    );
    expect(styles('.bot-composer-area').getPropertyValue('max-width')).toBe(
      'calc(var(--thread-content-max-width, 920px) + 56px)'
    );
    expect(styles('.bot-composer-area').getPropertyValue('padding')).toBe('16px 28px');
    expect(styles('.bot-composer').getPropertyValue('max-width')).toBe('100%');
    const openDrawer = '.bot-conversation[data-drawer-open="true"]';
    expect(styles(openDrawer).getPropertyValue('--bot-drawer-space')).toBe(
      'calc(var(--bot-drawer-width) + 12px)'
    );
    expect(styles('.bot-messages').getPropertyValue('width')).toBe('100%');
    expect(styles('.bot-composer-area').getPropertyValue('width')).toBe('100%');
    expect(styles('.bot-header-center').getPropertyValue('transition')).toContain(
      'margin-right 220ms'
    );
  });
});

describe('sidebar section action plates and tooltip hygiene', () => {
  const card: BotCardView = {
    id: 'alpha',
    profile: 'alpha',
    displayName: 'Alpha',
    subtitle: '',
    updatedAt: null,
    running: false,
    linkedSessionCount: 0,
    linkedRoutineCount: 0,
    kind: 'direct',
  };
  function sidebar(extra: Record<string, unknown> = {}) {
    return render(
      <>
        <style>{botShellStyles}</style>
        <BotListSidebar
          language="en"
          cards={[card]}
          selectedProfile="alpha"
          search=""
          onSearch={vi.fn()}
          onSelect={vi.fn()}
          onCreate={vi.fn(async () => true)}
          canCreate
          creating={false}
          loading={false}
          onSwitchToWorkbench={vi.fn()}
          onOpenSettings={vi.fn()}
          userName="User"
          {...extra}
        />
      </>
    );
  }

  it('uses the shared 32px size for sidebar actions and collapse', () => {
    sidebar({ onOpenInbox: vi.fn(), inboxCount: 3, inboxOpen: true });
    const create = screen.getByRole('button', { name: 'New Bot / Group', exact: true });
    const heading = create.closest('.bot-sidebar-section-actions') as HTMLElement;
    expect(heading).toBeTruthy();
    const actions = within(heading).getAllByRole('button');
    expect(actions.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Search Bots & groups',
      'Inbox',
      'New Bot / Group',
      'Collapse sidebar',
    ]);
    for (const button of actions.slice(0, -1)) {
      expect(button.classList.contains('bot-section-action-btn')).toBe(true);
      const style = getComputedStyle(button);
      expect(style.width).toBe('32px');
      expect(style.height).toBe('32px');
      expect(style.borderRadius).toBe('10px');
      expect(button.querySelector('svg')?.getAttribute('width')).toBe('16');
    }
    const collapse = within(heading).getByRole('button', { name: 'Collapse sidebar' });
    expect(getComputedStyle(collapse).width).toBe('32px');
    expect(getComputedStyle(collapse).height).toBe('32px');
    expect(collapse.querySelector('svg')?.getAttribute('width')).toBe('16');
    const inbox = within(heading).getByRole('button', { name: 'Inbox' });
    expect(inbox.getAttribute('aria-expanded')).toBe('true');
    expect(inbox.textContent).toContain('3');
    const { rules, styles } = stylesheet(botShellStyles);
    const plate = styles('.bot-icon-button');
    expect(plate.width).toBe('var(--oria-icon-btn, 32px)');
    expect(plate.height).toBe('var(--oria-icon-btn, 32px)');
    expect(plate.borderRadius).toBe('var(--oria-radius-sm, 10px)');
    expect(plate.getPropertyValue('border')).toBe('0px');
    expect(plate.getPropertyValue('background-color')).toBe('transparent');
    const hover = rules.find(
      (rule) =>
        'selectorText' in rule &&
        String(rule.selectorText).includes('.bot-icon-button:hover:not(:disabled)')
    ) as CSSStyleRule;
    expect(hover.style.getPropertyValue('background')).toBe('hsl(var(--control-bg-hover))');
  });

  it('drops the redundant User tooltip but keeps it on the collapsed icon-only avatar', () => {
    const { unmount } = sidebar();
    const user = screen.getByRole('button', { name: 'User · Settings · ⌘,' });
    expect(user.getAttribute('title')).toBeNull();
    expect(within(user).getByText('User').getAttribute('title')).toBeNull();
    unmount();
    sidebar({ collapsed: true });
    const collapsed = screen.getByRole('button', { name: 'Settings · ⌘,' });
    expect(collapsed.getAttribute('title')).toBe('Settings · ⌘,');
  });
});

describe('live mascot status strip', () => {
  afterEach(() => vi.useRealTimers());

  it('renders nothing (zero residual height) when idle', () => {
    const { container } = render(<BotLiveStatusStrip motionState="idle" language="en" />);
    expect(container.querySelector('[data-bot-live-status]')).toBeNull();
  });

  it('shows the thinking mascot with calm shimmer text and ticking elapsed seconds', () => {
    vi.useFakeTimers();
    const { container } = render(<BotLiveStatusStrip motionState="thinking" language="zh" />);
    const strip = container.querySelector<HTMLElement>('[data-bot-live-status]')!;
    expect(strip.getAttribute('role')).toBe('status');
    expect(strip.querySelector('[data-oria-mascot]')?.getAttribute('data-oria-mascot-state')).toBe(
      'thinking'
    );
    expect(strip.querySelector('.bot-live-strip-text')).toBeTruthy();
    expect(strip.textContent).toBe('理一下思路… · 0s');
    act(() => vi.advanceTimersByTime(3000));
    expect(strip.textContent).toBe('理一下思路… · 3s');
  });

  it('shows the approval cue without a seconds counter', () => {
    const { container } = render(
      <BotLiveStatusStrip motionState="awaiting-approval" language="en" />
    );
    const strip = container.querySelector<HTMLElement>('[data-bot-live-status]')!;
    expect(strip.textContent).toBe('Awaiting approval…');
    expect(strip.getAttribute('data-motion-state')).toBe('awaiting-approval');
    expect(strip.querySelector('[data-oria-mascot]')?.getAttribute('data-oria-mascot-state')).toBe(
      'thinking'
    );
  });

  it('unmounts cleanly when the turn ends', () => {
    const { rerender, container } = render(
      <BotLiveStatusStrip motionState="executing" language="en" />
    );
    expect(container.querySelector('[data-bot-live-status]')).toBeTruthy();
    rerender(<BotLiveStatusStrip motionState="idle" language="en" />);
    expect(container.querySelector('[data-bot-live-status]')).toBeNull();
  });
});
