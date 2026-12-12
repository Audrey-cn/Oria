import { useState } from 'react';
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BotListSidebar,
  type BotListSidebarProps,
} from '../../src/modules/bot-shell/components/BotListSidebar';
import type { BotGroupsController } from '../../src/modules/bot-shell/hooks/useBotGroups';
import type { BotGroupRoom } from '../../src/modules/bot-shell/model/groupTypes';
import type { BotCardView } from '../../src/modules/bot-shell/model/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const bot = (id: string, displayName: string, subtitle = ''): BotCardView => ({
  id,
  profile: id === 'default' ? null : id,
  displayName,
  subtitle,
  kind: 'direct',
  updatedAt: null,
  running: false,
  linkedRoutineCount: 0,
  linkedSessionCount: 0,
});
const cards = [
  bot('default', 'Chief'),
  bot('alpha', 'Alpha', 'Writes careful reports'),
  bot('bot-42', 'Beta'),
  { ...bot('legacy-group', 'Reading circle'), kind: 'group' as const, sessionId: 'session-g' },
];
const studio: BotGroupRoom = {
  room_id: 'studio',
  name: 'Design studio',
  authority_gateway_id: 'gateway',
  authority_epoch: 1,
  revision: 1,
  created_at: 1,
  updated_at: 1,
  members: [{ member_id: 'm1', profile: 'artist', display_name: 'Ada Artist', handle: 'ada' }],
};

function mount(patch: Partial<BotListSidebarProps> = {}) {
  const onSelectBot = vi.fn();
  const onSelectGroup = vi.fn();
  const onOpenInbox = vi.fn();
  const selectGroup = vi.fn();
  function Harness() {
    const [search, onSearch] = useState('');
    const [collapsed, onCollapsedChange] = useState(false);
    return (
      <BotListSidebar
        language="en"
        cards={cards}
        selectedProfile={null}
        search={search}
        onSearch={onSearch}
        onSelect={vi.fn()}
        onSelectBot={onSelectBot}
        onSelectGroup={onSelectGroup}
        onCreate={vi.fn(async () => true)}
        canCreate
        creating={false}
        loading={false}
        collapsed={collapsed}
        onCollapsedChange={onCollapsedChange}
        onSwitchToWorkbench={vi.fn()}
        onOpenInbox={onOpenInbox}
        inboxCount={7}
        groupsController={{ available: true, groups: [studio], selectGroup } as BotGroupsController}
        {...patch}
      />
    );
  }
  const view = render(<Harness />);
  return { ...view, onSelectBot, onSelectGroup, onOpenInbox, selectGroup };
}

function open() {
  fireEvent.click(screen.getByRole('button', { name: 'Search Bots & groups', exact: true }));
  return screen.getByRole('dialog', { name: 'Search Bots & groups' });
}

