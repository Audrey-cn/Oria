import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkbenchWelcome } from '../../src/modules/oria-shell/components/WorkbenchWelcome';
import { prepareOriaCoreProjectDraft } from '../../src/modules/oria-shell/model/oriaCoreLogicalProjects';
import type { OriaCoreSessionView } from '../../src/modules/oria-shell/model/types';
import { useAppStore } from '../../src/stores/useAppStore';
import { MemorySettingsSection } from '../../src/widgets/settings-shell/ui/MemorySettingsSection';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';

const initialSettings = useAppStore.getState().settings;
const switchToBots = vi.fn();
const openMemory = vi.fn();
const selectPrompt = vi.fn();
const project = prepareOriaCoreProjectDraft('/repos/Atlas')!;
const yesterday = new Date();
yesterday.setDate(yesterday.getDate() - 1);
const session: OriaCoreSessionView = {
  sessionId: 'atlas-session',
  storedSessionId: 'atlas-stored',
  parentSessionId: null,
  title: 'Review the release notes',
  cwd: '/repos/Atlas',
  projectId: project.id,
  workspaceKind: 'project',
  profile: null,
  pinned: false,
  updatedAt: yesterday.toISOString(),
  semanticArchive: null,
};
const approval: BotTaskRecord = {
  id: 'overnight',
  botId: 'bot:default',
  title: 'Review the overnight build',
  prompt: 'Check the new build',
  tier: 'overnight',
  backend: 'oriaCore',
  status: 'awaiting_approval',
  approvals: [
    {
      id: 'approve-build',
      kind: 'write',
      summary: 'Save the build?',
      requestedAt: Date.now(),
      risk: 'normal',
    },
  ],
  budget: { maxDurationMs: 10000, checkpointIntervalMs: 1000 },
  tokenUsage: { input: 0, output: 0, total: 0 },
  createdAt: Date.now(),
  updatedAt: Date.now(),
  retryCount: 0,
  eventSeq: 1,
};

function spark(title: string, extra = {}) {
  return {
    id: title,
    qualityVersion: 1,
    insight: 'Review the two notes together.',
    linkedNodeIds: ['first', 'second'],
    title,
    createdAt: new Date().toISOString(),
    mode: 'light-model',
    actionPrompt: `Explore ${title}`,
    ...extra,
  };
}

function enableDream() {
  useAppStore.getState().updateSettings({
    autoDreamEnabled: true,
    dreamConsolidationMode: 'light-model',
  });
}

const props = {
  language: 'en' as const,
  hasDraft: false,
  modelConfigured: true,
  projects: [] as (typeof project)[],
  sessions: [] as OriaCoreSessionView[],
  sessionsReady: true,
  approvals: {},
  onOpenMemory: openMemory,
  onFillDraft: selectPrompt,
  onOpenBot: switchToBots,
  onOpenSession: vi.fn(),
  onOpenFolder: vi.fn(),
  onOpenModel: vi.fn(),
  onRespond: vi.fn(),
};
function home(extra: Partial<ComponentProps<typeof WorkbenchWelcome>> = {}) {
  return <WorkbenchWelcome {...props} {...extra} />;
}
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  useAppStore.getState().updateSettings({ autoDreamEnabled: false, dreamConsolidationMode: 'off' });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useAppStore.setState({ settings: initialSettings });
  vi.unstubAllGlobals();
});

