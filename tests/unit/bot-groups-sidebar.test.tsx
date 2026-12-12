import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotListSidebar } from '../../src/modules/bot-shell/components/BotListSidebar';
import { BotGroupCard } from '../../src/modules/bot-shell/components/BotGroupSection';
import type { BotListSidebarProps } from '../../src/modules/bot-shell/components/BotListSidebar';
import type { BotGroupsController } from '../../src/modules/bot-shell/hooks/useBotGroups';
import type { BotGroupRoom } from '../../src/modules/bot-shell/model/groupTypes';
import type { BotCardView } from '../../src/modules/bot-shell/model/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const card = (profile: string | null, displayName: string): BotCardView => ({
  id: profile ?? 'default',
  profile,
  displayName,
  subtitle: '',
  kind: 'direct',
  updatedAt: null,
  running: false,
  linkedRoutineCount: 0,
  linkedSessionCount: 0,
});
const cards = [card('alpha', 'Alpha'), card(null, 'Chief'), card('beta', 'Beta')];
const groups = () => ({
  available: true,
  groups: [],
  activeGroupId: null,
  activeGroup: null,
  state: null,
  events: [],
  loading: false,
  creating: false,
  sending: false,
  busy: false,
  error: null,
  selectGroup: vi.fn(),
  refresh: vi.fn(async () => {}),
  createGroupRoom: vi.fn<BotGroupsController['createGroupRoom']>(async () => true),
  sendMessage: vi.fn(async () => true),
  stopRoom: vi.fn(async () => true),
  retryTask: vi.fn(async () => true),
  discardTask: vi.fn(async () => true),
  approveTask: vi.fn(async () => true),
  renameRoom: vi.fn(async () => true),
  updateContext: vi.fn(async () => true),
  disbandRoom: vi.fn(async () => true),
});
const room = (id: string, name: string): BotGroupRoom => ({
  room_id: id,
  name,
  authority_gateway_id: 'gateway',
  authority_epoch: 1,
  revision: 1,
  created_at: 1,
  updated_at: 1,
  members: [],
});
function mount(patch: Partial<BotListSidebarProps> = {}) {
  const controller = groups();
  render(
    <BotListSidebar
      language="en"
      cards={cards}
      memberCards={cards}
      selectedProfile="alpha"
      search=""
      onSearch={vi.fn()}
      onSelect={vi.fn()}
      onCreate={vi.fn(async () => true)}
      canCreate
      creating={false}
      loading={false}
      onSwitchToWorkbench={vi.fn()}
      groupsController={controller}
      {...patch}
    />
  );
  return controller;
}

