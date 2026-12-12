import { defaultObjectCompanion } from '../../src/modules/bot-shell/model/botAppearance';
import { buildProposalDecisionPrompt } from '../../src/shared/lib/proposal';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import { readFileSync } from 'node:fs';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../src/stores/useAppStore';
import {
  botComposerDrafts,
  BotTurnTail,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import { BotGroupConversationPane } from '../../src/modules/bot-shell/components/BotGroupConversationPane';
import { BotEmptyPaneHeader } from '../../src/modules/bot-shell/components/BotEmptyPaneHeader';
import { BotGroupInfoDrawer } from '../../src/modules/bot-shell/components/BotGroupInfoDrawer';
import {
  useBotGroups,
  type BotGroupsController,
} from '../../src/modules/bot-shell/hooks/useBotGroups';
import { groupCandidates } from '../../src/modules/bot-shell/model/groupCandidates';
import type { BotGroupEvent, BotGroupRoom } from '../../src/modules/bot-shell/model/groupTypes';
import type { PublicOriaCoreGroupSendInput } from '../../src/types/electron-api-oria-core';

const room: BotGroupRoom = {
  room_id: 'room-a',
  name: 'Studio',
  authority_gateway_id: 'gateway',
  authority_epoch: 1,
  revision: 1,
  created_at: 1,
  updated_at: 1,
  members: [
    { member_id: 'ada', profile: 'default', handle: 'ada', display_name: 'Ada' },
    { member_id: 'linus', profile: 'linus', handle: 'linus', display_name: 'Linus' },
  ],
};
function controller(patch: Partial<BotGroupsController> = {}): BotGroupsController {
  return {
    available: true,
    groups: [room],
    activeGroupId: room.room_id,
    activeGroup: room,
    state: {
      room,
      context: { purpose: 'Build', notes: '', routing: 'lead', lead_member_id: 'ada' },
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
    ...patch,
  };
}
function event(
  kind: string,
  payload: BotGroupEvent['payload'],
  seq: number,
  actorId = 'ada'
): BotGroupEvent {
  return {
    room_id: room.room_id,
    seq,
    event_id: `e${seq}`,
    kind,
    payload,
    actor: { kind: 'member', id: actorId },
    created_at: 1700000000 + seq,
  };
}
const originalSettings = useAppStore.getState().settings;
beforeEach(() => {
  botComposerDrafts.clear();
});
afterEach(() => {
  cleanup();
  useAppStore.setState({ settings: originalSettings });
  vi.restoreAllMocks();
});

describe('hosted group conversation components', () => {
  it('shows the member cluster and an honest empty composer', () => {
    render(<BotGroupConversationPane language="en" controller={controller()} />);
    const header = screen.getByRole('button', { name: 'Group activity' });
    expect(header.querySelectorAll('[data-bot-group-avatar] .bot-orb')).toHaveLength(2);
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Start dictation' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
  });
  it('uses the recorded profile for former members and assigns stable objects to historical IDs', () => {
    const former = event('message.member', { text: 'Archived update' }, 1, 'former-member');
    former.actor.profile = 'archivist';
    const { container } = render(
      <BotGroupConversationPane
        language="en"
        controller={controller({
          events: [
            former,
            event('message.member', { text: 'Older update' }, 2, 'unknown-member'),
            event('room.assignment', { lead_member_id: 'ada', member_ids: ['former-member'] }, 3),
          ],
        })}
      />
    );
    const [archived, unidentified] = container.querySelectorAll('.bot-group-member-message');
    expect(archived.querySelector('.object-companion')?.getAttribute('data-object-companion')).toBe(
      defaultObjectCompanion('archivist')
    );
    expect(unidentified.textContent).toContain('Older update');
    expect(
      unidentified.querySelector('.object-companion')?.getAttribute('data-object-companion')
    ).toBe(defaultObjectCompanion('unknown-member'));
    const assignment = container.querySelector('[data-bot-group-assignment]')!;
    expect(assignment.textContent).toContain('@former-member');
    const recipient = assignment.querySelectorAll('[data-bot-group-handoff-avatar]')[1];
    expect(
      recipient.querySelector('.object-companion')?.getAttribute('data-object-companion')
    ).toBe(defaultObjectCompanion('former-member'));
  });

  it('shows three turn artifact cards and reveals the remaining cards on request', () => {
    const view = render(
      <BotTurnTail
        language="en"
        paths={['/tmp/one.pdf', '/tmp/two.pdf', '/tmp/three.pdf', '/tmp/four.pdf']}
      />
    );
    const cards = () => view.container.querySelectorAll('[data-bot-artifacts] .bot-artifact-card');
    expect(cards()).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'four.pdf /tmp/four.pdf' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all 4' }));
    expect(cards()).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'four.pdf /tmp/four.pdf' })).toBeTruthy();
  });

  it('opens the member roster without a duplicate drawer hero', () => {
    const members = [
      ...room.members,
      ...[3, 4, 5].map((i) => ({
        member_id: String(i),
        profile: `bot${i}`,
        handle: `bot${i}`,
        display_name: `Bot ${i}`,
      })),
    ];
    const view = render(
      <BotGroupInfoDrawer
        language="en"
        controller={controller({ activeGroup: { ...room, members } })}
        onClose={vi.fn()}
      />
    );
    expect(view.container.querySelectorAll('.bot-group-drawer-avatar')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '5 members' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('keeps Escape dismissal without a redundant drawer close button', () => {
    const close = vi.fn();
    render(<BotGroupInfoDrawer language="en" controller={controller()} onClose={close} />);
    const drawer = screen.getByRole('complementary', { name: 'Group settings' });
    expect(drawer.querySelector('.bot-drawer-close')).toBeNull();
    fireEvent.keyDown(drawer, { key: 'Escape' });
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows one interactive device card for a host shared by group members', async () => {
    vi.stubGlobal('electronAPI', {
      oriaCoreRuntime: {
        getTerminalBackends: vi.fn(async () => ({
          active: 'ssh',
          backends: [{ name: 'ssh', status: 'ready' }],
        })),
        getWorkspaceConfig: vi.fn(async ({ profile }) => ({
          profile,
          values:
            profile === null
              ? {
                  sshHost: 'shared.example',
                  sshUser: 'builder',
                  sshPort: 22,
                  deviceAlias: 'Shared host',
                }
              : { sshHost: '' },
        })),
      },
    });
    try {
      render(
        <BotGroupInfoDrawer language="en" controller={controller()} tab="tasks" onClose={vi.fn()} />
      );
      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: 'Device settings' })).toHaveLength(1)
      );
      expect(screen.getByRole('group', { name: 'Shared host' })).toBeTruthy();
      expect(screen.queryByRole('tablist', { name: 'Switch group device' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Device settings' }));
      expect((await screen.findAllByRole('dialog')).length).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not retry a missing member on room polls and picks up a restored profile', async () => {
    let restored = false;
    let profilesChanged: (() => void) | undefined;
    const getWorkspaceConfig = vi.fn(async ({ profile }: { profile: string | null }) => {
      if (profile && !restored) throw new Error('Profile does not exist');
      return { profile, values: { sshHost: profile ? 'restored.example' : 'other.example' } };
    });
    vi.stubGlobal('electronAPI', {
      oriaCoreRuntime: {
        getWorkspaceConfig,
        getTerminalBackends: vi.fn(async () => ({ active: 'local', backends: [] })),
        onProfilesChanged: (listener: () => void) => {
          profilesChanged = listener;
          return () => {};
        },
      },
    });
    const group = (revision: number) => (
      <BotGroupInfoDrawer
        language="en"
        tab="tasks"
        controller={controller({
          activeGroup: {
            ...room,
            revision,
            members: [{ member_id: 'archived', profile: 'archived', display_name: 'Archived' }],
          },
        })}
        onClose={vi.fn()}
      />
    );
    try {
      const view = render(group(1));
      await waitFor(() => expect(getWorkspaceConfig).toHaveBeenCalledWith({ profile: 'archived' }));
      const initialReads = getWorkspaceConfig.mock.calls.length;
      view.rerender(group(2));
      view.rerender(group(3));
      await act(async () => {});
      expect(getWorkspaceConfig).toHaveBeenCalledTimes(initialReads);
      expect(screen.queryByRole('region', { name: 'Environments' })).toBeNull();
      restored = true;
      act(() => profilesChanged!());
      expect(await screen.findByRole('group', { name: 'restored.example' })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('waits for the selected room log before showing empty activity and keeps settled controls live during refresh', () => {
    const activity = (loading: boolean, historyStatus: 'loading' | 'ready') => (
      <BotGroupInfoDrawer
        language="en"
        tab="tasks"
        controller={controller({
          loading,
          historyStatus,
          goalController: { goal: null } as BotGroupsController['goalController'],
        })}
        onClose={vi.fn()}
      />
    );
    const view = render(activity(true, 'loading'));
    expect(screen.queryByText('No recent activity')).toBeNull();
    expect(screen.getByRole('region', { name: 'Recent activity' }).getAttribute('aria-busy')).toBe(
      'true'
    );
    view.rerender(activity(false, 'ready'));
    expect(screen.getByText('No recent activity')).toBeTruthy();
    view.rerender(activity(true, 'ready'));
    expect(screen.getByText('No recent activity')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Set group goal' }).disabled).toBe(
      false
    );
  });

  it('does not reuse group device labels when the same member profiles are opened on another runtime', async () => {
    vi.stubGlobal('electronAPI', {
      oriaCoreRuntime: {
        getWorkspaceConfig: async ({ profile }: { profile: string | null }) => ({
          profile,
          values: { sshHost: profile ?? 'old-host.example' },
        }),
        getTerminalBackends: async () => ({ active: 'local', backends: [] }),
      },
    });
    const drawer = () => (
      <BotGroupInfoDrawer language="en" controller={controller()} tab="tasks" onClose={vi.fn()} />
    );
    try {
      const view = render(drawer());
      expect(await screen.findByRole('tab', { name: 'old-host.example' })).toBeTruthy();
      view.unmount();
      vi.stubGlobal('electronAPI', {
        oriaCoreRuntime: { getWorkspaceConfig: () => new Promise<never>(() => {}) },
      });
      render(drawer());
      expect(screen.queryByRole('tab', { name: 'old-host.example' })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('switches between distinct group devices with one screen and starts on the running host', async () => {
    let defaultAlias = 'Shared host';
    let defaultHost = 'shared.example';
    const getWorkspaceConfig = vi.fn(async ({ profile }: { profile: string | null }) => ({
      profile,
      values:
        profile === 'linus'
          ? { sshHost: 'shared.example', sshUser: 'other', deviceAlias: 'Build host' }
          : profile === null
            ? { sshHost: defaultHost, sshUser: 'builder', deviceAlias: defaultAlias }
            : { sshHost: '' },
    }));
    vi.stubGlobal('electronAPI', {
      oriaCoreRuntime: {
        getWorkspaceConfig,
        getTerminalBackends: vi.fn(async () => ({ active: 'local', backends: [] })),
      },
    });
    const c = controller();
    c.state!.driver_status!.member_activity = [{ member_id: 'linus', status: 'running' }];
    try {
      const view = render(
        <BotGroupInfoDrawer language="en" controller={c} tab="tasks" onClose={vi.fn()} />
      );
      const pills = within(await screen.findByRole('tablist', { name: 'Switch group device' }));
      const build = pills.getByRole('tab', { name: 'Build host' });
      const shared = pills.getByRole('tab', { name: 'Shared host' });
      expect(build.getAttribute('aria-selected')).toBe('true');
      expect(build.getAttribute('data-running')).toBe('true');
      expect(shared.getAttribute('aria-selected')).toBe('false');
      expect(await screen.findByRole('group', { name: 'Build host' })).toBeTruthy();
      expect(view.container.querySelectorAll('.bot-env')).toHaveLength(1);

      fireEvent.click(shared);
      expect(await screen.findByRole('group', { name: 'Shared host' })).toBeTruthy();
      expect(shared.getAttribute('aria-selected')).toBe('true');
      expect(view.container.querySelectorAll('.bot-env')).toHaveLength(1);

      defaultAlias = 'New shared host';
      defaultHost = 'new.example';
      act(() => window.dispatchEvent(new Event('oria:default-companion-changed')));
      expect(await pills.findByRole('tab', { name: 'New shared host' })).toBeTruthy();
      expect(pills.queryByRole('tab', { name: 'Shared host' })).toBeNull();
      expect(view.container.querySelectorAll('.bot-env')).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('mounts the empty-pane expand button only while the sidebar is collapsed', () => {
    const expand = vi.fn();
    const { container, rerender } = render(
      <BotEmptyPaneHeader language="en" sidebarCollapsed={false} onExpandSidebar={expand} />
    );
    const slot = container.querySelector('.bot-header-expand')!;
    expect(slot.getAttribute('aria-hidden')).toBe('true');
    expect(slot.querySelector('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Expand sidebar' })).toBeNull();
    rerender(<BotEmptyPaneHeader language="en" sidebarCollapsed onExpandSidebar={expand} />);
    const button = screen.getByRole('button', { name: 'Expand sidebar' });
    expect(button.parentElement).toBe(slot);
    expect(slot.getAttribute('aria-hidden')).toBe('false');
    fireEvent.click(button);
    expect(expand).toHaveBeenCalledOnce();
    rerender(
      <BotEmptyPaneHeader language="en" sidebarCollapsed={false} onExpandSidebar={expand} />
    );
    expect(container.querySelector('.bot-header-expand')).toBe(slot);
    expect(slot.querySelector('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Expand sidebar' })).toBeNull();
  });

  it.each([
    ['en', '(no content)'],
    ['zh', '（无内容）'],
  ] as const)(
    'cleans internal context from %s group user bubbles without mutating events',
    (language, fallback) => {
      const context =
        '<oria-bot-delegation-context>\nprivate route\nsecond line\n</oria-bot-delegation-context>';
      const raw = `  Keep this\n    indentation\n\n${context}\n\n${context}`;
      const events = [
        event('message.user', Object.freeze({ text: raw }), 1),
        event('message.user', Object.freeze({ text: context }), 2),
      ];
      events.forEach(Object.freeze);
      Object.freeze(events);
      const { container } = render(
        <BotGroupConversationPane language={language} controller={controller({ events })} />
      );
      const bubbles = [...container.querySelectorAll('.bot-message--user .bot-message-text')];
      expect(bubbles.map((bubble) => bubble.textContent)).toEqual([
        '  Keep this\n    indentation',
        fallback,
      ]);
      expect(container.querySelector('[role="log"]')?.textContent).not.toContain('private route');
      expect(events[0].payload.text).toBe(raw);
      expect(events[1].payload.text).toBe(context);
    }
  );

  it('places Gateway before the group panel and opens Activity from the centered group identity', () => {
    render(<BotGroupConversationPane language="en" controller={controller()} />);
    const actions = document.querySelector<HTMLElement>('.bot-header-actions')!;
    const buttons = within(actions).getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0].hasAttribute('data-gateway-status-trigger')).toBe(true);
    expect(buttons[1].getAttribute('aria-label')).toBe('Group panel');
    expect(within(actions).queryByRole('button', { name: 'Group settings' })).toBeNull();
    const identity = screen.getByRole('button', { name: 'Group activity' });
    expect(identity.getAttribute('title')).toBeNull();
    expect(identity.classList.contains('bot-header-identity')).toBe(true);
    expect(identity.querySelector('.bot-group-avatar--header')).toBeTruthy();
    expect(within(identity).getByRole('heading', { name: room.name })).toBeTruthy();
    expect(document.querySelector('.bot-header .lucide-settings')).toBeNull();
    fireEvent.click(identity);
    expect(identity.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('complementary', { name: 'Activity' })).toBeTruthy();
    fireEvent.click(identity);
    expect(identity.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('textbox', { name: 'Group name' })).toBeNull();
  });

  it('hides a group decision with a matching receipt and keeps its review comments visible', () => {
    const plan = { title: 'Release', status: 'rejected' as const };
    const view = (comments: string) => (
      <BotGroupConversationPane
        language="en"
        controller={controller({
          events: [
            event(
              'message.member',
              { text: '```newcc-proposal\n' + JSON.stringify(plan) + '\n```' },
              1
            ),
            event(
              'message.user',
              { text: buildProposalDecisionPrompt(plan, 'rejected', { comments }) },
              2
            ),
          ],
        })}
      />
    );
    const app = render(view(''));
    expect(screen.getByRole('button', { name: 'Release' })).toBeTruthy();
    expect(app.container.querySelector('.ncc-decision-pill')).toBeNull();
    app.rerender(view('Add rollback'));
    expect(screen.getByText('↺ Changes requested · Release · Add rollback')).toBeTruthy();
    expect(app.container.textContent).not.toContain('proposal_decision');
  });

  it('opens group proposals across the chat stage and restores the settings drawer', () => {
    const proposal = { title: 'Release plan', summary: 'Review the next steps.' };
    const events = [
      event(
        'message.member',
        {
          text: '```newcc-proposal\n' + JSON.stringify(proposal) + '\n```',
        },
        1
      ),
    ];
    const css = readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8');
    const { container } = render(
      <>
        <style>{css}</style>
        <BotGroupConversationPane
          language="en"
          controller={controller({ events })}
          drawerTab="settings"
        />
      </>
    );
    const drawer = screen.getByRole('complementary', { name: 'Group settings' });
    fireEvent.click(screen.getByRole('button', { name: 'Review proposal: Release plan' }));
    const stage = screen.getByRole('region', { name: 'Release plan' });
    expect(stage.closest('.bot-stage')?.getAttribute('data-stage-open')).toBe('true');
    expect(container.querySelector('.bot-group-message-orb .bot-orb--message')).toBeTruthy();
    expect(getComputedStyle(drawer).display).toBe('none');
    expect(getComputedStyle(container.querySelector('.bot-header')!).display).toBe('none');
    expect(getComputedStyle(container.querySelector('.bot-composer-area')!).position).toBe(
      'absolute'
    );
    expect(screen.getByPlaceholderText('Continue or refine "Release plan"…')).toBeTruthy();
    fireEvent.keyDown(stage, { key: 'Escape' });
    expect(container.querySelector('[data-bot-stage-canvas]')).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Group settings' })).toBe(drawer);
  });

  it('opens the badged group panel with Activity and Settings tabs', () => {
    const c = controller();
    const task = {
      id: 'group-work',
      botId: 'ada',
      groupId: room.room_id,
      status: 'running',
      title: 'Group work',
      prompt: 'Run this task',
      tier: 'long-running',
      backend: 'oriaCore',
      approvals: [],
    } as unknown as BotTaskRecord;
    const tasks = { tasks: [task], error: null } as BotTasksController;
    const view = render(
      <BotGroupConversationPane language="en" controller={c} tasksController={tasks} />
    );
    const inbox = screen.getByRole('button', { name: 'Group panel' });
    expect(inbox.querySelector('[data-bot-task-badge]')?.textContent).toBe('1');
    fireEvent.click(inbox);
    expect(document.querySelector('.bot-conversation')?.getAttribute('data-drawer-open')).toBe(
      'true'
    );
    fireEvent.click(inbox);
    expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
    expect(document.querySelector('.bot-conversation')?.getAttribute('data-drawer-open')).toBe(
      'false'
    );
    fireEvent.click(inbox);
    const panel = screen.getByRole('complementary', { name: 'Activity' });
    expect(panel.querySelector('.bot-drawer-scroll')).toBeTruthy();
    expect(within(panel).getByText('Group work')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('tab', { name: 'Settings' }));
    expect(screen.getByRole('complementary', { name: 'Group settings' })).toBe(panel);
    expect(screen.getByRole('textbox', { name: 'Group name' })).toBeTruthy();
    expect(document.querySelector('.bot-conversation')?.getAttribute('data-drawer-open')).toBe(
      'true'
    );
    view.rerender(
      <BotGroupConversationPane
        language="en"
        controller={c}
        tasksController={{ ...tasks, tasks: [{ ...task, status: 'completed' }] }}
      />
    );
    expect(inbox.querySelector('[data-bot-task-badge]')).toBeNull();
  });

  it('keeps Gateway and expansion available while a group is loading', () => {
    const expand = vi.fn();
    render(
      <BotGroupConversationPane
        language="en"
        controller={controller({ activeGroup: null, loading: true })}
        sidebarCollapsed
        onExpandSidebar={expand}
      />
    );
    const header = document.querySelector<HTMLElement>('.bot-header')!;
    expect(within(header).getByRole('button', { name: /Oria Core gateway/ })).toBeTruthy();
    fireEvent.click(within(header).getByRole('button', { name: 'Expand sidebar' }));
    expect(expand).toHaveBeenCalledOnce();
  });

  it('waits for the initial shared context before allowing edits that could overwrite it', () => {
    const c = controller({ state: null, loading: true });
    const view = render(<BotGroupInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    const save = screen.getByRole('button', { name: 'Save context' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect((screen.getByRole('combobox', { name: 'Routing' }) as HTMLSelectElement).disabled).toBe(
      true
    );
    expect(
      (screen.getByRole('textbox', { name: 'Shared purpose' }) as HTMLTextAreaElement).disabled
    ).toBe(true);
    expect(screen.queryByRole('textbox', { name: 'Shared notes' })).toBeNull();
    fireEvent.submit(save.closest('form')!);
    expect(c.updateContext).not.toHaveBeenCalled();
    view.rerender(
      <BotGroupInfoDrawer
        language="en"
        controller={controller({ updateContext: c.updateContext })}
        onClose={vi.fn()}
      />
    );
    expect(
      (screen.getByRole('textbox', { name: 'Shared purpose' }) as HTMLTextAreaElement).value
    ).toBe('Build');
    expect(
      (screen.getByRole('button', { name: 'Save context' }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it('only marks the current lead draft saved after its own context request succeeds', async () => {
    let finish!: (value: boolean) => void;
    const updateContext = vi
      .fn<BotGroupsController['updateContext']>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValue(true);
    const c = controller({ updateContext });
    render(<BotGroupInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    const lead = screen.getByRole('combobox', { name: 'Lead member' }) as HTMLSelectElement;
    fireEvent.change(lead, { target: { value: 'linus' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save context' }));
    expect(updateContext).toHaveBeenCalledWith(
      expect.objectContaining({ lead_member_id: 'linus' })
    );
    fireEvent.change(lead, { target: { value: 'ada' } });
    await act(async () => finish(true));
    expect(lead.value).toBe('ada');
    expect(screen.queryByText('Saved')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save context' }));
    await screen.findByText('Saved');
    expect(updateContext).toHaveBeenLastCalledWith(
      expect.objectContaining({ lead_member_id: 'ada' })
    );
  });

  it('gives group mentions the first Escape, then closes the drawer without losing the draft', () => {
    render(<BotGroupConversationPane language="en" controller={controller()} />);
    const toggle = screen.getByRole('button', { name: 'Group panel' });
    fireEvent.click(toggle);
    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'Ask @li', selectionStart: 7 } });
    expect(screen.getByRole('option', { name: /Linus/ })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('option', { name: /Linus/ })).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('Ask @li');
    fireEvent.click(toggle);
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
    expect(document.activeElement).toBe(toggle);
  });

  it('inserts a matching mention before sending and keeps failed drafts', async () => {
    const c = controller({ sendMessage: vi.fn(async () => false) });
    render(<BotGroupConversationPane language="en" controller={c} />);
    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Ask @li', selectionStart: 7 } });
    expect(screen.getByRole('option', { name: /Linus/ })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('Ask @linus ');
    expect(c.sendMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(c.sendMessage).toHaveBeenCalledWith('Ask @linus'));
    expect(input.value).toBe('Ask @linus ');
  });

  it.each([
    ['智多星', 'click'],
    ['智', 'keyboard'],
    ['strategy-bot', 'click'],
    ['STRA', 'keyboard'],
  ])(
    'finds a Chinese-named bot by @%s and inserts its canonical handle via %s',
    (query, method) => {
      const bilingualRoom: BotGroupRoom = {
        ...room,
        room_id: `room-mention-${query}`,
        members: groupCandidates([
          {
            id: 'strategy-bot',
            profile: 'strategy-bot',
            displayName: '智多星',
            subtitle: '',
            updatedAt: null,
            running: false,
            linkedSessionCount: 0,
            linkedRoutineCount: 0,
            kind: 'direct',
          },
        ]),
      };
      const c = controller({
        groups: [bilingualRoom],
        activeGroupId: bilingualRoom.room_id,
        activeGroup: bilingualRoom,
      });
      render(<BotGroupConversationPane language="en" controller={c} />);
      const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
      const draft = `Ask @${query}`;
      fireEvent.change(input, {
        target: { value: draft, selectionStart: draft.length, selectionEnd: draft.length },
      });

      const choice = screen.getByRole('option', { name: /^智多星\s*@strategy-bot$/ });
      expect(screen.getAllByRole('option')).toHaveLength(1);
      if (method === 'click') fireEvent.click(choice);
      else fireEvent.keyDown(input, { key: 'Enter' });

      expect(input.value).toBe('Ask @strategy-bot ');
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(c.sendMessage).not.toHaveBeenCalled();
    }
  );

  it('does not submit during IME composition and prevents repeated in-flight submissions', async () => {
    let finish!: (value: boolean) => void;
    const c = controller({
      sendMessage: vi.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      ),
    });
    render(<BotGroupConversationPane language="en" controller={c} />);
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'hello' } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(c.sendMessage).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(c.sendMessage).toHaveBeenCalledTimes(1);
    finish(true);
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));
  });

  it('renders assignment handles and only valid gateway-offered exact-attempt controls', async () => {
    const c = controller();
    c.events = [
      event('message.user', { text: 'Build it', thread_id: 'thread' }, 1),
      event('room.assignment', { lead_member_id: 'ada', member_ids: ['linus', 'former'] }, 2),
      event(
        'message.member',
        { text: '**Done**', thread_id: 'thread', member_id: 'linus' },
        3,
        'linus'
      ),
    ];
    c.state!.driver_status!.pending_actions = [
      {
        kind: 'approval',
        task_id: 'task1',
        member_id: 'ada',
        execution_generation: 2,
        request_id: 'request1',
        approval: { prompt: 'Run command?' },
      },
      { kind: 'retry', task_id: 'task2', member_id: 'linus', execution_generation: 3 },
      { kind: 'discard', task_id: 'task3', member_id: 'ada', execution_generation: 4 },
      { kind: 'approval', task_id: 'bad', member_id: 'ada', execution_generation: 1 },
      { kind: 'discard', task_id: 'bad-generation', member_id: 'ada', execution_generation: 0 },
    ];
    render(<BotGroupConversationPane language="en" controller={c} />);
    const log = within(screen.getByRole('log'));
    const strip = log.getByText('assigns to').closest('[data-bot-group-assignment]')!;
    expect(strip.textContent).toMatch(/@ada.*assigns.*@linus, @former/);
    const avatars = strip.querySelectorAll<HTMLElement>('[data-bot-group-handoff-avatar]');
    expect([...avatars].map((avatar) => avatar.parentElement?.textContent?.trim())).toEqual([
      '@ada',
      '@linus',
      '@former',
    ]);
    for (const avatar of avatars) {
      expect(avatar.style.width).toBe('16px');
      expect(avatar.style.height).toBe('16px');
      expect(avatar.style.borderRadius).toBe('50%');
      expect(avatar.getAttribute('aria-hidden')).toBe('true');
      expect(avatar.querySelector('.bot-orb--mini')).toBeTruthy();
    }
    expect(log.getByText('Done').tagName).toBe('STRONG');
    expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Discard' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await waitFor(() =>
      expect(c.approveTask).toHaveBeenCalledWith(
        {
          room_id: 'room-a',
          member_id: 'ada',
          task_id: 'task1',
          execution_generation: 2,
          request_id: 'request1',
        },
        'once'
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(c.retryTask).toHaveBeenCalledWith({
        room_id: 'room-a',
        member_id: 'linus',
        task_id: 'task2',
        execution_generation: 3,
      })
    );
  });

  it('dispatches one lead summary after the hosted discussion settles and keeps control text out of chat', async () => {
    const events: BotGroupEvent[] = [];
    const sendGroupMessage = vi.fn(async (input: PublicOriaCoreGroupSendInput) => {
      const seq = events.length + 1;
      const source = {
        ...event(
          'message.user',
          { text: input.payload.text, thread_id: input.payload.thread_id },
          seq
        ),
        event_id: `user:${seq}`,
        actor: { kind: 'user', id: 'desktop' },
        authority_epoch: 1,
      };
      const closing = seq > 1;
      const member_id = closing ? 'ada' : 'linus';
      const coordinates = {
        thread_id: input.payload.thread_id,
        discussion_event_id: source.event_id,
        member_id,
      };
      const reply = event(
        'message.member',
        { ...coordinates, text: closing ? 'Cedar suits the studio.' : 'I suggest Cedar.' },
        seq + 1,
        member_id
      );
      events.push(
        source,
        reply,
        event(
          'turn.settled',
          { ...coordinates, message_event_id: reply.event_id, passed: false },
          seq + 2,
          member_id
        ),
        {
          ...event('room.activity', { ...coordinates, status: 'settled' }, seq + 3),
          actor: { kind: 'gateway', id: 'gateway' },
        }
      );
      return { event: source, accepted: true, driver_started: true };
    });
    vi.stubGlobal('electronAPI', {
      oriaCoreRuntime: {
        listGroups: vi.fn(async () => ({ rooms: [room] })),
        getGroupState: vi.fn(async () => ({
          ...controller().state,
          room: { ...room, latest_seq: events.length },
        })),
        getGroupLog: vi.fn(async ({ since_seq }: { since_seq: number }) => ({
          events: events.filter((entry) => entry.seq > since_seq),
          cursor: events.length,
          latest_seq: events.length,
          has_more: false,
        })),
        sendGroupMessage,
      },
    });
    try {
      const { result, unmount } = renderHook(() => useBotGroups());
      await waitFor(() => expect(result.current.available).toBe(true));
      act(() => result.current.selectGroup(room.room_id));
      await waitFor(() => expect(result.current.state?.context?.lead_member_id).toBe('ada'));
      await act(async () => {
        expect(await result.current.sendMessage('Brainstorm product names')).toBe(true);
      });
      await waitFor(() => expect(result.current.events).toHaveLength(8));
      await act(() => result.current.refresh());
      expect(sendGroupMessage).toHaveBeenCalledTimes(2);
      const [request, summary] = sendGroupMessage.mock.calls.map(([input]) => input);
      expect(request.payload.text).toContain('one concise perspective');
      expect(summary.event_id).toBe('oria-supervisor:user:1');
      expect(summary.payload.text).toContain('@ada Give one concise closing summary');
      expect(summary.payload.thread_id).toBe(request.payload.thread_id);
      const completed = result.current;
      unmount();
      render(<BotGroupConversationPane language="en" controller={completed} />);
      const transcript = within(screen.getByRole('log'));
      expect(transcript.getByText('Brainstorm product names')).toBeTruthy();
      expect(transcript.getByText('Cedar suits the studio.')).toBeTruthy();
      expect(transcript.queryByText(/Oria group supervisor/)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('filters inactive member activity, stops working rooms and dismisses the drawer', async () => {
    const c = controller();
    c.state!.driver_status!.working = true;
    c.state!.driver_status!.member_activity = [
      { member_id: 'ada', status: 'running', tool: 'terminal' },
      { member_id: 'linus', status: 'settled', tool: 'old-tool' },
    ];
    render(<BotGroupConversationPane language="en" controller={c} />);
    expect(screen.getByText('terminal')).toBeTruthy();
    expect(screen.queryByText('old-tool')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
    expect(c.stopRoom).toHaveBeenCalledTimes(1);
    const toggle = screen.getByRole('button', { name: 'Group activity' });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    fireEvent.keyDown(screen.getByRole('complementary', { name: 'Group settings' }), {
      key: 'Escape',
    });
    expect(screen.queryByRole('complementary', { name: 'Group settings' })).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Group activity');
  });

  it('keeps an unfinished send in its own room when switching conversations', async () => {
    let finish!: (value: boolean) => void;
    const first = controller({
      sendMessage: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          })
      ),
    });
    const other = controller({
      activeGroupId: 'other-room',
      activeGroup: { ...room, room_id: 'other-room' },
    });
    const view = render(<BotGroupConversationPane language="en" controller={first} />);
    const typeAndSend = (value: string) => {
      const field = screen.getByRole('textbox', { name: 'Message' });
      fireEvent.change(field, { target: { value } });
      fireEvent.keyDown(field, { key: 'Enter' });
    };
    typeAndSend('In the first room');
    expect(first.sendMessage).toHaveBeenCalledOnce();
    view.rerender(<BotGroupConversationPane language="en" controller={other} />);
    typeAndSend('Independent conversation');
    expect(other.sendMessage).toHaveBeenCalledWith('Independent conversation');
    await act(async () => finish(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows rejected send errors and preserves the unsent text', async () => {
    const c = controller({
      sendMessage: vi.fn(async () => {
        throw new Error('Offline');
      }),
    });
    render(<BotGroupConversationPane language="en" controller={c} />);
    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Unsent' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).toBe('Offline');
    expect(input.value).toBe('Unsent');
  });

  it('keeps completed exact-attempt controls disabled after another task action', async () => {
    const c = controller();
    c.state!.driver_status!.pending_actions = [
      { kind: 'retry', task_id: 'first', member_id: 'ada', execution_generation: 2 },
      { kind: 'discard', task_id: 'second', member_id: 'linus', execution_generation: 3 },
    ];
    render(<BotGroupConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(c.discardTask).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(
        true
      )
    );
  });

  it('keeps the reader at older events while polling and follows new rows after reaching the bottom', () => {
    const c = controller({ events: [event('message.user', { text: 'First' }, 1)] });
    const view = render(<BotGroupConversationPane language="en" controller={c} />);
    const log = screen.getByRole('log');
    Object.defineProperties(log, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 200 },
    });
    fireEvent.scroll(log, { target: { scrollTop: 0 } });
    view.rerender(
      <BotGroupConversationPane
        language="en"
        controller={{
          ...c,
          events: [...c.events, event('message.member', { text: 'Second', member_id: 'ada' }, 2)],
        }}
      />
    );
    expect(log.scrollTop).toBe(0);
    fireEvent.scroll(log, { target: { scrollTop: 800 } });
    view.rerender(
      <BotGroupConversationPane
        language="en"
        controller={{
          ...c,
          state: {
            ...c.state!,
            driver_status: { ...c.state!.driver_status!, member_activity: [] },
          },
          events: [...c.events, event('message.member', { text: 'Second', member_id: 'ada' }, 2)],
        }}
      />
    );
    expect(log.scrollTop).toBe(800);
    view.rerender(
      <BotGroupConversationPane
        language="en"
        controller={{
          ...c,
          events: [
            ...c.events,
            event('message.member', { text: 'Third', member_id: 'ada' }, 3),
            event('message.member', { text: 'Fourth', member_id: 'ada' }, 4),
          ],
        }}
      />
    );
    expect(log.scrollTop).toBe(log.scrollHeight);
  });

  it.each(['en', 'zh'] as const)(
    'expands group activity without a redundant message caption in %s',
    (language) => {
      const c = controller({
        events: [event('message.member', { text: 'A long group update', member_id: 'ada' }, 1)],
      });
      render(
        <BotGroupInfoDrawer language={language} controller={c} tab="tasks" onClose={vi.fn()} />
      );
      const activity = within(
        screen.getByRole('region', { name: language === 'zh' ? '近期活动' : 'Recent activity' })
      );
      expect(activity.queryByText(/Group message|群消息/)).toBeNull();
      expect(activity.queryByText('A long group update')).toBeNull();
      const row = activity
        .getAllByRole('button')
        .find((button) => button.hasAttribute('aria-expanded'))!;
      expect(row.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(row);
      expect(activity.getByText('A long group update')).toBeTruthy();
      expect(activity.queryByTitle('A long group update')).toBeNull();
      fireEvent.click(row);
      expect(activity.queryByText('A long group update')).toBeNull();
    }
  );

  it('keeps dirty drawer edits across polls and requires disband confirmation', async () => {
    const c = controller({ updateContext: vi.fn(async () => false) });
    const view = render(<BotGroupInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    const purpose = screen.getByRole('textbox', { name: 'Shared purpose' }) as HTMLTextAreaElement;
    fireEvent.change(purpose, { target: { value: 'Unsent purpose' } });
    const next = controller({
      ...c,
      state: { ...c.state!, context: { ...c.state!.context!, purpose: 'Polled purpose' } },
    });
    view.rerender(<BotGroupInfoDrawer language="en" controller={next} onClose={vi.fn()} />);
    expect(purpose.value).toBe('Unsent purpose');
    fireEvent.click(screen.getByRole('button', { name: 'Save context' }));
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0));
    expect(purpose.value).toBe('Unsent purpose');
    fireEvent.click(screen.getByRole('button', { name: 'Disband Group' }));
    expect(c.disbandRoom).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Confirm disband' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Disband Group' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm disband' }));
    });
    expect(c.disbandRoom).toHaveBeenCalledTimes(1);
  });
});

describe('group composer actions', () => {
  it('uses the same centered pill controls and expands the radius for multiline drafts', () => {
    const { container } = render(
      <>
        <style>{readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8')}</style>
        <BotGroupConversationPane
          language="en"
          controller={controller()}
          background={<div data-bot-nebula />}
        />
      </>
    );
    const header = container.querySelector('.bot-header')!;
    expect(container.querySelector('[data-bot-nebula]')?.parentElement).toBe(header.parentElement);
    expect(getComputedStyle(header).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    const input = screen.getByRole('textbox', { name: 'Message' });
    const composer = input.closest('.bot-composer')!;
    expect(getComputedStyle(composer).minHeight).toBe('46px');
    expect(getComputedStyle(composer).borderRadius).toBe('9999px');
    fireEvent.change(input, { target: { value: 'First line\nSecond line' } });
    expect(composer.getAttribute('data-multiline')).toBe('true');
    expect(getComputedStyle(composer).borderRadius).toBe('23px');
    fireEvent.change(input, { target: { value: '' } });
    expect(getComputedStyle(composer).borderRadius).toBe('9999px');
  });

  it('enables Send when a group draft is entered', () => {
    const c = controller();
    render(<BotGroupConversationPane language="en" controller={c} />);
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Keep this draft' } });
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(
      false
    );
    expect(input.value).toBe('Keep this draft');
    expect(c.sendMessage).not.toHaveBeenCalled();
  });

  it('appends microphone recognition without sending, then morphs to Send', async () => {
    useAppStore.setState({
      settings: {
        ...originalSettings,
        voiceDictationEnabled: true,
        voiceTranscriptionEndpoint: '',
      },
    });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        voiceInput: {
          start: vi.fn(async () => ({ ok: true, transcript: '  Spoken   group note  ' })),
        },
      },
    });
    const c = controller();
    render(<BotGroupConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    await waitFor(() => expect(input.value).toBe('Spoken group note'));
    expect(c.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(c.sendMessage).toHaveBeenCalledWith('Spoken group note'));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(
        true
      )
    );
  });

  it('discards dictation that resolves after switching rooms', async () => {
    useAppStore.setState({
      settings: {
        ...originalSettings,
        voiceDictationEnabled: true,
        voiceTranscriptionEndpoint: '',
      },
    });
    let resolve!: (value: { ok: boolean; transcript: string }) => void;
    const start = vi.fn(
      () =>
        new Promise<{ ok: boolean; transcript: string }>((done) => {
          resolve = done;
        })
    );
    const cancel = vi.fn(async () => {});
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { voiceInput: { start, cancel } },
    });
    const c = controller();
    const view = render(<BotGroupConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }));
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    view.rerender(
      <BotGroupConversationPane
        language="en"
        controller={controller({
          activeGroupId: 'other-room',
          activeGroup: { ...room, room_id: 'other-room' },
        })}
      />
    );
    await act(async () => resolve({ ok: true, transcript: 'Old room words' }));
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      ''
    );
    expect(cancel).toHaveBeenCalledOnce();
    expect(c.sendMessage).not.toHaveBeenCalled();
  });
});
