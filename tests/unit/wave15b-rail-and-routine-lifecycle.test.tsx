import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { BotListSidebar } from '../../src/modules/bot-shell/components/BotListSidebar';
import { BotInfoDrawer } from '../../src/modules/bot-shell/components/BotInfoDrawer';
import type {
  BotCardView,
  BotLanguage,
  BotRoutineSummary,
} from '../../src/modules/bot-shell/model/types';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';

afterEach(cleanup);

function card(overrides: Partial<BotCardView> = {}): BotCardView {
  return {
    id: 'alpha',
    profile: 'alpha',
    displayName: 'Alpha',
    subtitle: '',
    updatedAt: null,
    running: false,
    linkedSessionCount: 0,
    linkedRoutineCount: 0,
    kind: 'direct',
    ...overrides,
  };
}

function minimalSidebarProps(collapsed: boolean, cards: BotCardView[]) {
  return {
    language: 'en' as BotLanguage,
    cards,
    selectedProfile: null,
    search: '',
    onSearch: vi.fn(),
    onSelect: vi.fn(),
    onCreate: vi.fn(async () => false),
    canCreate: false,
    creating: false,
    loading: false,
    collapsed,
    onSwitchToWorkbench: vi.fn(),
  };
}

function makeController(
  routines: BotRoutineSummary[],
  _language: BotLanguage = 'en'
): BotShellController {
  return {
    cards: [],
    allCards: [],
    totalBots: 0,
    selectedBot: card({ profile: null }),
    selectedProfile: null,
    selectProfile: vi.fn(),
    selectBot: vi.fn(),
    scope: 'global' as const,
    setScope: vi.fn(),
    activeSessionId: null,
    thread: { messages: [], loading: false, error: null },
    search: '',
    setSearch: vi.fn(),
    loading: false,
    error: null,
    refresh: vi.fn(async () => {}),
    retryConversation: vi.fn(),
    sendPrompt: vi.fn(async () => false),
    stopTurn: vi.fn(async () => {}),
    createBot: vi.fn(async () => false),
    creating: false,
    canCreateBot: false,
    running: false,
    drawerTab: 'tasks',
    setDrawerTab: vi.fn(),
    info: {
      loading: false,
      memory: null,
      memories: null,
      routines,
      errors: {},
    },
    archives: [],
    updateBotAppearance: vi.fn(),
    randomizeBotAppearance: vi.fn(),
    modelState: { catalog: null, selection: null },
    setBotModel: vi.fn(async () => false),
  } as unknown as BotShellController;
}

describe('collapsed BotListSidebar orb rail', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: undefined,
    });
  });

  it('renders bot orb tiles in collapsed mode', () => {
    const cards = [card({ id: 'a', displayName: 'Alpha' })];
    render(<BotListSidebar {...minimalSidebarProps(true, cards)} />);
    expect(screen.getByRole('button', { name: /Select Bot Alpha/ })).toBeTruthy();
    const rail = document.querySelector('[data-collapsed]');
    expect(rail?.getAttribute('data-collapsed')).toBe('true');
  });

  it('marks the selected bot as aria-current', () => {
    const cards = [card({ id: 'a', profile: 'alpha', displayName: 'Alpha' })];
    render(<BotListSidebar {...minimalSidebarProps(true, cards)} selectedProfile="alpha" />);
    const btn = screen.getByRole('button', { name: /Select Bot Alpha/ });
    expect(btn.getAttribute('aria-current')).toBe('true');
  });

  it.each([true, false])(
    'keeps routine counts off Chief and Bot rows (collapsed=%s)',
    (collapsed) => {
      const cards = [
        card({ id: 'chief', profile: null, displayName: 'Chief', linkedRoutineCount: 9 }),
        card({ id: 'a', profile: 'alpha', displayName: 'Alpha', linkedRoutineCount: 3 }),
      ];
      render(<BotListSidebar {...minimalSidebarProps(collapsed, cards)} />);
      for (const name of ['Chief', 'Alpha']) {
        const row = screen.getByRole('button', { name: 'Select Bot ' + name });
        expect(
          row.querySelector('.bot-routine-count, [data-rail-routine-badge], .bot-card-online')
        ).toBeNull();
        expect(row.textContent).not.toMatch(/\d/);
      }
    }
  );

  it('uses a single dot for attention and unread rows, and the orb for running', () => {
    const cards = [
      card({ id: 'chief', profile: null, displayName: 'Chief', motionState: 'awaiting-approval' }),
      card({ id: 'a', profile: 'a', displayName: 'Alpha', running: true }),
      card({ id: 'b', profile: 'b', displayName: 'Beta', unread: true }),
      card({ id: 'c', profile: 'c', displayName: 'Gamma', motionState: 'error' }),
    ];
    render(<BotListSidebar {...minimalSidebarProps(false, cards)} />);
    const running = screen.getByRole('button', { name: 'Select Bot Alpha' });
    expect(running.querySelector('.bot-card-online')).toBeNull();
    expect(running.querySelector('[data-bot-orb][data-running="true"]')).toBeTruthy();
    for (const [name, status] of [
      ['Chief', 'awaiting-approval'],

      ['Beta', 'unread'],
      ['Gamma', 'error'],
    ]) {
      const row = screen.getByRole('button', { name: 'Select Bot ' + name });
      const dots = row.querySelectorAll('.bot-card-online');
      expect(dots).toHaveLength(1);
      expect(dots[0].getAttribute('data-status')).toBe(status);
    }
  });
});