describe('hosted group sidebar', () => {
  it('keeps hosted room labels mounted for the collapsed rail fade', () => {
    const group = room('studio', 'Studio');
    const onSelect = vi.fn();
    const { rerender } = render(
      <>
        <style>{readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8')}</style>
        <BotGroupCard
          language="en"
          room={group}
          active={false}
          collapsed={false}
          onSelect={onSelect}
        />
      </>
    );
    const button = screen.getByRole('button', { name: 'Select Group Studio' });
    const copy = button.querySelector('.bot-card-copy')!;
    rerender(
      <>
        <style>{readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8')}</style>
        <BotGroupCard language="en" room={group} active={false} collapsed onSelect={onSelect} />
      </>
    );
    expect(screen.getByRole('button', { name: 'Select Group Studio' })).toBe(button);
    expect(button.querySelector('.bot-card-copy')).toBe(copy);
    expect(copy.getAttribute('aria-hidden')).toBe('true');
    expect(getComputedStyle(copy).opacity).toBe('0');
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it('offers only New Bot and New Group in the creation menu', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'New Bot / Group', exact: true }));
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['New Bot', 'New Group']);
    expect(screen.queryByRole('menuitem', { name: 'Guided by Chief' })).toBeNull();
  });

  it('restores focus to the persistent New trigger after closing a creation modal', () => {
    mount();
    const trigger = screen.getByRole('button', { name: 'New Bot / Group', exact: true });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Bot' }));
    expect(screen.getByRole('textbox', { name: 'Display name (optional)' })).toBe(
      document.activeElement
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it('pins and accents the default Chief while keeping its accessible name', () => {
    mount({ selectedProfile: null });
    const chief = screen.getByRole('button', { name: 'Select Bot Chief' });
    expect(within(chief).getAllByText('Chief')).toHaveLength(2);
    const nav = screen.getByRole('navigation', { name: 'Bots' });
    expect(within(nav).getAllByRole('button')[0]).toBe(chief);
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.getByRole('searchbox')).toBeTruthy();
  });

  it('renders the primary Bot once as a centered hero and keeps other Bots in compact rows', () => {
    render(<style>{readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8')}</style>);
    mount({
      selectedProfile: null,
      cards: cards.map((entry) => ({ ...entry, subtitle: `${entry.displayName} preview` })),
    });
    const nav = screen.getByRole('navigation', { name: 'Bots' });
    const chief = within(nav).getByRole('button', { name: 'Select Bot Chief' });
    expect(chief.classList.contains('bot-card--hero')).toBe(true);
    expect(getComputedStyle(chief).flexDirection).toBe('column');
    expect(getComputedStyle(chief).alignItems).toBe('center');
    expect(getComputedStyle(chief).textAlign).toBe('center');
    const heroOrb = chief.querySelector('.bot-orb--hero')!;
    expect(getComputedStyle(heroOrb).width).toBe('128px');
    expect(getComputedStyle(heroOrb).height).toBe('128px');
    expect(heroOrb.querySelector('[data-object-companion="paper-boat"] svg')).not.toBeNull();
    expect(within(nav).getAllByRole('button')[0]).toBe(chief);
    expect(within(nav).getAllByRole('button', { name: 'Select Bot Chief' })).toHaveLength(1);
    const rows = nav.querySelectorAll('[data-bot-unified-list] .bot-card');
    expect(Array.from(rows, (row) => row.getAttribute('aria-label'))).toEqual([
      'Select Bot Alpha',
      'Select Bot Beta',
    ]);
    for (const row of rows) {
      expect(row.classList.contains('bot-card--compact')).toBe(true);
      expect(getComputedStyle(row).minHeight).toBe('60px');
      const orb = getComputedStyle(row.querySelector('.bot-orb--list')!);
      expect(orb.width).toBe('52px');
      expect(orb.height).toBe('52px');
      expect(row.querySelector('.bot-card-preview')).toBeNull();
    }
  });

  it('keeps hero selection, context actions and status tied to its Bot', () => {
    const onSelectBot = vi.fn();
    mount({
      onSelectBot,
      selectedCardId: 'default',
      cards: cards.map((entry) =>
        entry.profile === null ? { ...entry, running: true, motionState: 'thinking' } : entry
      ),
    });
    const chief = screen.getByRole('button', { name: 'Select Bot Chief' });
    expect(chief.getAttribute('aria-current')).toBe('true');
    expect(chief.querySelector('.bot-orb')?.getAttribute('data-motion-state')).toBe('thinking');
    fireEvent.click(chief);
    expect(onSelectBot).toHaveBeenCalledWith(expect.objectContaining({ id: 'default' }));
    fireEvent.keyDown(chief, { key: 'F10', shiftKey: true });
    expect(screen.queryByRole('menuitem', { name: 'Settings' })).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('falls back to the first direct Bot and leaves an empty list usable', () => {
    mount({ language: 'zh', cards: [card('alpha', 'Alpha'), card('beta', 'Beta')] });
    expect(screen.getByRole('button', { name: /Alpha/ }).classList.contains('bot-card--hero')).toBe(
      true
    );
    expect(screen.queryByText('首席助理')).toBeNull();
    cleanup();
    mount({ cards: [] });
    expect(document.querySelector('.bot-card--hero')).toBeNull();
    expect(screen.getByRole('navigation').textContent).toContain('Ready when you are');
  });

  it('preserves the collapsed rail without a hero or hidden search filtering', () => {
    mount({ collapsed: true, search: 'no match' });
    expect(document.querySelector('.bot-card--hero')).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Select Bot/ })).toHaveLength(3);
    expect(
      screen.getByRole('button', { name: 'Select Bot Chief' }).querySelector('.bot-chief-star')
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Search Bots & groups' })).toBeNull();
  });

  it('keeps global actions in the topbar and the active Bots pill beside the avatar', () => {
    const onCollapsedChange = vi.fn();
    const onSwitchToWorkbench = vi.fn();
    const onOpenSettings = vi.fn();
    mount({ onCollapsedChange, onSwitchToWorkbench, onOpenSettings });
    const topbar = document.querySelector<HTMLElement>('[data-shell-sidebar-topbar]')!;
    expect(topbar.classList.contains('shell-sidebar-topbar')).toBe(true);
    expect(
      within(topbar)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Search Bots & groups', 'New Bot / Group', 'Collapse sidebar']);
    const userRow = document.querySelector<HTMLElement>('.shell-dock-user-row')!;
    const modes = within(userRow).getByRole('group', { name: 'Shell mode' });
    expect(userRow.lastElementChild).toBe(modes);
    expect(
      within(modes).getByRole('button', { name: 'Switch to Bots' }).getAttribute('aria-pressed')
    ).toBe('true');
    fireEvent.click(within(modes).getByRole('button', { name: 'Switch to Bots' }));
    expect(onSwitchToWorkbench).not.toHaveBeenCalled();
    fireEvent.click(within(modes).getByRole('button', { name: 'Back to Workbench' }));
    expect(onSwitchToWorkbench).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(onCollapsedChange).toHaveBeenCalledWith(true);
    const dock = document.querySelector<HTMLElement>('.shell-bottom-dock')!;
    const identity = within(dock).getByRole('button', { name: 'User · Settings · ⌘,' });
    expect(identity.nextElementSibling).toBe(modes);
    expect(within(identity).getByText('User')).toBeTruthy();
    expect(identity.querySelector('svg')).toBeNull();
    fireEvent.click(identity);
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('opens keyboard search after rendering and restores the previous control on Escape', () => {
    const onSearch = vi.fn();
    mount({ onSearch });
    const create = screen.getByRole('button', { name: 'New Bot / Group', exact: true });
    create.focus();
    expect(fireEvent.keyDown(window, { key: 'k', metaKey: true })).toBe(false);
    const input = screen.getByRole('searchbox');
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'alpha' } });
    expect(onSearch).toHaveBeenCalledWith('alpha');
    expect(screen.getByRole('dialog', { name: 'Search Bots & groups' })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(onSearch).toHaveBeenLastCalledWith('');
    expect(document.activeElement).toBe(create);
    fireEvent.keyDown(window, { key: 'K', ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    expect(screen.getByRole('searchbox')).toHaveProperty('value', '');
  });

  it.each([
    { key: 'k' },
    { key: 'k', metaKey: true, altKey: true },
    { key: 'k', ctrlKey: true, shiftKey: true },
    { key: 'k', metaKey: true, repeat: true },
    { key: 'k', metaKey: true, isComposing: true },
  ])('leaves unrelated keyboard combinations alone: %j', (shortcut) => {
    mount();
    expect(fireEvent.keyDown(window, shortcut)).toBe(true);
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('keeps the collapsed Workbench switch above the settings avatar and usable', () => {
    const onSwitchToWorkbench = vi.fn();
    mount({ collapsed: true, onSwitchToWorkbench });
    const dock = document.querySelector<HTMLElement>('.shell-bottom-dock')!;
    const buttons = within(dock).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'New Bot / Group',
      'Back to Workbench',
      'Settings · ⌘,',
    ]);
    const workbench = within(dock).getByRole('button', { name: 'Back to Workbench' });
    expect(workbench.querySelector('[data-oria-icon="workbench"]')).toBeTruthy();
    fireEvent.click(workbench);
    expect(onSwitchToWorkbench).toHaveBeenCalledOnce();
  });

  it('requires two members, prefers the default Chief as lead, and seats default explicitly', async () => {
    const controller = mount();
    fireEvent.click(screen.getByRole('button', { name: 'New Bot / Group' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Group' }));
    expect(screen.getByRole('dialog', { name: 'New Group' })).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Group name' }), {
      target: { value: 'Planning' },
    });
    expect(
      (screen.getByRole('button', { name: 'Create Group' }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Alpha/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Chief/ }));
    expect((screen.getByRole('combobox', { name: 'Lead member' }) as HTMLSelectElement).value).toBe(
      'default'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create Group' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(controller.createGroupRoom).toHaveBeenCalledWith({
      name: 'Planning',
      members: [
        { member_id: 'default', profile: 'default', handle: 'chief', display_name: 'Chief' },
        { member_id: 'alpha', profile: 'alpha', handle: 'alpha', display_name: 'Alpha' },
      ],
      routing: 'lead',
      lead_member_id: 'default',
    });
  });

  it('shows the Chief hero before hosted groups and remaining Bots and ignores legacy scope', () => {
    const controller = groups();
    Object.assign(controller, { groups: [room('studio', 'Studio')] });
    mount({
      groupsController: controller,
      cards: [
        ...cards,
        {
          ...card('alpha', 'Session group'),
          id: 'session-group',
          kind: 'group',
          sessionId: 'session',
        },
      ],
      scope: 'direct',
    });
    const nav = screen.getByRole('navigation', { name: 'Bots' });
    expect(
      within(nav)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual([
      'Select Bot Chief',
      'Select Group Studio',
      'Select Bot Session group',
      'Select Bot Alpha',
      'Select Bot Beta',
    ]);
    expect(screen.queryByRole('group', { name: 'Conversation scope' })).toBeNull();
  });

  it('pins Chief before other Bots while preserving their saved drag order in the collapsed rail', () => {
    const view = render(
      <BotListSidebar
        language="en"
        cards={cards}
        selectedProfile={null}
        search=""
        onSearch={vi.fn()}
        onSelect={vi.fn()}
        onCreate={vi.fn(async () => true)}
        canCreate
        creating={false}
        loading={false}
        onSwitchToWorkbench={vi.fn()}
      />
    );
    const beta = screen.getByRole('button', { name: 'Select Bot Beta' });
    const chief = screen.getByRole('button', { name: 'Select Bot Chief' });
    fireEvent.dragStart(beta);
    fireEvent.dragOver(chief, { clientY: 0 });
    fireEvent.drop(chief, { clientY: 0 });
    expect(
      within(screen.getByRole('navigation'))
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Select Bot Chief', 'Select Bot Beta', 'Select Bot Alpha']);
    expect(localStorage.getItem('oria:bot-sidebar-order:v1')).toContain('beta');
    view.unmount();
    mount({ collapsed: true, search: 'no match', selectedProfile: null });
    expect(
      within(screen.getByRole('navigation'))
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Select Bot Chief', 'Select Bot Beta', 'Select Bot Alpha']);
  });

  it('dismisses the creation menu outside and with Escape', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'New Bot / Group' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New Bot / Group' }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('reorders Groups independently of Bots and persists hosted room ordering', () => {
    const controller = groups();
    Object.assign(controller, { groups: [room('studio', 'Studio'), room('planning', 'Planning')] });
    mount({ groupsController: controller, selectedProfile: null });
    const studio = screen.getByRole('button', { name: 'Select Group Studio' });
    const planning = screen.getByRole('button', { name: 'Select Group Planning' });
    const chief = screen.getByRole('button', { name: 'Select Bot Chief' });
    fireEvent.dragStart(planning);
    fireEvent.dragOver(studio);
    expect(studio.classList.contains('bot-drop-before')).toBe(true);
    fireEvent.drop(studio);
    expect(
      within(screen.getByRole('navigation'))
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual([
      'Select Bot Chief',
      'Select Group Planning',
      'Select Group Studio',
      'Select Bot Alpha',
      'Select Bot Beta',
    ]);
    expect(JSON.parse(localStorage.getItem('oria:bot-sidebar-order:v1')!)).toEqual({
      groups: ['room:planning', 'room:studio'],
      bots: [],
    });
    fireEvent.dragStart(studio);
    fireEvent.dragOver(chief);
    fireEvent.drop(chief);
    expect(within(screen.getByRole('navigation')).getAllByRole('button')[0]).toBe(chief);
    expect(within(screen.getByRole('navigation')).getAllByRole('button')[1]).toBe(planning);
    expect(chief.classList.contains('bot-drop-before')).toBe(false);
  });

  it('supports keyboard context menus with only the applicable disband action', () => {
    const controller = groups();
    Object.assign(controller, { groups: [room('studio', 'Studio')] });
    mount({ groupsController: controller, onDisbandGroup: vi.fn(async () => true) });
    const studio = screen.getByRole('button', { name: 'Select Group Studio' });
    fireEvent.keyDown(studio, { key: 'F10', shiftKey: true });
    const disband = screen.getByRole('menuitem', { name: 'Disband Group' });
    expect(document.activeElement).toBe(disband);
    expect(screen.queryByRole('menuitem', { name: 'Group Settings' })).toBeNull();
  });

  it('hides deletion for explicit default profiles and session-backed groups', () => {
    mount({
      cards: [
        card('default', 'Default'),
        {
          ...card('alpha', 'Session group'),
          id: 'session-group',
          kind: 'group',
          sessionId: 'session',
        },
      ],
      onDeleteBot: vi.fn(async () => true),
    });
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Select Bot Default' }));
    expect(screen.queryByRole('menuitem', { name: 'Delete Bot' })).toBeNull();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Select Bot Session group' }));
    expect(screen.queryByRole('menuitem', { name: 'Delete Bot' })).toBeNull();
  });

  it('confirms Bot deletion and protects Chief from deletion', async () => {
    const onDeleteBot = vi.fn(async () => true);
    mount({ onDeleteBot });
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Select Bot Chief' }));
    expect(screen.queryByRole('menuitem', { name: 'Delete Bot' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Settings' })).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Select Bot Alpha' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete Bot' }));
    expect(onDeleteBot).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete Bot' })
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onDeleteBot).toHaveBeenCalledWith(cards[0]);
  });

  it('disbands the captured hosted room only after confirmation', async () => {
    const controller = groups();
    Object.assign(controller, { groups: [room('studio', 'Studio')] });
    const onDisbandGroup = vi.fn(async () => true);
    mount({ groupsController: controller, onDisbandGroup });
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Select Group Studio' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Disband Group' }));
    expect(onDisbandGroup).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Disband Group' })
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onDisbandGroup).toHaveBeenCalledWith('studio');
  });

  it('shows unserved member status while allowing selection and includes shared purpose', async () => {
    const controller = mount();
    Object.assign(controller, { capabilities: { seatable_profiles: ['default'] } });
    fireEvent.click(screen.getByRole('button', { name: 'New Bot / Group' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Group' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Group name' }), {
      target: { value: 'Planning' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /Alpha/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Chief/ }));
    expect(screen.getAllByText(/Not served/).length).toBeGreaterThan(0);
    expect(screen.getByText(/selected profiles are not served/i)).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: /Shared purpose/ }), {
      target: { value: 'Build together' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Group' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(controller.createGroupRoom).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: 'Build together' })
    );
  });

  it('limits membership to six and sends Everyone routing without a lead', async () => {
    const memberCards = [...cards, card('c', 'C'), card('d', 'D'), card('e', 'E'), card('f', 'F')];
    const controller = mount({ memberCards });
    fireEvent.click(screen.getByRole('button', { name: 'New Bot / Group' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Group' }));
    const choices = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(screen.getByRole('checkbox', { name: /^Chief @chief/ })).toBe(choices[0]);
    for (const choice of choices.slice(0, 6)) fireEvent.click(choice);
    expect(choices[6].disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Group name' }), {
      target: { value: 'Team' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Routing' }), {
      target: { value: 'everyone' },
    });
    expect(screen.queryByRole('combobox', { name: 'Lead member' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create Group' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(controller.createGroupRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        routing: 'everyone',
        lead_member_id: '',
        members: expect.arrayContaining([expect.objectContaining({ profile: 'default' })]),
      })
    );
    expect(controller.createGroupRoom.mock.calls[0][0].members).toHaveLength(6);
  });
});
