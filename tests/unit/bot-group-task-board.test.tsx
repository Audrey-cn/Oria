import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotGroupInfoDrawer } from '../../src/modules/bot-shell/components/BotGroupInfoDrawer';
import { BotGroupConversationPane } from '../../src/modules/bot-shell/components/BotGroupConversationPane';
import type { BotGroupsController } from '../../src/modules/bot-shell/hooks/useBotGroups';
import type { BotGroupRoom } from '../../src/modules/bot-shell/model/groupTypes';
import type { BotCardView } from '../../src/modules/bot-shell/model/types';
import {
  BotGroupTaskBoard,
  type BotGroupTaskBoardProps,
} from '../../src/modules/bot-shell/components/BotGroupTaskBoard';

type GoalController = NonNullable<BotGroupTaskBoardProps['goalController']>;
type Goal = NonNullable<GoalController['goal']>;
const makeGoal = (patch: Partial<Goal> = {}): Goal => ({
  version: 0,
  goalId: 'goal-1',
  roomId: 'room-a',
  criteria: [],
  stagnationCount: 0,
  lastProgressAt: 1,
  updatedAt: 1,
  title: 'Ship the studio',
  status: 'active',
  stages: [
    { id: 'design', title: 'Design review', status: 'pending', ownerBot: 'Ada', updatedAt: 1 },
  ],
  ...patch,
});
function actions(goal: Goal | null = null): GoalController {
  return {
    goal,
    createGoal: vi.fn(() => makeGoal()),
    addStage: vi.fn(),
    setCriteria: vi.fn(),
    cycleStageStatus: vi.fn(),
    removeStage: vi.fn(),
    clearGoal: vi.fn(),
    buildGoalGrillPrompt: vi.fn(() => 'Alignment interview for Studio'),
    buildStrategyPivotPrompt: vi.fn(() => 'Try a different strategy'),
    dismissStagnation: vi.fn(),
  };
}
const boardProps = { language: 'en' as const, roomName: 'Studio', members: ['Ada', 'Linus'] };
afterEach(cleanup);

const room: BotGroupRoom = {
  room_id: 'room-a',
  name: 'Studio',
  authority_gateway_id: 'gateway',
  authority_epoch: 1,
  revision: 1,
  created_at: 1,
  updated_at: 1,
  members: [
    { member_id: 'member-alpha', profile: 'alpha', display_name: 'Alpha', handle: 'alpha' },
    { member_id: 'member-beta', profile: 'beta', display_name: 'Beta', handle: 'beta' },
  ],
};
const card = (profile: string): BotCardView => ({
  id: profile,
  profile,
  displayName: profile[0].toUpperCase() + profile.slice(1),
  subtitle: '',
  updatedAt: null,
  running: false,
  linkedSessionCount: 0,
  linkedRoutineCount: 0,
  kind: 'direct',
});
function controller(patch: Partial<BotGroupsController> = {}): BotGroupsController {
  return {
    available: true,
    groups: [room],
    activeGroupId: room.room_id,
    activeGroup: room,
    state: {
      room,
      context: { purpose: 'Build', notes: '', routing: 'lead', lead_member_id: 'member-alpha' },
      driver_status: {
        running: true,
        working: false,
        blocked: false,
        counts: {},
        pending_actions: [],
        member_activity: [],
        peer_routes: [],
      },
    },
    events: [],
    loading: false,
    creating: false,
    sending: false,
    busy: false,
    error: null,
    selectGroup: vi.fn(),
    refresh: vi.fn(async () => {}),
    createGroupRoom: vi.fn(async () => true),
    sendMessage: vi.fn(async () => true),
    stopRoom: vi.fn(async () => true),
    retryTask: vi.fn(async () => true),
    discardTask: vi.fn(async () => true),
    approveTask: vi.fn(async () => true),
    renameRoom: vi.fn(async () => true),
    updateContext: vi.fn(async () => true),
    disbandRoom: vi.fn(async () => true),
    updateGroupMembers: vi.fn(async () => true),
    goalController: { ...actions(), setStageStatus: vi.fn() },
    ...patch,
  };
}

