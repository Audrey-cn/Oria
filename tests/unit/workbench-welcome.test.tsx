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
  projects: [project],
  sessions: [],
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
        spark('核对访谈样本'),
      ],
    }));
    vi.stubGlobal('electronAPI', {
      oriaCore: { prefetchHistoryWindow },
      gitPanel: { getStatus },
      memoryVault: { getDreamSnapshot },
    });
    const params = {
      language: 'zh' as const,
      sessions: [session, { ...session, sessionId: 'other', profile: 'other', title: 'Other' }],
      hasDraft: true,
    };
    const { rerender } = render(home({ ...params, sessionsReady: false }));
    await act(async () => {});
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
  it('reports a settled empty vault even with a non-authoritative catalog', async () => {
    enableDream();
    vi.stubGlobal('electronAPI', { memoryVault: { listSparks: async () => [] } });
    render(home({ sessions: [session], sessionsReady: false }));
    await act(async () => {});
    expect(screen.getByText('No new discoveries')).toBeVisible();
    expect(screen.queryByText(/Reading inspirations|Review the release notes/)).toBeNull();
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
      expect(screen.getByText('Reading inspirations…')).toBeVisible();
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(screen.getByText('Could not read nightly inspirations')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Reload' })).toBeVisible();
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
  it('revokes an open discard-draft action when its session loses authority', () => {
    const params = { hasDraft: true, sessions: [session] };
    const { rerender } = render(home(params));
    fireEvent.click(screen.getByRole('button', { name: 'Resume conversation' }));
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
      spark('先试读目录再安排访谈'),
      spark('另一条灵感'),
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

  it('offers offline folder selection before connecting the first model', async () => {
    const listSparks = vi.fn();
    vi.stubGlobal('electronAPI', { memoryVault: { listSparks } });
    render(home({ modelConfigured: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose a work folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect model' }));
    expect(props.onOpenFolder).toHaveBeenCalledOnce();
    expect(props.onOpenModel).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'See a local example' })).toBeVisible();
    expect(listSparks).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Nightly inspirations.*two notes/ })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.queryByRole('button', { name: 'Memory settings' })).toBeNull();
  });
  it('provides a real draft example without history', () => {
    render(home());
    expect(screen.queryByRole('button', { name: 'See a local example' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    expect(selectPrompt).toHaveBeenCalledWith(expect.stringContaining('notes into a to-do list'));
  });
  it('returns to the most recent openable session in the current profile', () => {
    const later = new Date().toISOString();
    render(
      home({
        modelConfigured: false,
        sessions: [
          session,
          ...[
            { source: 'tool' },
            { archived: true },
            { profile: 'another' },
            { source: 'cron', workspaceKind: 'projectless' as const },
          ].map((change, i) => ({
            ...session,
            sessionId: 'hidden-' + i,
            updatedAt: later,
            ...change,
          })),
        ],
      })
    );
    expect(screen.getByRole('heading', { name: session.title! })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Resume conversation' }));
    expect(props.onOpenSession).toHaveBeenCalledWith(session.sessionId);
    expect(selectPrompt).not.toHaveBeenCalled();
  });
  it('opens the exact pending task before a newer delivery, the last conversation and an inspiration', async () => {
    enableDream();
    const delivery: BotTaskRecord = {
      ...approval,
      id: 'delivery-2',
      title: 'Receive notes',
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
    const resolveApproval = vi.fn(),
      acknowledge = vi.fn();
    vi.stubGlobal('electronAPI', {
      botTaskLedger: { list: async () => [delivery, approval], resolveApproval, acknowledge },
      memoryVault: { listSparks: async () => [spark('Trace sources')] },
    });
    const { container } = render(home({ sessions: [session] }));
    await screen.findByText(approval.title);
    expect(container.querySelector('[data-welcome-entry]')).toHaveTextContent(approval.title);
    expect(container.querySelector('.wb-welcome-more')).not.toHaveAttribute('open');
    fireEvent.click(screen.getByText('2 more items'));
    expect(
      [...container.querySelectorAll('[data-welcome-entry]')].map((node) =>
        node.getAttribute('data-welcome-entry')
      )
    ).toEqual(['task', 'task', 'session', 'spark']);
    fireEvent.click(screen.getByRole('button', { name: 'Review decision' }));
    const modal = screen.getByRole('dialog');
    expect(within(modal).getByText('Save the build?')).toBeVisible();
    expect(within(modal).queryByText(delivery.title)).toBeNull();
    expect(resolveApproval).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Review delivery' }));
    expect(within(screen.getByRole('dialog')).getByText('notes.md')).toBeVisible();
    expect(acknowledge).not.toHaveBeenCalled();
  });
  it('opens the owning session for a buffered clarification before suggesting recent work', () => {
    const earlier = {
      ...session,
      sessionId: 'older',
      title: 'Needs a date',
      updatedAt: new Date(0).toISOString(),
    };
    render(
      home({
        sessions: [session, earlier],
        prompts: { older: { sessionId: 'older', kind: 'clarify', requestId: 'q1', payload: {} } },
      })
    );
    expect(screen.getByRole('heading', { name: 'Needs a date' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Review decision' }));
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
    render(home({ approvals, sessions: [session] }));
    fireEvent.click(screen.getByRole('button', { name: 'Review decision' }));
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
    render(home({ hasDraft: true }));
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
  it('keeps the recent conversation available after a failed idea read and retries without starting a model', async () => {
    enableDream();
    const listSparks = vi
      .fn()
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValue([]);
    const runDream = vi
      .fn()
      .mockResolvedValue({ ok: true, generationError: 'model-call', scannedNotes: 2 });
    vi.stubGlobal('electronAPI', { memoryVault: { listSparks, runDream } });
    render(home({ sessions: [session] }));
    await screen.findByText('Could not read nightly inspirations');
    expect(screen.getByRole('button', { name: 'Resume conversation' })).toBeVisible();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    });
    expect(screen.queryByText('Could not read nightly inspirations')).toBeNull();
    expect(runDream).not.toHaveBeenCalled();
    expect(screen.queryByText('Memory settings', { selector: 'summary' })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: /Nightly inspirations.*No new discoveries/ })
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run consolidation' }));
    });
    await screen.findByText('Consolidation did not finish. You can try again.');
    expect(runDream).toHaveBeenCalledOnce();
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
    const { unmount } = render(home({ language: 'zh' }));
    const summary = await screen.findByRole('button', { name: /夜间灵感.*未通过质量核验/ });
    expect(screen.getByRole('button', { name: '记忆设置' })).toBeVisible();
    fireEvent.click(summary);
    expect(screen.getByText(/扫描 7 条记忆，配对 2 组，返回 1 条候选/)).toBeVisible();
    fireEvent.click(summary);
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
  it('explains overlap separately from a rejected Dream proposal', async () => {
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
    render(home({ language: 'zh', sessions: [session] }));
    expect(await screen.findByText('最新发现已包含在上方推荐中')).toBeVisible();
    expect(screen.queryByText('K234 排期与提醒')).toBeNull();
  });
  it.each([
    ['model-empty', 0, /夜间灵感.*模型没有发现/],
    ['reasoning-only', 1, /夜间灵感.*未给出最终答案/],
  ] as const)(
    'shows the manual run outcome %s without publishing rejected content',
    async (outcome, recoveries, label) => {
      enableDream();
      const runDream = vi.fn(async () => ({
        ok: true,
        runStatus: {
          ranAt: new Date().toISOString(),
          scannedNotes: 7,
          candidatePairs: 2,
          proposals: 0,
          calls: 2,
          repairs: 0,
          outcome,
          recoveries,
        },
      }));
      vi.stubGlobal('electronAPI', { memoryVault: { listSparks: async () => [], runDream } });
      render(home({ language: 'zh' }));
      fireEvent.click(await screen.findByRole('button', { name: /夜间灵感.*最近没有新发现/ }));
      fireEvent.click(screen.getByRole('button', { name: '立即整理一次' }));
      expect(await screen.findByRole('button', { name: label })).toBeVisible();
      if (recoveries) expect(screen.getByText(/补答 1 次/)).toBeVisible();
      expect(runDream).toHaveBeenCalledExactlyOnceWith('zh');
      expect(screen.getByText(/调用 2 次，其中纠错 0 次/)).toBeVisible();
      expect(screen.queryByRole('button', { name: '把请求填入下方输入框' })).toBeNull();
    }
  );
  it('explains where memory excerpts go before opening opt-in settings', () => {
    render(home({ sessions: [session] }));
    fireEvent.click(screen.getByRole('button', { name: /Nightly inspirations.*two notes/ }));
    const benefit = screen.getByText(/connections between notes in different categories/);
    expect(benefit).toBeVisible();
    const disclosure = screen.getByText(/related note titles, categories and summaries/);
    expect(disclosure).toBeVisible();
    expect(disclosure).toHaveTextContent('up to 4 calls');
    expect(benefit.nextElementSibling).toBe(disclosure);
    fireEvent.click(screen.getByRole('button', { name: 'Memory settings' }));
    expect(openMemory).toHaveBeenCalledOnce();
    expect(useAppStore.getState().settings.autoDreamEnabled).toBe(false);
    expect(sessionStorage.getItem('oria:settings-guide')).toBe('dream');
  });
});
