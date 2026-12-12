import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotShell } from '../../src/modules/bot-shell/components/BotShell';
import type { BotSession } from '../../src/modules/bot-shell/model/types';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';

const styles = readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8');

const profile = (name: string, id: string) => ({
  name,
  profile: id,
  isDefault: false,
  path: '',
  gatewayRunning: false,
  model: null,
  provider: null,
  skillCount: 0,
  description: '',
  descriptionAuto: false,
});
const session = (id: string, p: string): BotSession => ({
  sessionId: id,
  storedSessionId: id,
  profile: p,
  title: id,
  updatedAt: '2026-02-01',
  parentSessionId: null,
  pinned: false,
  source: 'desktop',
  archived: false,
  semanticArchive: null,
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
});
const task = (overrides: Partial<BotTaskRecord>): BotTaskRecord => ({
  id: 't-alpha',
  botId: 'alpha',
  title: 'Alpha overnight run',
  prompt: 'Keep working',
  tier: 'overnight',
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
});
const alphaTask = task({});
const betaTask = task({
  id: 't-beta',
  botId: 'beta',
  title: 'Beta delivery',
  status: 'completed',
  delivery: {
    summary: 'Beta result',
    artifacts: [],
    pendingApprovals: [],
    durationMs: 1,
    tokenUsage: { input: 0, output: 0, total: 0 },
    deliveredAt: 2,
    acknowledgedAt: null,
  },
});

let gatewayState = 'ready';
const statusListeners = new Set<(status: { state: string; version: string }) => void>();
function emitGateway(state: string) {
  gatewayState = state;
  act(() => statusListeners.forEach((receive) => receive({ state, version: '' })));
}