describe('group task board', () => {
  it('accepts success criteria when creating a goal and edits them inline', () => {
    const c = actions();
    const view = render(<BotGroupTaskBoard {...boardProps} goalController={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Set Group Goal' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Group goal' }), {
      target: { value: 'Ship' },
    });
    const criteria = screen.getByRole('textbox', { name: 'Success criteria' });
    fireEvent.change(criteria, { target: { value: '  Demo works\n\nOwner verifies  ' } });
    fireEvent.submit(criteria.closest('form')!);
    expect(c.createGoal).toHaveBeenCalledWith({
      title: 'Ship',
      criteria: ['Demo works', 'Owner verifies'],
    });
    const existing = actions(makeGoal({ criteria: ['Demo works'] }));
    view.rerender(<BotGroupTaskBoard {...boardProps} goalController={existing} />);
    expect(screen.getByText('Demo works')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit success criteria' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Success criteria' }), {
      target: { value: 'Keyboard works' },
    });
    fireEvent.submit(screen.getByRole('textbox', { name: 'Success criteria' }).closest('form')!);
    expect(existing.setCriteria).toHaveBeenCalledWith(['Keyboard works']);
  });

  it('assigns stage owners from members and keeps stage status editable during a run', () => {
    const c = actions(makeGoal());
    const view = render(<BotGroupTaskBoard {...boardProps} goalController={c} busy />);
    const status = screen.getByRole('button', {
      name: 'Design review: Pending',
    }) as HTMLButtonElement;
    expect(status.disabled).toBe(false);
    fireEvent.click(status);
    expect(c.cycleStageStatus).toHaveBeenCalledWith('design');
    view.rerender(<BotGroupTaskBoard {...boardProps} goalController={c} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Add stage' }), {
      target: { value: 'Verify' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Owner Bot' }), {
      target: { value: 'Linus' },
    });
    fireEvent.submit(screen.getByRole('textbox', { name: 'Add stage' }).closest('form')!);
    expect(c.addStage).toHaveBeenCalledWith('Verify', 'Linus');
  });

  it('renders the same structured stagnation reason in the selected language', () => {
    const c = actions(
      makeGoal({
        status: 'stagnated',
        stagnationReason: {
          code: 'attempts_without_progress',
          params: { count: 2, latestResult: 'Timeout' },
        },
      })
    );
    const view = render(<BotGroupTaskBoard {...boardProps} goalController={c} />);
    expect(screen.getByRole('status').textContent).toMatch(/2.*attempts/i);
    view.rerender(<BotGroupTaskBoard {...boardProps} language="zh" goalController={c} />);
    expect(screen.getByRole('status').textContent).toContain('连续 2 次');
    expect(screen.getByRole('status').textContent).not.toContain('attempts');
  });

  it('keeps an empty board compact and creates a trimmed goal from the inline form', () => {
    const c = actions();
    render(<BotGroupTaskBoard {...boardProps} goalController={c} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Set Group Goal' }));
    const title = screen.getByRole('textbox', { name: 'Group goal' });
    const form = title.closest('form')!;
    fireEvent.submit(form);
    expect(c.createGoal).not.toHaveBeenCalled();
    fireEvent.change(title, { target: { value: '  Ship the studio  ' } });
    fireEvent.submit(form);
    expect(c.createGoal).toHaveBeenCalledWith({ title: 'Ship the studio', criteria: [] });
  });

  it('sends the localized Goal Grill prompt and disables unavailable prompt actions', async () => {
    const c = actions();
    const send = vi.fn(async () => true);
    const view = render(
      <BotGroupTaskBoard {...boardProps} goalController={c} onSendPrompt={send} />
    );
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Goal Grill' })));
    expect(c.buildGoalGrillPrompt).toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith('Alignment interview for Studio');
    view.rerender(<BotGroupTaskBoard {...boardProps} goalController={c} />);
    expect((screen.getByRole('button', { name: 'Goal Grill' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it('cycles every stage status, updates progress, and collapses the stage checklist', () => {
    function Harness() {
      const [goal, setGoal] = useState(makeGoal());
      const statuses = ['pending', 'in_progress', 'done', 'blocked'] as const;
      return (
        <BotGroupTaskBoard
          {...boardProps}
          goalController={{
            ...actions(goal),
            cycleStageStatus: (id) => {
              setGoal((value) => ({
                ...value,
                stages: value.stages.map((stage) =>
                  stage.id === id
                    ? {
                        ...stage,
                        status: statuses[(statuses.indexOf(stage.status) + 1) % statuses.length],
                      }
                    : stage
                ),
              }));
            },
          }}
        />
      );
    }
    render(<Harness />);
    expect(screen.getByText('0/1')).toBeTruthy();
    expect(within(screen.getByText('Design review').closest('li')!).getByText('Ada')).toBeTruthy();
    for (const status of ['Pending', 'In progress', 'Done', 'Blocked']) {
      const dot = screen.getByRole('button', { name: `Design review: ${status}` });
      expect(screen.getByText(status === 'Done' ? '1/1' : '0/1')).toBeTruthy();
      fireEvent.click(dot);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Ship the studio' }));
    expect(screen.queryByRole('button', { name: 'Design review: Pending' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Ship the studio' }).getAttribute('aria-expanded')
    ).toBe('false');
  });

  it('adds and removes stages and clears the goal', () => {
    const c = actions(makeGoal());
    render(<BotGroupTaskBoard {...boardProps} goalController={c} />);
    const input = screen.getByRole('textbox', { name: 'Add stage' });
    fireEvent.change(input, { target: { value: '  Verify release  ' } });
    fireEvent.submit(input.closest('form')!);
    expect(c.addStage).toHaveBeenCalledWith('Verify release');
    fireEvent.click(screen.getByRole('button', { name: 'Remove stage: Design review' }));
    expect(c.removeStage).toHaveBeenCalledWith('design');
    fireEvent.click(screen.getByRole('button', { name: 'Clear goal' }));
    expect(c.clearGoal).toHaveBeenCalledOnce();
  });

  it('shows Strategy Pivot Guard and dismisses only after the pivot prompt is accepted', async () => {
    const c = actions(
      makeGoal({
        status: 'stagnated',
        stagnationReason: {
          code: 'attempts_without_progress',
          params: { count: 2, latestResult: 'Use a smaller experiment.' },
        },
      })
    );
    const send = vi.fn(async () => true);
    render(<BotGroupTaskBoard {...boardProps} goalController={c} onSendPrompt={send} />);
    const banner = screen.getByRole('status', { name: 'Strategy Pivot Guard' });
    expect(within(banner).getByText(/Use a smaller experiment/)).toBeTruthy();
    await act(async () =>
      fireEvent.click(within(banner).getByRole('button', { name: 'Pivot strategy' }))
    );
    expect(c.buildStrategyPivotPrompt).toHaveBeenCalledWith('en');
    expect(send).toHaveBeenCalledWith('Try a different strategy');
    expect(c.dismissStagnation).toHaveBeenCalledOnce();
  });

  it('retains the stagnation notice on a rejected send, catches errors, and prevents double sending', async () => {
    const c = actions(makeGoal({ status: 'stagnated' }));
    let finish!: (accepted: boolean) => void;
    const send = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        })
    );
    render(<BotGroupTaskBoard {...boardProps} goalController={c} onSendPrompt={send} />);
    const pivot = screen.getByRole('button', { name: 'Pivot strategy' });
    fireEvent.click(pivot);
    fireEvent.click(pivot);
    expect(send).toHaveBeenCalledOnce();
    await act(async () => finish(false));
    expect(c.dismissStagnation).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Could not send');
  });

  it('uses Chinese copy and reserves the busy state for sending prompts', () => {
    const c = actions();
    render(<BotGroupTaskBoard {...boardProps} language="zh" goalController={c} busy />);
    expect((screen.getByRole('button', { name: '设定群目标' }) as HTMLButtonElement).disabled).toBe(
      false
    );
    expect((screen.getByRole('button', { name: '目标对齐' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });
});

function openMembers() {
  fireEvent.click(screen.getByRole('button', { name: '2 members' }));
  return within(screen.getByRole('dialog'));
}

describe('dynamic group member management', () => {
  const cards = [
    card('alpha'),
    card('beta'),
    card('gamma'),
    { ...card('delta'), sessionId: 'session-backed' },
  ];
  it('adds an available direct Bot and excludes existing profiles and session cards', async () => {
    const c = controller();
    render(<BotGroupInfoDrawer language="en" controller={c} cards={cards} onClose={vi.fn()} />);
    const members = openMembers();
    fireEvent.click(members.getByRole('button', { name: 'Add member' }));
    const select = members.getByRole('combobox', { name: 'Add member' });
    const options = within(select).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Add member', 'Gamma']);
    fireEvent.change(select, { target: { value: 'gamma' } });
    await act(async () => fireEvent.click(members.getByRole('button', { name: 'Add' })));
    expect(c.updateGroupMembers).toHaveBeenCalledWith('room-a', { add_members: ['gamma'] });
    expect(members.queryByRole('combobox')).toBeNull();
    fireEvent.click(members.getByRole('button', { name: 'Add member' }));
    expect(members.getByRole('combobox')).toHaveProperty('value', '');
  });

  it('removes a member by profile and refuses to remove the final member', async () => {
    const c = controller();
    const view = render(
      <BotGroupInfoDrawer language="en" controller={c} cards={cards} onClose={vi.fn()} />
    );
    openMembers();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Remove member: Beta' }))
    );
    expect(c.updateGroupMembers).toHaveBeenCalledWith('room-a', { remove_members: ['beta'] });
    const solo = { ...room, members: [room.members[0]] };
    view.rerender(
      <BotGroupInfoDrawer
        language="en"
        controller={controller({ ...c, activeGroup: solo, state: { ...c.state!, room: solo } })}
        cards={cards}
        onClose={vi.fn()}
      />
    );
    const remove = screen.getByRole('button', {
      name: 'Remove member: Alpha',
    }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    fireEvent.click(remove);
    expect(c.updateGroupMembers).toHaveBeenCalledTimes(1);
  });

  it('sets a non-lead member as lead and reflects the persisted lead badge', async () => {
    const c = controller();
    const view = render(<BotGroupInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    openMembers();
    expect(within(screen.getByText('Alpha').closest('li')!).getByText('Lead')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set as Lead: Alpha' })).toBeNull();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Set as Lead: Beta' }))
    );
    expect(c.updateGroupMembers).toHaveBeenCalledWith('room-a', { lead: 'member-beta' });
    view.rerender(
      <BotGroupInfoDrawer
        language="en"
        controller={controller({
          ...c,
          state: { ...c.state!, context: { ...c.state!.context!, lead_member_id: 'member-beta' } },
        })}
        onClose={vi.fn()}
      />
    );
    expect(within(screen.getByText('Beta').closest('li')!).getByText('Lead')).toBeTruthy();
  });

  it('locks member controls during updates and reports a rejected update without changing the roster', async () => {
    let reject!: (cause: Error) => void;
    const update = vi.fn(
      () =>
        new Promise<boolean>((_, fail) => {
          reject = fail;
        })
    );
    render(
      <BotGroupInfoDrawer
        language="en"
        controller={controller({ updateGroupMembers: update })}
        cards={cards}
        onClose={vi.fn()}
      />
    );
    openMembers();
    const remove = screen.getByRole('button', { name: 'Remove member: Beta' });
    fireEvent.click(remove);
    fireEvent.click(remove);
    expect(update).toHaveBeenCalledOnce();
    expect(screen.getByText('Updating members…')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Set as Lead: Beta' }) as HTMLButtonElement).disabled
    ).toBe(true);
    await act(async () => reject(new Error('Conflict')));
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toContain(
      'Could not update group members'
    );
    expect(screen.getByText('Beta')).toBeTruthy();
    expect((remove as HTMLButtonElement).disabled).toBe(false);
  });

  it('retains an unsaved shared purpose and repairs a removed lead in the context draft', async () => {
    const c = controller();
    const view = render(<BotGroupInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    const purpose = screen.getByRole('textbox', { name: 'Shared purpose' });
    fireEvent.change(purpose, { target: { value: 'Keep my draft' } });
    const remaining = { ...room, members: [room.members[1]] };
    view.rerender(
      <BotGroupInfoDrawer
        language="en"
        controller={controller({
          ...c,
          activeGroup: remaining,
          state: {
            ...c.state!,
            room: remaining,
            context: { ...c.state!.context!, lead_member_id: 'member-beta' },
          },
        })}
        onClose={vi.fn()}
      />
    );
    expect((purpose as HTMLTextAreaElement).value).toBe('Keep my draft');
    expect((screen.getByRole('combobox', { name: 'Lead member' }) as HTMLSelectElement).value).toBe(
      'member-beta'
    );
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save context' })));
    expect(c.updateContext).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: 'Keep my draft', lead_member_id: 'member-beta' })
    );
  });

  it('keeps legacy drawers read-only, hides lead actions for everyone routing and disables edits while loading', () => {
    const c = controller();
    const view = render(
      <BotGroupInfoDrawer
        language="en"
        controller={{ ...c, updateGroupMembers: undefined }}
        cards={cards}
        onClose={vi.fn()}
      />
    );
    openMembers();
    expect(screen.queryByRole('button', { name: /Remove member/ })).toBeNull();
    view.rerender(
      <BotGroupInfoDrawer
        language="zh"
        controller={controller({
          ...c,
          loading: false,
          state: {
            ...c.state!,
            context: { ...c.state!.context!, routing: 'everyone', lead_member_id: '' },
          },
        })}
        cards={cards}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /设为组长/ })).toBeNull();
    expect(screen.getByRole('button', { name: '移除成员: Beta' })).toHaveProperty(
      'disabled',
      false
    );
    view.rerender(
      <BotGroupInfoDrawer
        language="zh"
        controller={controller({ ...c, loading: true, state: null })}
        cards={cards}
        onClose={vi.fn()}
      />
    );
    expect(
      (screen.getByRole('button', { name: '移除成员: Beta' }) as HTMLButtonElement).disabled
    ).toBe(true);
  });
});

describe('group action lifetime guards', () => {
  it('handles thrown prompt errors and ignores a late pivot response after goal replacement', async () => {
    const first = actions(makeGoal({ status: 'stagnated' }));
    const send = vi
      .fn<NonNullable<BotGroupTaskBoardProps['onSendPrompt']>>()
      .mockRejectedValueOnce(new Error('Gateway disconnected'));
    const view = render(
      <BotGroupTaskBoard {...boardProps} goalController={first} onSendPrompt={send} />
    );
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pivot strategy' })));
    expect(screen.getByRole('alert').textContent).toBe('Gateway disconnected');
    expect(first.dismissStagnation).not.toHaveBeenCalled();
    let finish!: (result: boolean) => void;
    send.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pivot strategy' }));
    const replacement = actions(makeGoal({ goalId: 'replacement', status: 'stagnated' }));
    view.rerender(
      <BotGroupTaskBoard {...boardProps} goalController={replacement} onSendPrompt={send} />
    );
    await act(async () => finish(true));
    expect(first.dismissStagnation).not.toHaveBeenCalled();
    expect(replacement.dismissStagnation).not.toHaveBeenCalled();
  });

  it('isolates pending member errors when switching rooms', async () => {
    let finish!: (accepted: boolean) => void;
    const c = controller({
      updateGroupMembers: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          })
      ),
    });
    const view = render(<BotGroupInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    openMembers();
    fireEvent.click(screen.getByRole('button', { name: 'Remove member: Beta' }));
    const otherRoom = { ...room, room_id: 'room-b' };
    view.rerender(
      <BotGroupInfoDrawer
        language="en"
        controller={controller({
          activeGroup: otherRoom,
          activeGroupId: 'room-b',
          state: { ...c.state!, room: otherRoom },
        })}
        onClose={vi.fn()}
      />
    );
    openMembers();
    await act(async () => finish(false));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Remove member: Beta' }) as HTMLButtonElement).disabled
    ).toBe(false);
  });
});

describe('group task board integration', () => {
  it('opens the task board in Activity, sends group prompts, and forwards Bot cards to Settings', async () => {
    const c = controller();
    render(<BotGroupConversationPane language="en" controller={c} cards={[card('gamma')]} />);
    expect(screen.queryByRole('region', { name: 'Group Goal & Task Board · Studio' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Group activity' }));
    fireEvent.click(screen.getByText('Group Goal & Task Board'));
    const board = await screen.findByRole('region', { name: 'Group Goal & Task Board · Studio' });
    const timeline = screen.getByRole('log', { name: 'Studio' });
    expect(board.closest('.bot-drawer')).toBeTruthy();
    expect(timeline.closest('.bot-drawer')).toBeNull();
    await act(async () =>
      fireEvent.click(within(board).getByRole('button', { name: 'Goal Grill' }))
    );
    expect(c.sendMessage).toHaveBeenCalledWith('Alignment interview for Studio');
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    fireEvent.click(openMembers().getByRole('button', { name: 'Add member' }));
    expect(screen.getByRole('option', { name: 'Gamma' })).toBeTruthy();
  });
});