describe('Bot heading actions and floating search', () => {
  it('places matching action plates in the topbar and preserves collapsed Inbox access', () => {
    const { onOpenInbox } = mount({ inboxOpen: true });
    render(<style>{readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8')}</style>);
    const heading = screen
      .getByRole('button', { name: 'New Bot / Group', exact: true })
      .closest('.bot-sidebar-section-actions')!;
    const actions = within(heading).getAllByRole('button');
    expect(actions.map((action) => action.getAttribute('aria-label'))).toEqual([
      'Search Bots & groups',
      'Inbox',
      'New Bot / Group',
      'Collapse sidebar',
    ]);
    for (const action of actions) {
      expect(
        action.classList.contains(
          action === actions.at(-1) ? 'bot-icon-button' : 'bot-section-action-btn'
        )
      ).toBe(true);
      expect(getComputedStyle(action).width).toBe('32px');
      expect(getComputedStyle(action).height).toBe('32px');
      expect(action.querySelector('svg')?.getAttribute('width')).toBe('16');
    }
    expect(getComputedStyle(actions[0].parentElement!).gap).toBe('4px');
    const inbox = actions[1];
    expect(inbox.hasAttribute('data-bot-global-inbox')).toBe(true);
    expect(inbox.getAttribute('aria-expanded')).toBe('true');
    expect(inbox.querySelector('[data-bot-task-badge]')?.textContent).toBe('7');
    expect(document.querySelector('.bot-traffic-safe [data-bot-global-inbox]')).toBe(inbox);
    fireEvent.click(inbox);
    expect(onOpenInbox).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(screen.getAllByRole('button', { name: 'Inbox', exact: true })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Inbox', exact: true }));
    expect(onOpenInbox).toHaveBeenCalledTimes(2);
  });

  it('opens a portal glass dialog with focused input and all Bot and Group results', () => {
    mount();
    const dialog = open();
    expect(dialog.classList.contains('bot-glass-modal')).toBe(true);
    expect(dialog.closest('.bot-rail')).toBeNull();
    expect(document.querySelector('.bot-search-slot')).toBeNull();
    const input = within(dialog).getByRole('searchbox');
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('placeholder')).toBe('Search Bots & groups…');
    expect(
      within(dialog)
        .getAllByRole('option')
        .map((item) => item.textContent)
    ).toEqual([
      expect.stringContaining('Chief'),
      expect.stringContaining('Alpha'),
      expect.stringContaining('Beta'),
      expect.stringContaining('Reading circle'),
      expect.stringContaining('Design studio'),
    ]);
    expect(within(dialog).queryByRole('button', { name: 'Clear search' })).toBeNull();
  });

  it.each([
    ['chief', 'Chief'],
    ['REPORTS', 'Alpha'],
    ['bot-42', 'Beta'],
    ['Reading', 'Reading circle'],
    ['Design', 'Design studio'],
    ['Ada Artist', 'Design studio'],
    ['@ada', 'Design studio'],
  ])('filters %s without removing sidebar conversations', (query, name) => {
    mount();
    const dialog = open();
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: query } });
    expect(within(dialog).getAllByRole('option')).toHaveLength(1);
    expect(within(dialog).getByRole('option').textContent).toContain(name);
    expect(
      within(screen.getByRole('navigation')).getByRole('button', { name: 'Select Bot Alpha' })
    ).toBeTruthy();
  });

  it('moves the active option with arrows and selects a Bot with Enter', () => {
    const { onSelectBot } = mount();
    const dialog = open();
    const input = within(dialog).getByRole('searchbox');
    const options = within(dialog).getAllByRole('option');
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelectBot).toHaveBeenCalledWith(cards[1]);
    expect(screen.queryByRole('dialog')).toBeNull();
    open();
    expect(screen.getByRole('searchbox')).toHaveProperty('value', '');
  });

  it('wraps ArrowUp to a hosted Group and selects it with Enter', () => {
    const { onSelectGroup } = mount();
    const dialog = open();
    const input = within(dialog).getByRole('searchbox');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(within(dialog).getByRole('option', { selected: true }).textContent).toContain(
      'Design studio'
    );
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelectGroup).toHaveBeenCalledWith('studio');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('selects a clicked session Group through its Bot card callback', () => {
    const { onSelectBot } = mount();
    const dialog = open();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Reading' } });
    fireEvent.click(within(dialog).getByRole('option'));
    expect(onSelectBot).toHaveBeenCalledWith(cards[3]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Search Bots & groups', exact: true })
    );
  });

  it('falls back to profile and controller selection when optional callbacks are absent', () => {
    const onSelect = vi.fn();
    const { selectGroup } = mount({ onSelectBot: undefined, onSelectGroup: undefined, onSelect });
    let dialog = open();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Chief' } });
    fireEvent.click(within(dialog).getByRole('option'));
    expect(onSelect).toHaveBeenCalledWith(null);
    dialog = open();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Design' } });
    fireEvent.click(within(dialog).getByRole('option'));
    expect(selectGroup).toHaveBeenCalledWith('studio');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps no-match navigation harmless and clear search open with input focus', () => {
    const { onSelectBot, onSelectGroup } = mount();
    const dialog = open();
    const input = within(dialog).getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'absent' } });
    expect(within(dialog).getByText('No matching Bots or groups')).toBeTruthy();
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelectBot).not.toHaveBeenCalled();
    expect(onSelectGroup).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(input).toHaveProperty('value', '');
    expect(document.activeElement).toBe(input);
    expect(within(dialog).getAllByRole('option')).toHaveLength(5);
  });

  it.each(['Escape', 'backdrop', 'shortcut'])(
    'clears query and restores opener focus after %s dismissal',
    (method) => {
      mount();
      const trigger = screen.getByRole('button', { name: 'Search Bots & groups', exact: true });
      const dialog = open();
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Alpha' } });
      if (method === 'Escape') fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
      else if (method === 'backdrop') fireEvent.click(dialog.parentElement!);
      else fireEvent.keyDown(window, { key: 'k', metaKey: true });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(trigger);
      open();
      expect(screen.getByRole('searchbox')).toHaveProperty('value', '');
    }
  );

  it('opens and toggles from a collapsed rail with Cmd/Ctrl+K without expanding it', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    const trigger = screen.getByRole('button', { name: 'Inbox', exact: true });
    trigger.focus();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.querySelector('.bot-rail')?.getAttribute('data-collapsed')).toBe('true');
    fireEvent.keyDown(window, { key: 'K', metaKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('localizes modal copy and ignores composition Enter', () => {
    const { onSelectBot } = mount({ language: 'zh' });
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const dialog = screen.getByRole('dialog', { name: '搜索 Bot 与群组' });
    const input = within(dialog).getByRole('searchbox');
    expect(input.getAttribute('placeholder')).toBe('搜索 Bot 与群组…');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onSelectBot).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'absent' } });
    expect(within(dialog).getByText('没有匹配的 Bot 或群组')).toBeTruthy();
  });

  it('keeps an existing modal in control of focus and opens search after it closes', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'New Bot / Group' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Bot' }));
    const creation = screen.getByRole('dialog', { name: 'Create Bot' });
    const focused = document.activeElement;
    fireEvent.keyDown(focused!, { key: 'k', metaKey: true });
    expect(screen.queryByRole('dialog', { name: 'Search Bots & groups' })).toBeNull();
    expect(screen.getByRole('dialog')).toBe(creation);
    expect(document.activeElement).toBe(focused);
    fireEvent.keyDown(focused!, { key: 'Escape' });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: 'Search Bots & groups' })).toBeTruthy();
  });
});