describe('BotInfoDrawer routine lifecycle rows', () => {
  it.each(['en', 'zh'] as const)(
    'renders lifecycle rows with data-routine-lifecycle-row in %s',
    (language) => {
      const routines: BotRoutineSummary[] = [
        { id: 'r1', profile: null, name: 'Daily Digest', enabled: true },
      ];
      render(
        <BotInfoDrawer
          language={language}
          controller={makeController(routines, language)}
          onClose={vi.fn()}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Daily Digest' }));
      expect(document.querySelector('[data-routine-lifecycle-row]')).toBeTruthy();
    }
  );

  it.each([
    ['active', { enabled: true }, 'active'],
    ['paused', { enabled: false }, 'paused'],
    ['running', { state: 'running', enabled: true }, 'running'],
    ['error', { lastError: 'timeout' }, 'error'],
  ] as const)(
    'shows data-routine-state="%s" for %s routine',
    (_label, overrides, expectedState) => {
      const routines: BotRoutineSummary[] = [
        { id: 'r1', profile: null, name: 'Test Routine', ...overrides },
      ];
      render(
        <BotInfoDrawer language="en" controller={makeController(routines)} onClose={vi.fn()} />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Test Routine' }));
      const pill = document.querySelector('[data-routine-state]');
      expect(pill?.getAttribute('data-routine-state')).toBe(expectedState);
    }
  );

  it('shows Next: metadata when nextRunAt is set (en)', () => {
    const routines: BotRoutineSummary[] = [
      { id: 'r1', profile: null, name: 'Test', enabled: true, nextRunAt: '2026-12-01T10:00:00Z' },
    ];
    render(<BotInfoDrawer language="en" controller={makeController(routines)} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(screen.getByText(/^Next:/)).toBeTruthy();
  });

  it('shows 下次：metadata when nextRunAt is set (zh)', () => {
    const routines: BotRoutineSummary[] = [
      {
        id: 'r1',
        profile: null,
        name: '每日摘要',
        enabled: true,
        nextRunAt: '2026-12-01T10:00:00Z',
      },
    ];
    render(
      <BotInfoDrawer language="zh" controller={makeController(routines, 'zh')} onClose={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: '每日摘要' }));
    expect(screen.getByText(/^下次：/)).toBeTruthy();
  });

  it('shows Last: metadata when updatedAt is set (en)', () => {
    const routines: BotRoutineSummary[] = [
      { id: 'r1', profile: null, name: 'Test', enabled: true, updatedAt: '2026-11-30T08:00:00Z' },
    ];
    render(<BotInfoDrawer language="en" controller={makeController(routines)} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(screen.getByText(/Last:/)).toBeTruthy();
  });

  it('shows 上次：metadata when updatedAt is set (zh)', () => {
    const routines: BotRoutineSummary[] = [
      { id: 'r1', profile: null, name: '测试', enabled: true, updatedAt: '2026-11-30T08:00:00Z' },
    ];
    render(
      <BotInfoDrawer language="zh" controller={makeController(routines, 'zh')} onClose={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: '测试' }));
    expect(screen.getByText(/上次：/)).toBeTruthy();
  });

  it('shows inline error text for lastError', () => {
    const routines: BotRoutineSummary[] = [
      { id: 'r1', profile: null, name: 'Broken', lastError: 'connection timeout' },
    ];
    render(<BotInfoDrawer language="en" controller={makeController(routines)} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Broken' }));
    expect(screen.getByText(/request timed out.*try again/i)).toBeTruthy();
    expect(screen.queryByText('connection timeout')).toBeNull();
  });

  it('shows Error pill label (en) for lastError', () => {
    const routines: BotRoutineSummary[] = [
      { id: 'r1', profile: null, name: 'Broken', lastError: 'oops' },
    ];
    render(<BotInfoDrawer language="en" controller={makeController(routines)} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Broken' }));
    const pill = document.querySelector('[data-routine-state="error"]');
    expect(pill?.textContent).toBe('Error');
  });

  it('shows 异常 pill label (zh) for lastError', () => {
    const routines: BotRoutineSummary[] = [
      { id: 'r1', profile: null, name: '损坏', lastError: 'oops' },
    ];
    render(
      <BotInfoDrawer language="zh" controller={makeController(routines, 'zh')} onClose={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: '损坏' }));
    const pill = document.querySelector('[data-routine-state="error"]');
    expect(pill?.textContent).toBe('异常');
  });
});
