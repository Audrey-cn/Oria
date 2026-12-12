import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotArtifactCards } from '../../src/modules/bot-shell/components/BotArtifactCards';
import { BotMarkdown } from '../../src/modules/bot-shell/components/BotMarkdown';
import { BotConversationPane } from '../../src/modules/bot-shell/components/BotConversationPane';
import { BotGroupConversationPane } from '../../src/modules/bot-shell/components/BotGroupConversationPane';
import { BotGroupInfoDrawer } from '../../src/modules/bot-shell/components/BotGroupInfoDrawer';
import { BotProposalInbox } from '../../src/modules/bot-shell/components/BotProposalInbox';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotGroupsController } from '../../src/modules/bot-shell/hooks/useBotGroups';

const proposal = {
  title: 'Build the prototype',
  kind: 'plan',
  content: '# Architecture',
  authorBot: 'writer',
};
const fence = (value: typeof proposal & { id?: string; artifactPath?: string } = proposal) =>
  '```newcc-proposal\n' + JSON.stringify(value) + '\n```';
const item = {
  ...proposal,
  id: 'existing-plan',
  sessionId: 'writer-session',
  status: 'pending',
  createdAt: 'now',
  updatedAt: 'now',
};
function direct(patch: Partial<BotShellController> = {}): BotShellController {
  return {
    selectedBot: { id: 'profile:writer', profile: 'writer', displayName: 'Writer', kind: 'direct' },
    activeSessionId: 'bot-session',
    loading: false,
    running: false,
    info: {},
    drawerTab: null,
    thread: {
      messages: [{ id: 'm1', role: 'assistant', text: fence() }],
      draft: '',
      loaded: true,
      loading: false,
    },
    allCards: [],
    sendPrompt: vi.fn(async () => true),
    ...patch,
  } as unknown as BotShellController;
}
function group(): BotGroupsController {
  const room = {
    room_id: 'room',
    name: 'Studio',
    members: [{ member_id: 'writer', profile: 'writer', display_name: 'Writer' }],
  };
  return {
    activeGroupId: 'room',
    activeGroup: room,
    loading: false,
    creating: false,
    sending: false,
    busy: false,
    state: {
      room,
      context: { routing: 'lead' },
      driver_status: { working: false, pending_actions: [] },
    },
    events: [
      {
        room_id: 'room',
        event_id: 'e1',
        kind: 'message.member',
        created_at: 1,
        actor: { id: 'writer' },
        payload: { text: fence(), member_id: 'writer' },
      },
    ],
    sendMessage: vi.fn(async () => true),
  } as unknown as BotGroupsController;
}
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Bot proposal integration', () => {
  it('shows one preview for mixed workspace-relative and absolute paths', async () => {
    const { container } = await act(async () =>
      render(
        <BotArtifactCards
          language="en"
          workspace="/workspace"
          paths={['./reports/dashboard.html', '/workspace/reports/dashboard.html']}
          previewPaths={['reports\\dashboard.html', '/workspace/reports/dashboard.html/']}
        />
      )
    );
    expect(container.querySelectorAll('[data-preview-card]')).toHaveLength(1);
    expect(container.querySelector('[data-bot-artifacts]')?.getAttribute('data-multi')).toBe(
      'false'
    );
  });

  it('only upgrades valid explicitly closed assistant proposal fences', () => {
    const callback = vi.fn();
    const view = render(<BotMarkdown text={fence()} allowProposals onSubmitDecision={callback} />);
    expect(screen.getByRole('button', { name: 'Proceed' })).toBeTruthy();
    view.rerender(
      <BotMarkdown text={fence().slice(0, -3)} allowProposals onSubmitDecision={callback} />
    );
    expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
    view.rerender(
      <BotMarkdown
        text={'```newcc-proposal\n{"title":\n```'}
        allowProposals
        onSubmitDecision={callback}
      />
    );
    expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
    view.rerender(<BotMarkdown text={fence()} onSubmitDecision={callback} />);
    expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
  });

  it('sends a single-chat decision using its real controller and disables cards during streaming', async () => {
    const c = direct();
    const view = render(<BotConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
    await waitFor(() => expect(c.sendPrompt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(c.sendPrompt).mock.calls[0][0]).toContain('proposal_decision');
    view.rerender(
      <BotConversationPane
        language="en"
        controller={direct({
          thread: {
            ...c.thread,
            messages: [],
            draft: fence({ ...proposal, title: 'Next prototype' }),
          },
          running: true,
        })}
      />
    );
    expect((screen.getByRole('button', { name: 'Proceed' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it('represents proposal and preview deliverables once across split assistant content and outputs', () => {
    const c = direct({ workspace: '/workspace' });
    c.thread.messages[0] = {
      ...c.thread.messages[0],
      text:
        '::preview /workspace/dashboard.html\n\n' +
        fence({ ...proposal, artifactPath: 'plan.md' }) +
        '\n\n::preview{file="/workspace/dashboard.html"}\n\n::preview plan.md',
      artifactPaths: ['/workspace/dashboard.html', '/workspace/plan.md'],
    };
    const { container } = render(<BotConversationPane language="en" controller={c} />);
    expect(
      screen.getByRole('button', { name: 'Review proposal: Build the prototype' })
    ).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'dashboard.html' })).toHaveLength(1);
    expect(container.querySelector('[data-bot-artifacts]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'plan.md' })).toBeNull();
  });

  it('keeps explicit previews in prose and unclaimed structured outputs in the turn result', async () => {
    const c = direct({ workspace: '/workspace' });
    c.thread.messages[0] = {
      ...c.thread.messages[0],
      text: [
        '::preview dashboard.html',
        '::preview report.md',
        'The last preview has its own context.',
        '::preview third.html',
      ].join('\n\n'),
      artifactPaths: ['/workspace/data.csv', '/workspace/appendix.md'],
    };
    const { container } = await act(async () =>
      render(<BotConversationPane language="en" controller={c} />)
    );
    const bubble = container.querySelector('article.bot-turn-bubble');
    const tail = container.querySelector('[data-bot-turn-tail]');
    expect(bubble?.textContent).toContain('The last preview has its own context.');
    expect(bubble?.querySelectorAll('button.bot-file-chip')).toHaveLength(3);
    expect(bubble?.nextElementSibling).toBe(tail);
    expect(tail?.querySelectorAll('[data-preview-card]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-preview-card], button.bot-file-chip')).toHaveLength(5);
  });

  it.each(['direct', 'group'])(
    'opens both targets when a %s inline filename also exists in another directory',
    async (surface) => {
      const openFilePath = vi.fn(async () => ({ ok: true }));
      vi.stubGlobal('electronAPI', { openFilePath });
      const text = '::preview guide.docx';
      const artifactPaths = ['/work/nested/guide.docx'];
      if (surface === 'direct') {
        const controller = direct({ workspace: '/work' });
        controller.thread.messages = [{ id: 'a', role: 'assistant', text, artifactPaths }];
        render(<BotConversationPane language="en" controller={controller} />);
      } else {
        const controller = group();
        controller.events[0].payload = {
          member_id: 'writer',
          cwd: '/work',
          session_id: 'bot-session',
          text,
          artifactPaths,
        };
        render(<BotGroupConversationPane language="en" controller={controller} />);
      }
      fireEvent.click(screen.getByRole('button', { name: 'guide.docx' }));
      fireEvent.click(screen.getByRole('button', { name: 'guide.docx /work/nested/guide.docx' }));
      await waitFor(() => expect(openFilePath).toHaveBeenCalledTimes(2));
      expect(openFilePath.mock.calls).toEqual([
        ['/work/guide.docx', 'bot-session'],
        ['/work/nested/guide.docx', 'bot-session'],
      ]);
    }
  );

  it('opens a structured-only direct delivery once, retaining a same-named change in another directory', async () => {
    const openFilePath = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { openFilePath });
    const c = direct({ workspace: '/workspace' });
    c.thread.messages = [
      {
        id: 'delivery',
        role: 'assistant',
        text: '',
        artifactPaths: ['out/report.docx'],
        toolSteps: [
          {
            id: 'write',
            name: 'write_file',
            status: 'complete',
            changes: [{ path: 'out/report.docx' }, { path: 'draft/report.docx' }],
          },
        ],
      },
    ];
    render(<BotConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'report.docx /workspace/out/report.docx' }));
    await waitFor(() =>
      expect(openFilePath).toHaveBeenCalledWith('/workspace/out/report.docx', 'bot-session')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Updated 1 file' }));
    expect(screen.getByRole('button', { name: 'draft/report.docx' })).toBeTruthy();
  });

  it('opens a structured-only archived delivery with the owning session and workspace', async () => {
    const openFilePath = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { openFilePath });
    const c = direct({
      workspace: '/current',
      archivedContexts: [
        {
          id: 'stored-archive',
          sessionId: 'owner',
          workspace: '/archive',
          messages: [
            { id: 'old', role: 'assistant', text: '', artifactPaths: ['out/report.docx'] },
          ],
        },
      ],
    });
    render(<BotConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'report.docx /archive/out/report.docx' }));
    await waitFor(() =>
      expect(openFilePath).toHaveBeenCalledWith('/archive/out/report.docx', 'owner')
    );
  });

  it('shows all four files of a native group delivery without requiring a text answer', () => {
    const c = group();
    c.events[0] = {
      ...c.events[0],
      payload: {
        member_id: 'writer',
        cwd: '/room',
        artifactPaths: ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf'],
      },
    };
    const { container } = render(<BotGroupConversationPane language="en" controller={c} />);
    expect(container.querySelectorAll('[data-bot-artifacts] .bot-artifact-main')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 4' }));
    expect(screen.getByRole('button', { name: 'd.pdf /room/d.pdf' })).toBeTruthy();
  });

  it('keeps a stage proposal actionable until a newer user message is sent', () => {
    const c = direct();
    const view = render(<BotConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Review proposal: Build the prototype' }));
    const proceed = screen.getByRole<HTMLButtonElement>('button', { name: 'Proceed' });
    const reply = { id: 'u', role: 'user' as const, text: 'Use the existing prototype.' };
    const update = (pending: boolean) =>
      view.rerender(
        <BotConversationPane
          language="en"
          controller={{
            ...c,
            thread: { ...c.thread, messages: [...c.thread.messages, { ...reply, pending }] },
          }}
        />
      );
    expect(proceed.disabled).toBe(false);
    update(true);
    expect(proceed.disabled).toBe(false);
    update(false);
    expect(proceed.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
    expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Review proposal: Build the prototype' })
    ).toBeTruthy();
  });

  it('sends group member decisions to the room while user proposal text stays inert', async () => {
    const c = group();
    const view = render(<BotGroupConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Review proposal: Build the prototype' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add comment: Architecture' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), {
      target: { value: 'Please improve the plan' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save comment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Review (1)' }));
    await waitFor(() => expect(c.sendMessage).toHaveBeenCalledTimes(1));
    expect(vi.mocked(c.sendMessage).mock.calls[0][0]).toContain('"decision": "rejected"');
    view.rerender(
      <BotGroupConversationPane
        language="en"
        controller={{ ...c, events: c.events.map((event) => ({ ...event, kind: 'message.user' })) }}
      />
    );
    expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
  });

  it('shows pending authored plan/deliverable records in Chief and decides the existing ID', async () => {
    const list = vi.fn(async () => [
      item,
      { ...item, id: 'memory', kind: 'memory' },
      { ...item, id: 'anonymous', authorBot: '' },
    ]);
    const record = vi.fn();
    const decide = vi.fn(async () => ({ ...item, status: 'approved' }));
    vi.stubGlobal('electronAPI', { proposalLedger: { list, record, decide } });
    const c = direct({
      selectedBot: { ...direct().selectedBot!, profile: null, id: 'default', displayName: 'Chief' },
      thread: { ...direct().thread, messages: [] },
    });
    render(<BotConversationPane language="en" controller={c} />);
    await screen.findByRole('region', { name: 'Proposals to review' });
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Proceed' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith('existing-plan', 'approved', expect.any(Object))
    );
    expect(c.sendPrompt).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
  });

  it('refreshes Chief on focus and deduplicates the same inline ledger proposal', async () => {
    const list = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([item]);
    vi.stubGlobal('electronAPI', { proposalLedger: { list } });
    const view = render(
      <BotProposalInbox
        language="en"
        sessionId="chief"
        inlineTexts={[]}
        onSubmitDecision={vi.fn()}
      />
    );
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    fireEvent(window, new Event('focus'));
    await screen.findByRole('region', { name: 'Proposals to review' });
    view.rerender(
      <BotProposalInbox
        language="en"
        sessionId="chief"
        inlineTexts={[fence({ ...proposal, id: 'existing-plan' })]}
        onSubmitDecision={vi.fn()}
      />
    );
    expect(screen.queryByRole('region', { name: 'Proposals to review' })).toBeNull();
  });

  it('ignores a late inbox response for a session that is no longer selected and tolerates missing IPC', async () => {
    let finish!: (items: unknown[]) => void;
    const list = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValue([]);
    vi.stubGlobal('electronAPI', { proposalLedger: { list } });
    const view = render(
      <BotProposalInbox language="en" sessionId="old" inlineTexts={[]} onSubmitDecision={vi.fn()} />
    );
    view.rerender(
      <BotProposalInbox language="en" sessionId="new" inlineTexts={[]} onSubmitDecision={vi.fn()} />
    );
    finish([item]);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('region')).toBeNull();
    vi.stubGlobal('electronAPI', {});
    view.rerender(
      <BotProposalInbox
        language="en"
        sessionId="missing"
        inlineTexts={[]}
        onSubmitDecision={vi.fn()}
      />
    );
    expect(screen.queryByRole('region')).toBeNull();
  });
  it('retains the direct approval receipt after resolveApproval removes the pending request', async () => {
    const approval = {
      id: 'approve-a',
      sessionId: 'bot-session',
      toolName: 'terminal',
      summary: 'npm run build',
      choices: ['once', 'deny'] as const,
    };
    const respondApproval = vi.fn(async () => ({
      resolved: 1,
      approvalId: approval.id,
      choice: 'once',
    }));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { respondApproval } });
    const c = direct({
      thread: { ...direct().thread, messages: [] },
      pendingApprovals: [approval as never],
    });
    const view = render(<BotConversationPane language="en" controller={c} />);
    c.resolveApproval = vi.fn(() =>
      view.rerender(
        <BotConversationPane language="en" controller={{ ...c, pendingApprovals: [] }} />
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await screen.findByText('Allowed once');
    expect(c.resolveApproval).toHaveBeenCalledWith('approve-a');
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    view.rerender(
      <BotConversationPane
        language="en"
        controller={{ ...c, activeSessionId: 'another', pendingApprovals: [] }}
      />
    );
    expect(screen.queryByText('Allowed once')).toBeNull();
    view.rerender(
      <BotConversationPane language="en" controller={{ ...c, pendingApprovals: [] }} />
    );
    expect(screen.getByText('Allowed once')).toBeTruthy();
    expect(respondApproval).toHaveBeenCalledTimes(1);
  });

  it('retains the group approval receipt after refreshed driver state drops its pending action', async () => {
    const c = group();
    c.events = [];
    c.approveTask = vi.fn(async () => true);
    c.state!.driver_status!.pending_actions = [
      {
        kind: 'approval',
        task_id: 'task',
        member_id: 'writer',
        execution_generation: 1,
        request_id: 'request',
        approval: { command: 'npm run build', choices: ['once', 'deny'] },
      },
    ];
    const view = render(<BotGroupConversationPane language="en" controller={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await screen.findByText('Allowed once');
    const settled = {
      ...c,
      state: { ...c.state!, driver_status: { ...c.state!.driver_status!, pending_actions: [] } },
    };
    view.rerender(<BotGroupConversationPane language="en" controller={settled} />);
    expect(screen.getByText('Allowed once')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(c.approveTask).toHaveBeenCalledTimes(1);
  });
  it('persists native group proposals in a stable room scope without inventing a preview session', async () => {
    const record = vi.fn(async (input) => ({ ...input, id: 'group-plan', status: 'pending' }));
    const decide = vi.fn(async () => ({ ...item, id: 'group-plan', status: 'approved' }));
    vi.stubGlobal('electronAPI', {
      proposalLedger: { record, decide, list: vi.fn(async () => []) },
    });
    const c = group();
    render(<BotGroupConversationPane language="en" controller={c} />);
    await waitFor(() =>
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'bot-group:room', title: proposal.title })
      )
    );
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Proceed' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
    await waitFor(() => expect(c.sendMessage).toHaveBeenCalledTimes(1));
  });

  it('keeps native session and workspace context when artifacts are opened from the group drawer', async () => {
    const openFilePath = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { openFilePath });
    const c = group();
    c.events = [
      {
        ...c.events[0],
        kind: 'tool.complete',
        payload: {
          session_id: 'native-writer-session',
          cwd: '/work',
          result: { writtenPaths: ['out/report.docx'] },
        },
      },
    ];
    render(<BotGroupInfoDrawer language="en" controller={c} tab="tasks" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'report.docx /work/out/report.docx' }));
    await waitFor(() =>
      expect(openFilePath).toHaveBeenCalledWith('/work/out/report.docx', 'native-writer-session')
    );
  });
});