beforeEach(() => {
  localStorage.removeItem('new-cc-bot-panels:v1');
  sessionStorage.removeItem('oria-bot-entity-drawer-tabs:v1');
  localStorage.removeItem('oria:bot-sidebar-order:v1');
  gatewayState = 'ready';
  statusListeners.clear();
  const oriaCore = {
    listProfiles: vi.fn(async () => ['alpha', 'beta']),
    getProfileCatalog: vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Alpha', 'alpha'), profile('Beta', 'beta')],
    })),
    listSessions: vi.fn(async () => [session('a', 'alpha'), session('b', 'beta')]),
    activateSession: vi.fn(async () => {}),
    getHistory: vi.fn(async () => []),
    createSession: vi.fn(async () => session('created', 'alpha')),
    submitPrompt: vi.fn(async () => ({ accepted: true as const })),
    interrupt: vi.fn(async () => ({ accepted: true as const, status: 'interrupted' as const })),
    createProfile: vi.fn(async () => profile('Gamma', 'gamma')),
    onEvent: vi.fn(() => () => {}),
    getStatus: vi.fn(async () => ({ state: gatewayState, version: '' })),
    onStatus: vi.fn((receive: (status: { state: string; version: string }) => void) => {
      statusListeners.add(receive);
      return () => {
        statusListeners.delete(receive);
      };
    }),
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCore,
      botTaskLedger: {
        list: vi.fn(async () => [alphaTask, betaTask]),
        onChanged: vi.fn(() => vi.fn()),
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function mount(language: 'en' | 'zh' = 'en', inspect = vi.fn()) {
  render(
    <BotShell language={language} onSwitchToWorkbench={vi.fn()} onInspectInWorkbench={inspect} />
  );
  await screen.findByRole('button', { name: /Select Bot Alpha|选择 Bot Alpha/ });
  return inspect;
}
const header = () => document.querySelector<HTMLElement>('.bot-header')!;
const topbar = () => document.querySelector<HTMLElement>('[data-shell-sidebar-topbar]')!;

describe('Bot Mode left-global / center-chat / right-single-bot architecture', () => {
  it('puts the global inbox in the sidebar topbar with an attention badge', async () => {
    await mount();
    const head = topbar();
    const inbox = within(head).getByRole('button', { name: 'Inbox' });
    expect(inbox.hasAttribute('data-bot-global-inbox')).toBe(true);
    expect(inbox.querySelector('[data-bot-task-badge]')?.textContent).toBe('2');
    expect(within(topbar()).getByRole('button', { name: 'Inbox' })).toBe(inbox);
    expect(within(topbar()).getByRole('button', { name: 'New Bot / Group' })).toBeTruthy();
    fireEvent.click(inbox);
    const surface = screen.getByRole('dialog', { name: 'Task inbox' });
    // Global scope: both Bots' work is visible, not just the selected Bot's.
    expect(within(surface).getByText('Alpha overnight run')).toBeTruthy();
    expect(within(surface).getByText('Beta result')).toBeTruthy();
    expect(inbox.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(inbox);
    expect(screen.queryByRole('dialog', { name: 'Task inbox' })).toBeNull();
  });

  it('groups create, search, inbox and collapse actions in the sidebar topbar', async () => {
    await mount();
    const head = topbar();
    expect(within(head).getByRole('button', { name: 'Search Bots & groups' })).toBeTruthy();
    const create = within(head).getByRole('button', { name: 'New Bot / Group' });
    expect(create.getAttribute('title')).toBe('New Bot / Group');
    expect(create.closest('.bot-sidebar-section-actions')).toBe(head.firstElementChild);
    fireEvent.click(create);
    expect(
      within(screen.getByRole('menu'))
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual(['New Bot', 'New Group']);
  });

  it('keeps inbox and create accessible on the collapsed rail', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(within(topbar()).queryAllByRole('button')).toHaveLength(0);
    const inbox = screen.getByRole('button', { name: 'Inbox' });
    const create = screen.getByRole('button', { name: 'New Bot / Group' });
    expect(inbox.closest('[data-shell-sidebar-topbar]')).toBeNull();
    expect(create.closest('[data-shell-sidebar-topbar]')).toBeNull();
    fireEvent.click(inbox);
    expect(screen.getByRole('dialog', { name: 'Task inbox' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Task inbox' })).toBeNull();
    fireEvent.click(create);
    expect(screen.getByRole('menuitem', { name: 'New Bot' })).toBeTruthy();
  });

  it('declutters the far right and keeps the gateway dot quiet while ready', async () => {
    await mount();
    await waitFor(() => expect(header().querySelector('[data-gateway-status-trigger]')).toBeNull());
    const actions = header().querySelector<HTMLElement>('.bot-header-actions')!;
    const buttons = within(actions).getAllByRole('button');
    expect(buttons).toEqual([
      within(actions).getByRole('button', { name: 'Activity · 1' }),
      within(actions).getByRole('button', { name: 'Inspect in Workbench' }),
      within(actions).getByRole('button', { name: 'Bot panel' }),
    ]);
    expect(buttons.at(-1)?.hasAttribute('data-bot-drawer-toggle')).toBe(true);
    expect(buttons[1].getAttribute('data-bot-topbar-inspect')).toBe('true');
    expect(actions.querySelector('.lucide-square-terminal')).toBeNull();
    expect(actions.querySelector('.lucide-inbox')).toBeNull();
    expect(within(actions).queryByRole('button', { name: 'Task inbox' })).toBeNull();
    // An abnormal gateway surfaces the dot again, then goes quiet on recovery.
    emitGateway('stopped');
    await waitFor(() =>
      expect(header().querySelector('[data-gateway-status-trigger]')).toBeTruthy()
    );
    emitGateway('ready');
    await waitFor(() => expect(header().querySelector('[data-gateway-status-trigger]')).toBeNull());
  });

  it('toggles the unified drawer from one far-right button and plates the identity on hover', async () => {
    await mount();
    const toggle = within(header()).getByRole('button', { name: 'Bot panel' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByRole('complementary', { name: 'Activity' })).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    fireEvent.click(toggle);
    expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('tab', { name: 'Activity' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    // The centered identity reads as clickable through a calm hover plate.
    expect(styles).toMatch(
      /\.bot-header-identity:hover\s*{[^}]*background:\s*var\(--oria-surface-card-hover\)/
    );
  });

  it('unifies 设置 and 任务 segments with topbar workbench inspection and per-Bot tasks', async () => {
    const inspect = await mount('zh');
    fireEvent.click(screen.getByRole('button', { name: 'Bot 面板' }));
    expect(screen.getByRole('tab', { name: '动态' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: '设置' }));
    const drawer = screen.getByRole('complementary', { name: '智能体设置' });
    expect(within(drawer).getByRole('tab', { name: '设置' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    expect(within(drawer).queryByRole('button', { name: '在工作台检视' })).toBeNull();
    const inspectButton = within(header()).getByRole('button', { name: '在工作台检视' });
    fireEvent.click(inspectButton);
    expect(inspect).toHaveBeenCalledWith('a');
    fireEvent.click(within(drawer).getByRole('tab', { name: '动态' }));
    const tasks = screen.getByRole('complementary', { name: '动态' });
    // Only the active Bot's ledger entries appear in its drawer.
    expect(within(tasks).getByRole('heading', { name: 'Alpha overnight run' })).toBeTruthy();
    expect(within(tasks).queryByText('Beta result')).toBeNull();
    fireEvent.click(within(tasks).getByRole('tab', { name: '设置' }));
    expect(screen.getByRole('complementary', { name: '智能体设置' })).toBeTruthy();
  });

  it('keeps the 316px drawer, 220ms transition and hidden scrollbar styling', () => {
    expect(styles).toContain('--bot-drawer-width: 316px');
    expect(styles).toContain('width: var(--bot-drawer-width)');
    expect(styles).toContain('margin-right 220ms');
    expect(styles).toMatch(/\.bot-drawer-scroll\s*{[^}]*scrollbar-width:\s*none/);
    expect(styles).toMatch(/\.bot-drawer-scroll::-webkit-scrollbar\s*{\s*display:\s*none/);
  });
});