describe('Workbench welcome', () => {
  it('shows verified memory independently of cached sessions and reconciles overlap on reconnect', async () => {
    enableDream();
    const history = Promise.withResolvers<unknown>();
    const prefetchHistoryWindow = vi.fn(() => history.promise);
    const getStatus = vi.fn(async () => ({ changedFiles: [], stagedFiles: [] }));
    const getDreamSnapshot = vi.fn(async () => ({
      sparks: [
        spark('未核验', { qualityVersion: undefined }),
        spark('单一来源', { linkedNodeIds: ['first', 'first'] }),
        spark('K234 排期与提醒'),
        spark('核对访谈样本', { createdAt: new Date(Date.now() - 1000).toISOString() }),
      ],
    }));
    vi.stubGlobal('electronAPI', {
      oriaCore: { prefetchHistoryWindow },
      gitPanel: { getStatus },
      memoryVault: { getDreamSnapshot },
    });
    const params = {
      language: 'zh' as const,
      projects: [project],
      sessions: [session, { ...session, sessionId: 'other', profile: 'other', title: 'Other' }],
      hasDraft: true,
    };
    const { rerender } = render(home({ ...params, sessionsReady: false }));
    await screen.findByText('K234 排期与提醒');
    expect(
      screen.queryByText(/正在读取灵感|未核验|单一来源|Review the release notes|Other/)
    ).toBeNull();
    expect(screen.getByText('K234 排期与提醒')).toBeVisible();
    expect(prefetchHistoryWindow).not.toHaveBeenCalled();
    expect(getStatus).not.toHaveBeenCalled();
    rerender(home({ ...params, sessionsReady: true }));
    expect(screen.getByText('K234 排期与提醒')).toBeVisible();
    await act(async () =>
      history.resolve({
        messages: [
          { role: 'user', content: '请审查排期' },
          { role: 'assistant', content: '记录不一致，K234=04-02，04-03=K234。' },
        ],
      })
    );
    expect(screen.getByText('K234 的日期是 04-02 还是 04-03？')).toBeVisible();
    expect(screen.queryByText('K234 排期与提醒')).toBeNull();
    expect(screen.getByText('核对访谈样本')).toBeVisible();
    expect(prefetchHistoryWindow).toHaveBeenCalledExactlyOnceWith({ sessionId: session.sessionId });
    expect(getDreamSnapshot).toHaveBeenCalledOnce();
    rerender(home({ ...params, sessionsReady: false }));
    expect(screen.queryByText(/正在读取灵感|04-02/)).toBeNull();
    expect(screen.getByText('K234 排期与提醒')).toBeVisible();
    expect(selectPrompt).not.toHaveBeenCalled();
  });
  it('stays completely silent when nightly inspirations have no verified discovery', async () => {
    enableDream();
    vi.stubGlobal('electronAPI', { memoryVault: { listSparks: async () => [] } });
    const { container } = render(
      home({ projects: [project], sessions: [session], sessionsReady: false })
    );
    await act(async () => {});
    expect(container.querySelector('.wb-night')).toBeNull();
    expect(
      screen.queryByText(/No new discoveries|Reading inspirations|Review the release notes/)
    ).toBeNull();
  });
  it.each(['getDreamSnapshot', 'listSparks'])(
    'bounds a stalled %s read and ignores late results after focus recovery',
    async (method) => {
      vi.useFakeTimers();
      enableDream();
      const stalled = Promise.withResolvers<unknown>();
      const response = (title: string) =>
        method === 'getDreamSnapshot' ? { sparks: [spark(title)] } : [spark(title)];
      const read = vi
        .fn()
        .mockReturnValueOnce(stalled.promise)
        .mockResolvedValue(response('Fresh'));
      const runDream = vi.fn();
      vi.stubGlobal('electronAPI', { memoryVault: { [method]: read, runDream } });
      render(home());
      expect(screen.queryByText('Fresh')).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(5000));
      await act(async () => {
        fireEvent.focus(window);
      });
      expect(screen.getByText('Fresh')).toBeVisible();
      await act(async () => stalled.resolve(response('Stale')));
      expect(screen.queryByText(/Stale|Could not read nightly inspirations/)).toBeNull();
      expect(screen.getByText('Fresh')).toBeVisible();
      expect(read).toHaveBeenCalledTimes(2);
      expect(runDream).not.toHaveBeenCalled();
    }
  );
  it('revokes an open inbox modal when its session loses catalog authority', () => {
    const params = {
      hasDraft: true,
      projects: [project],
      sessions: [session],
      prompts: {
        [session.sessionId]: {
          sessionId: session.sessionId,
          kind: 'clarify' as const,
          requestId: 'q-draft',
          payload: { question: 'Confirm release target?' },
        },
      },
    };
    const { rerender } = render(home(params));
    fireEvent.click(screen.getByRole('button', { name: 'Open inbox' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
    expect(screen.getByRole('button', { name: 'Discard draft and open' })).toBeVisible();
    rerender(home({ ...params, sessionsReady: false }));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(home(params));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(props.onOpenSession).not.toHaveBeenCalled();
  });
  it('keeps a settled idea through a stalled refresh and discards a superseded reply', async () => {
    vi.useFakeTimers();
    enableDream();
    const previous = Promise.withResolvers<unknown>();
    const stalled = Promise.withResolvers<unknown>();
    const getDreamSnapshot = vi
      .fn()
      .mockResolvedValueOnce({ sparks: [spark('Current')] })
      .mockReturnValueOnce(previous.promise)
      .mockReturnValueOnce(stalled.promise)
      .mockResolvedValue({ sparks: [spark('Updated')] });
    vi.stubGlobal('electronAPI', { memoryVault: { getDreamSnapshot } });
    render(home({ sessions: [session], sessionsReady: false }));
    await act(async () => {});
    const heading = screen.getByText('Current');
    fireEvent.focus(window);
    fireEvent.focus(window);
    await act(async () => previous.resolve({ sparks: [spark('Obsolete')] }));
    expect(screen.queryByText(/Obsolete|Reading inspirations/)).toBeNull();
    expect(heading).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByText('Could not read nightly inspirations')).toBeVisible();
    expect(heading).toBeVisible();
    await act(async () => stalled.resolve({ sparks: [spark('Late')] }));
    expect(screen.queryByText('Late')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    });
    expect(screen.getByText('Updated')).toBeVisible();
    expect(screen.queryByText(/Current|Could not read nightly inspirations/)).toBeNull();
  });
  it('waits for a window-owned session list even when the cached row has the same ID', async () => {
    const prefetchHistoryWindow = vi.fn(async () => ({
      messages: [{ role: 'user', content: '为什么切换账号会清空购物车？' }],
    }));
    const getStatus = vi.fn(async () => ({ changedFiles: [], stagedFiles: [] }));
    vi.stubGlobal('electronAPI', { oriaCore: { prefetchHistoryWindow }, gitPanel: { getStatus } });
    const params = { language: 'zh' as const, sessions: [session] };
    const { rerender } = render(home({ ...params, sessionsReady: false }));
    fireEvent.focus(window);
    expect(prefetchHistoryWindow).not.toHaveBeenCalled();
    expect(getStatus).not.toHaveBeenCalled();
    expect(screen.queryByText(session.title!)).toBeNull();
    rerender(home({ ...params, sessionsReady: true }));
    expect(await screen.findByText('为什么切换账号会清空购物车？')).toBeVisible();
    expect(prefetchHistoryWindow).toHaveBeenCalledExactlyOnceWith({ sessionId: session.sessionId });
    expect(getStatus).toHaveBeenCalledOnce();
    rerender(home({ ...params, sessionsReady: false }));
    fireEvent.focus(window);
    expect(screen.queryByText(/购物车/)).toBeNull();
    expect(prefetchHistoryWindow).toHaveBeenCalledOnce();
  });
  it('limits requests to the selected project, inserts only on click and suppresses duplicate or older unverified ideas', async () => {
    enableDream();
    const prefetchHistoryWindow = vi.fn(async () => ({
      messages: [
        { role: 'user', content: '请审查排期' },
        { role: 'assistant', content: '记录不一致，K234=04-02，04-03=K234。' },
      ],
    }));
    const getStatus = vi.fn(async () => ({
      changedFiles: [{ filePath: 'plan.md', status: 'modified' }],
      stagedFiles: [],
    }));
    const getDiff = vi.fn(async () => ({
      ok: true,
      diff: '--- a/plan.md\n+++ b/plan.md\n-有效期 5 天\n+有效期 8 天',
    }));
    const listSparks = vi.fn(async () => [
      spark('旧版未审核', { qualityVersion: undefined }),
      spark('K234 排期与提醒'),
      spark('单一来源', { linkedNodeIds: ['first', 'first'] }),
      spark('先试读目录再安排访谈', { createdAt: new Date(Date.now() - 1000).toISOString() }),
      spark('另一条灵感', { createdAt: new Date(Date.now() - 2000).toISOString() }),
    ]);
    vi.stubGlobal('electronAPI', {
      oriaCore: { prefetchHistoryWindow },
      gitPanel: { getStatus, getDiff },
      memoryVault: { listSparks },
    });
    const later = new Date().toISOString();
    render(
      home({
        language: 'zh',
        hasDraft: true,
        projects: [project],
        workspacePath: '/repos/Atlas',
        sessions: [
          session,
          { ...session, sessionId: 'other', cwd: '/repos/Other', updatedAt: later },
          { ...session, sessionId: 'another', profile: 'another', updatedAt: later },
          { ...session, sessionId: 'bot', source: 'tool', updatedAt: later },
        ],
      })
    );
    expect(await screen.findByText('K234 的日期是 04-02 还是 04-03？')).toBeVisible();
    expect(await screen.findByText('先试读目录再安排访谈')).toBeVisible();
    expect(screen.queryByText(/K234 排期|旧版未审核|单一来源|另一条灵感/)).toBeNull();
    expect(screen.getByText(/有效期从 5 天.*8 天/)).toBeVisible();
    expect(prefetchHistoryWindow).toHaveBeenCalledExactlyOnceWith({ sessionId: session.sessionId });
    expect(getStatus).toHaveBeenCalledExactlyOnceWith({
      sessionId: session.sessionId,
      includeRecent: true,
    });
    expect(selectPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /K234.*追加到下方输入框/ }));
    expect(selectPrompt).toHaveBeenCalledWith(expect.stringMatching(/只读.*K234/), {
      workspacePath: session.cwd,
      workspaceName: 'Atlas',
    });
  });
  it('does not surface an old response or an unrelated fallback after a project switch', async () => {
    let resolve!: (value: unknown) => void;
    const prefetchHistoryWindow = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          })
      )
      .mockResolvedValue({ messages: [{ role: 'user', content: '为什么切换账号会清空购物车？' }] });
    const getStatus = vi.fn().mockRejectedValue(new Error('no active workspace'));
    vi.stubGlobal('electronAPI', { oriaCore: { prefetchHistoryWindow }, gitPanel: { getStatus } });
    const params = {
      language: 'zh' as const,
      projects: [project],
      sessions: [session, { ...session, sessionId: 'other', cwd: '/repos/Other', title: 'Other' }],
    };
    const { rerender } = render(home({ ...params, workspacePath: session.cwd! }));
    expect(screen.queryByText(session.title!)).toBeNull();
    rerender(home({ ...params, workspacePath: '/repos/Other' }));
    expect(await screen.findByText('为什么切换账号会清空购物车？')).toBeVisible();
    await act(async () =>
      resolve({ messages: [{ role: 'user', content: '为什么页面显示蓝色背景？' }] })
    );
    expect(screen.queryByText(/蓝色背景/)).toBeNull();
    expect(screen.getByText('为什么切换账号会清空购物车？')).toBeVisible();
    rerender(home({ ...params, workspacePath: '/repos/Empty' }));
    expect(screen.queryByText(/购物车|Review the release notes|上次工作/)).toBeNull();
  });

  it('consumes the guide once and requests a return to chat when dismissed', () => {
    sessionStorage.setItem('oria:settings-guide', 'dream');
    const closeSettings = vi.fn();
    window.addEventListener('oria:close-settings', closeSettings, { once: true });
    try {
      const { unmount } = render(<MemorySettingsSection language="en" />);
      expect(sessionStorage.getItem('oria:settings-guide')).toBeNull();
      expect(
        screen.getByText('Choose a Nightly Dream mode and model — changes take effect immediately.')
      ).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Done, return to chat' }));
      expect(closeSettings).toHaveBeenCalledOnce();
      expect(screen.queryByRole('button', { name: 'Done, return to chat' })).toBeNull();
      unmount();
      render(<MemorySettingsSection language="en" />);
      expect(screen.queryByRole('button', { name: 'Done, return to chat' })).toBeNull();
    } finally {
      window.removeEventListener('oria:close-settings', closeSettings);
    }
  });

  it('offers offline folder selection on cold start before connecting the first model', async () => {
    const listSparks = vi.fn();
    vi.stubGlobal('electronAPI', { memoryVault: { listSparks } });
    const { container } = render(home({ modelConfigured: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose a work folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect model' }));
    expect(props.onOpenFolder).toHaveBeenCalledOnce();
    expect(props.onOpenModel).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'See a local example' })).toBeVisible();
    expect(listSparks).not.toHaveBeenCalled();
    expect(container.querySelector('.wb-night')).toBeNull();
  });
  it('provides a real draft example on cold start and hides folder starter once projects or workspace exist', () => {
    const { rerender } = render(home());
    expect(screen.queryByRole('button', { name: 'See a local example' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose a work folder' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    expect(selectPrompt).toHaveBeenCalledWith(expect.stringContaining('notes into a to-do list'));

    rerender(home({ projects: [project] }));
    expect(screen.queryByRole('button', { name: 'Choose a work folder' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Fill draft' })).toBeNull();

    rerender(home({ projects: [], workspacePath: '/repos/Atlas' }));
    expect(screen.queryByRole('button', { name: 'Choose a work folder' })).toBeNull();
  });
  it('does not mix the last normal conversation into the unified inbox', () => {
    render(home({ projects: [project], sessions: [session] }));
    expect(screen.queryByText(session.title!)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open inbox' })).toBeNull();
    expect(props.onOpenSession).not.toHaveBeenCalled();
  });
  it('consolidates pending tasks and deliveries into one inbox entry card and floating master-detail modal', async () => {
    enableDream();
    const delivery: BotTaskRecord = {
      ...approval,
      id: 'delivery-2',
      title: 'Receive notes',
      cwd: '/repos/Atlas',
      status: 'completed',
      approvals: [],
      updatedAt: Date.now() + 100,
      delivery: {
        summary: 'Here are your notes.',
        artifacts: ['notes.md'],
        durationMs: 2,
        tokenUsage: approval.tokenUsage,
        deliveredAt: Date.now(),
        acknowledgedAt: null,
        pendingApprovals: [],
      },
    };
    const resolveApproval = vi.fn();
    const acknowledge = vi.fn(async (id: string) => ({
      ...delivery,
      id,
      delivery: { ...delivery.delivery!, acknowledgedAt: Date.now() },
    }));
    vi.stubGlobal('electronAPI', {
      botTaskLedger: { list: async () => [delivery, approval], resolveApproval, acknowledge },
      memoryVault: { listSparks: async () => [spark('Trace sources')] },
    });
    const { container } = render(home({ projects: [project], sessions: [session] }));
    await screen.findByText(approval.title);
    // Single entry card previews highest-priority item and hides nightly sparks while inbox is active.
    expect(container.querySelectorAll('[data-welcome-entry]')).toHaveLength(1);
    expect(screen.getByText('Inbox · 2 items')).toBeVisible();
    expect(container.querySelector('.wb-welcome-more')).toBeNull();
    expect(screen.queryByText('Trace sources')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open inbox' }));
    const modal = screen.getByRole('dialog');
    expect(within(modal).getByRole('tab', { name: /All.*2/ })).toBeVisible();
    expect(within(modal).getByText('Save the build?')).toBeVisible();
    expect(modal.querySelector('details')).toBeNull();
    expect(resolveApproval).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();

    // Switch to the delivery item in the left rail and verify "Continue in chat" auto-acknowledges & binds workspace.
    fireEvent.click(within(modal).getByRole('option', { name: /Receive notes/ }));
    expect(within(modal).getByText('notes.md')).toBeVisible();
    await act(async () => {
      fireEvent.click(within(modal).getByRole('button', { name: 'Continue in chat' }));
    });
    expect(acknowledge).toHaveBeenCalledExactlyOnceWith('delivery-2');
    expect(selectPrompt).toHaveBeenCalledWith(
      expect.stringContaining('notes.md'),
      expect.objectContaining({ workspacePath: '/repos/Atlas', workspaceName: 'Atlas' })
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    // Re-open remaining single approval item and verify native "Approve once" resolves directly.
    fireEvent.click(screen.getByRole('button', { name: 'Open inbox' }));
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Approve once' })
      );
    });
    expect(resolveApproval).toHaveBeenCalledExactlyOnceWith(
      'overnight',
      'approve-build',
      'approved',
      undefined
    );
  });
  it('renders single-column adaptive modal for 1 item and supports bulk acknowledge for pure deliveries only', async () => {
    const deliveryA: BotTaskRecord = {
      ...approval,
      id: 'deliv-a',
      title: 'Brief A',
      tier: 'interactive',
      status: 'completed',
      approvals: [],
      delivery: {
        summary: 'Summary A',
        artifacts: ['a.md'],
        durationMs: 2,
        tokenUsage: approval.tokenUsage,
        deliveredAt: Date.now() - 1_000,
        acknowledgedAt: null,
        pendingApprovals: [],
      },
    };
    const deliveryB: BotTaskRecord = {
      ...deliveryA,
      id: 'deliv-b',
      title: 'Brief B',
      delivery: { ...deliveryA.delivery!, summary: 'Summary B', deliveredAt: Date.now() },
    };
    const acknowledged = new Set<string>();
    const acknowledge = vi.fn(async (id: string) => {
      acknowledged.add(id);
      const base = id === 'deliv-a' ? deliveryA : deliveryB;
      return { ...base, eventSeq: 5, delivery: { ...base.delivery!, acknowledgedAt: Date.now() } };
    });
    vi.stubGlobal('electronAPI', {
      botTaskLedger: { list: async () => [approval, deliveryA, deliveryB], acknowledge },
    });
    render(home());
    await screen.findByText(approval.title);
    fireEvent.click(screen.getByRole('button', { name: 'Open inbox' }));
    const modal = screen.getByRole('dialog');
    await act(async () => {
      fireEvent.click(within(modal).getByRole('button', { name: 'Acknowledge all' }));
    });
    expect(acknowledged).toEqual(new Set(['deliv-a', 'deliv-b']));
    // Only the blocking approval remains -> modal smoothly narrows to single-column with no filter tabs!
    expect(modal).toHaveClass('wb-inbox-modal--single');
    expect(within(modal).queryByRole('tablist')).toBeNull();
  });
  it('opens a buffered clarification inside the single-item inbox and jumps to the owning session', () => {
    const earlier = {
      ...session,
      sessionId: 'older',
      title: 'Needs a date',
      updatedAt: new Date(0).toISOString(),
    };
    render(
      home({
        projects: [project],
        sessions: [session, earlier],
        prompts: { older: { sessionId: 'older', kind: 'clarify', requestId: 'q1', payload: {} } },
      })
    );
    expect(screen.getByRole('heading', { name: 'Needs a date' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open inbox' }));
    const modal = screen.getByRole('dialog');
    expect(modal).toHaveClass('wb-inbox-modal--single');
    fireEvent.click(within(modal).getByRole('button', { name: 'Open conversation' }));
    expect(props.onOpenSession).toHaveBeenCalledWith('older');
  });
  it('keeps the cached idea alongside a source-specific error when refreshing fails', async () => {
    enableDream();
    const listSparks = vi
      .fn()
      .mockResolvedValueOnce([spark('Review signatures')])
      .mockRejectedValue(new Error('Offline'));
    vi.stubGlobal('electronAPI', { memoryVault: { listSparks } });
    render(home());
    await screen.findByRole('heading', { name: 'Review signatures' });
    fireEvent.focus(window);
    await screen.findByText('Could not read nightly inspirations');
    expect(screen.getByRole('heading', { name: 'Review signatures' })).toBeVisible();
  });
  it('opens a live workbench approval by its session and approval ID', async () => {
    const record = {
      approvalId: 'approve-1',
      sessionId: session.sessionId,
      command: 'export',
      description: 'Export the updated notes?',
      choices: ['once' as const],
      createdAt: Date.now(),
      expiresAt: Date.now() / 1000 + 60,
      status: 'pending' as const,
    };
    const approvals = { [session.sessionId]: { [record.approvalId]: record } };
    render(home({ approvals, projects: [project], sessions: [session] }));
    fireEvent.click(screen.getByRole('button', { name: 'Open inbox' }));
    expect(
      screen.getByRole('dialog').querySelector('[data-oria-core-approval-card]')
    ).toHaveAttribute('data-oria-core-approval-card', record.approvalId);
    expect(props.onRespond).not.toHaveBeenCalled();
  });
  it('previews a fresh idea without drafting until the explicit append action', async () => {
    enableDream();
    vi.stubGlobal('electronAPI', {
      memoryVault: {
        list: async () => ({
          notes: [
            { id: 'n1', title: 'Release checklist', body: 'Verify signed installer.' },
            { id: 'n2', title: 'Signing note', body: 'Read the checksum.' },
            { id: 'other', title: 'Private note', body: 'Unrelated content.' },
          ],
        }),
        listSparks: async () => [
          spark('Old', { createdAt: new Date(Date.now() - 25 * 3600000).toISOString() }),
          spark('Dismissed', { dismissed: true }),
          spark('Check sources', {
            insight: 'Two notes mention the release.',
            linkedNodeIds: ['n1', 'n2'],
            projectId: project.id,
          }),
        ],
      },
    });
    render(home({ hasDraft: true, projects: [project] }));
    expect(await screen.findByRole('heading', { name: 'Check sources' })).toBeVisible();
    expect(screen.queryByText('Release checklist')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '2 linked notes' }));
    expect(await screen.findByText('Release checklist')).toBeVisible();
    expect(screen.getByText('Signing note')).toBeVisible();
    expect(screen.queryByText('Private note')).toBeNull();
    expect(screen.getByText('Draft preview')).toBeVisible();
    expect(screen.getByText('Two notes mention the release.')).toBeVisible();
    expect(screen.getByText('2 linked notes')).toBeVisible();
    expect(screen.queryByText(/Old|Dismissed/)).toBeNull();
    expect(selectPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Append to current draft' }));
    expect(selectPrompt).toHaveBeenCalledWith(
      'Explore Check sources',
      expect.objectContaining({ projectId: project.id })
    );
  });
  it('updates the open welcome page after background Dream without polling or sending', async () => {
    enableDream();
    let notify!: () => void;
    const unsubscribe = vi.fn();
    const runDream = vi.fn();
    const getDreamSnapshot = vi
      .fn()
      .mockResolvedValueOnce({
        sparks: [],
        lastRun: {
          ranAt: new Date().toISOString(),
          outcome: 'filtered',
          scannedNotes: 7,
          candidatePairs: 2,
          proposals: 1,
        },
      })
      .mockResolvedValue({ sparks: [spark('Compare shipping manifests')] });
    vi.stubGlobal('electronAPI', {
      memoryVault: {
        getDreamSnapshot,
        runDream,
        onDreamChanged: (listener: () => void) => {
          notify = listener;
          return unsubscribe;
        },
      },
    });
    const { container, unmount } = render(home({ language: 'zh' }));
    await act(async () => {});
    expect(container.querySelector('.wb-night')).toBeNull();
    await act(async () => notify());
    expect(
      await screen.findByRole('heading', { name: 'Compare shipping manifests' })
    ).toBeVisible();
    expect(getDreamSnapshot).toHaveBeenCalledTimes(2);
    expect(selectPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '把请求填入下方输入框' }));
    expect(selectPrompt).toHaveBeenCalledWith(
      'Explore Compare shipping manifests',
      expect.anything()
    );
    fireEvent.click(screen.getByRole('button', { name: '记忆设置' }));
    expect(openMemory).toHaveBeenCalledOnce();
    expect(runDream).not.toHaveBeenCalled();
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
  it('hides an overlapping spark silently when the suggestion above already covers it', async () => {
    enableDream();
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        prefetchHistoryWindow: async () => ({
          messages: [
            { role: 'user', content: '请审查排期' },
            { role: 'assistant', content: '记录不一致，K234=04-02，04-03=K234。' },
          ],
        }),
      },
      memoryVault: { listSparks: async () => [spark('K234 排期与提醒')] },
    });
    const { container } = render(
      home({ language: 'zh', projects: [project], sessions: [session] })
    );
    expect(await screen.findByText('K234 的日期是 04-02 还是 04-03？')).toBeVisible();
    expect(screen.queryByText('K234 排期与提醒')).toBeNull();
    expect(container.querySelector('.wb-night')).toBeNull();
  });
});
