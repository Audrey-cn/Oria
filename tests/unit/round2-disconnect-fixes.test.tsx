import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerFilesystemIpcHandlers } from '../../electron/ipc/filesystem.ipc';
import { BotTaskLedgerService } from '../../electron/modules/bot-task-ledger/service';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import { RoutedBotTaskExecutor } from '../../electron/modules/bot-task-runner/routing-adapter';
import { BotTaskRunnerService } from '../../electron/modules/bot-task-runner/service';
import type { BotTaskExecutorSink } from '../../electron/modules/bot-task-runner/types';
import { RoutingPolicyStore } from '../../electron/modules/cli-agent-bot/routing-policy';
import { registerGitPanelIpc } from '../../electron/modules/git-panel/ipc';
import { gitPanelService } from '../../electron/modules/git-panel/service';
import { setVaultPath } from '../../electron/modules/memory/vault';
import { createProposalLedgerService } from '../../electron/modules/proposal-ledger/service';
import { resolveRsiProposal, saveRsiProposals } from '../../electron/modules/rsi/dream-evolve';
import { configureRsiAuxiliaryModelSync, registerRsiIpc } from '../../electron/modules/rsi/ipc';
import { rsiProposalId } from '../../electron/modules/rsi/routing-advisor';
import {
  hashRsiRoutineId,
  readRsiRoutineSignals,
  recordRsiRoutineTaskSettlement,
} from '../../electron/modules/rsi/routine-evolve';
import { readAcceptedSlotWorkflowRules } from '../../electron/modules/rsi/vault-review';
import type { CliRoutingSlot } from '../../src/types/electron-api-features';
import { createMockApi } from '../../src/dev/mock-data/handlers';
import { readState, STORAGE_KEY } from '../../src/dev/mock-data/state';
import { BotProposalInbox } from '../../src/modules/bot-shell/components/BotProposalInbox';
import { useOriaCoreNewConversationDraft } from '../../src/modules/oria-shell/hooks/useOriaCoreNewConversationDraft';
import type { RsiProposal } from '../../electron/shared/rsi';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';
import { ChangesShipBar } from '../../src/widgets/detail-panel/ui/tabs/ChangesShipBar';
import { MemoryStarmapInspector } from '../../src/widgets/memory-starmap/MemoryStarmapInspector';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getPath: vi.fn(),
  listWorktrees: vi.fn(),
  openPath: vi.fn(async () => ''),
  spawn: vi.fn(),
  sessionAuthorized: vi.fn(() => true),
}));

vi.mock('electron', () => ({
  app: { getPath: harness.getPath },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      harness.handlers.set(channel, handler),
  },
  shell: { openPath: harness.openPath },
}));

vi.mock('node:child_process', async (load) => ({
  ...(await load<typeof import('node:child_process')>()),
  spawn: harness.spawn,
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => ({ type: id === 1 ? 'main' : 'thread' }),
    isSessionAuthorized: harness.sessionAuthorized,
  },
}));

vi.mock('@electron/modules/worktree/default', async (load) => ({
  ...(await load<typeof import('@electron/modules/worktree/default')>()),
  getDefaultManagedWorktreeService: () => ({ list: harness.listWorktrees }),
}));

const mainFrame = {};
function event(id = 1, senderFrame = mainFrame) {
  return { sender: { id, isDestroyed: () => false, mainFrame }, senderFrame };
}

describe('Round 2 cross-layer repairs', () => {
  let root: string;
  let vault: string;
  let store: RoutingPolicyStore;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'oria-round2-')));
    vault = join(root, 'vault');
    store = new RoutingPolicyStore(root);
    harness.getPath.mockReturnValue(root);
    await setVaultPath(vault);
    harness.spawn.mockImplementation(() => ({
      once: (name: string, callback: () => void) => {
        if (name === 'error') queueMicrotask(callback);
      },
    }));
    harness.sessionAuthorized.mockReturnValue(true);
  });

  afterEach(async () => {
    cleanup();
    localStorage.removeItem(STORAGE_KEY);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    harness.handlers.clear();
    harness.openPath.mockClear();
    await rm(root, { recursive: true, force: true });
  });

  it('references the selected memory note in chat', () => {
    const note = {
      id: 'note',
      title: 'Decisions',
      body: 'Use the existing API.',
      category: 'project',
    };
    const onReferenceInChat = vi.fn();
    render(
      <MemoryStarmapInspector
        zh
        closed={false}
        note={note}
        outgoing={[]}
        incoming={[]}
        resolve={() => undefined}
        onSelect={vi.fn()}
        onStatus={vi.fn()}
        onReferenceInChat={onReferenceInChat}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '在对话中引用' }));
    expect(onReferenceInChat).toHaveBeenCalledWith({
      id: note.id,
      title: note.title,
      content: note.body,
      category: note.category,
    });
  });

  it('forwards the PR inbox pagination cursor through IPC', async () => {
    const receipt = { status: 'ready' as const, login: 'test-user', sections: {} };
    const prInbox = vi.spyOn(gitPanelService, 'prInbox').mockResolvedValue(receipt);
    registerGitPanelIpc();
    await expect(
      harness.handlers.get('git-panel:pr-inbox')!(event(), {
        view: 'authored',
        after: { authored: 'next-page' },
      })
    ).resolves.toEqual(receipt);
    expect(prInbox).toHaveBeenCalledWith(
      expect.objectContaining({ after: { authored: 'next-page' } })
    );
  });

  it('invalidates the workspace through the shared bus after a Git pull', async () => {
    const pull = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', {
      gitPanel: {
        pull,
        getSummary: async () => ({
          isRepository: true,
          branch: 'work',
          defaultBranch: 'main',
          originUrl: null,
          compareUrl: null,
          fileCount: 0,
          stagedFileCount: 0,
          additions: 0,
          deletions: 0,
          ahead: 0,
          behind: 1,
          hasUpstream: true,
        }),
      },
    });
    const listener = vi.fn();
    const unsubscribe = oriaCoreInvalidationBus.subscribe(['workspace'], listener);
    try {
      render(
        <ChangesShipBar
          sessionId="active"
          language="en"
          revision={0}
          pending={false}
          onPendingChange={vi.fn()}
          onRefresh={async () => {}}
        />
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Pull' }));
      expect(pull).toHaveBeenCalledWith({ sessionId: 'active' });
      await waitFor(() => expect(listener).toHaveBeenCalledExactlyOnceWith(['workspace']));
    } finally {
      unsubscribe();
    }
  });

  const pattern = {
    samples: 5,
    occurrences: 3,
    memoryIndexSummary: { noteCount: 0, tokenEstimate: 0 },
  };

  it('records a real skill ledger proposal alongside the draft and supports apply', async () => {
    const proposal: RsiProposal = {
      id: rsiProposalId('skill-patch', 'coding', 'oria-default'),
      kind: 'skill-patch',
      slot: 'coding',
      target: 'oria-default',
      rationale: 'Check the inputs.',
      status: 'pending',
      evidence: pattern,
      verifierGate: 'skill-review',
    };
    await saveRsiProposals(vault, [proposal]);
    await expect(resolveRsiProposal(vault, store, proposal.id, 'accept')).resolves.toEqual({
      ok: true,
    });
    await resolveRsiProposal(vault, store, proposal.id, 'accept');
    const [item, ...duplicates] = await createProposalLedgerService({
      rootPath: root,
    }).listProposals({ kind: 'skill' });
    expect(duplicates).toEqual([]);
    expect(item).toMatchObject({ status: 'pending', kind: 'skill' });
    expect(
      await readFile(join(vault, 'rsi-skill-patch-inbox', `${proposal.id}.md`), 'utf8')
    ).toContain(proposal.rationale);
    const ledger = createProposalLedgerService({ rootPath: root });
    const apply = vi
      .fn(ledger.applyProposal)
      .mockRejectedValueOnce(new Error('Could not write skill'));
    vi.stubGlobal('electronAPI', {
      proposalLedger: { list: ledger.listProposals, decide: ledger.decideProposal, apply },
    });
    const submitToBot = vi.fn();
    const inbox = (
      <BotProposalInbox
        language="en"
        sessionId="chief"
        inlineTexts={[]}
        onSubmitDecision={submitToBot}
      />
    );
    const view = render(inbox);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply skill' }));
    await screen.findByText(/Could not write skill/);
    await expect(ledger.getProposal(item.id)).resolves.toMatchObject({ status: 'approved' });
    view.unmount();
    render(inbox);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply skill' }));
    await screen.findByText('Applied');
    const applied = await ledger.getProposal(item.id);
    expect(await readFile(applied!.appliedTarget!, 'utf8')).toContain(proposal.rationale);
    expect(submitToBot).not.toHaveBeenCalled();
  });

  it('loads accepted workflow rules only for their runtime slot', async () => {
    const proposal: RsiProposal = {
      id: rsiProposalId('workflow-rule', 'frontend'),
      kind: 'workflow-rule',
      slot: 'frontend',
      rationale: 'Check the preview.',
      status: 'pending',
      evidence: pattern,
      verifierGate: 'workflow-review',
    };
    const rpe: RsiProposal = {
      id: rsiProposalId('workflow-rule', 'missing-input'),
      kind: 'workflow-rule',
      rationale: 'Check RPE inputs.',
      status: 'pending',
      evidence: { failureKind: 'missing-input', toolCategory: 'file', samples: 5, occurrences: 3 },
      verifierGate: 'workflow-review',
    };
    await saveRsiProposals(vault, [proposal, rpe]);
    await resolveRsiProposal(vault, store, proposal.id, 'accept');
    await resolveRsiProposal(vault, store, rpe.id, 'accept');
    expect(await readAcceptedSlotWorkflowRules(vault, 'frontend')).toMatchObject([
      {
        id: proposal.id,
        status: 'accepted',
      },
    ]);
    expect(await readAcceptedSlotWorkflowRules(vault, 'coding')).toEqual([]);
    await resolveRsiProposal(vault, store, proposal.id, 'rollback');
    expect(await readAcceptedSlotWorkflowRules(vault, 'frontend')).toEqual([]);
  });

  it('uses successive functional text updates in a new conversation draft', () => {
    const { result } = renderHook(useOriaCoreNewConversationDraft);
    act(() => {
      result.current.start({ origin: 'global' });
      result.current.setText('Existing text');
      result.current.setText((previous) => previous + '\n\n[[First note]]');
      result.current.setText((previous) => previous + '\n\n[[Second note]]');
    });
    expect(result.current.draft?.text).toBe('Existing text\n\n[[First note]]\n\n[[Second note]]');
  });

  it('passes bounded slot guidance through the runner to an applicable task', async () => {
    const proposal: RsiProposal = {
      id: rsiProposalId('workflow-rule', 'frontend'),
      kind: 'workflow-rule',
      slot: 'frontend',
      rationale: 'Check the preview. ' + 'x'.repeat(2000) + ' beyond the prompt budget',
      status: 'pending',
      evidence: pattern,
      verifierGate: 'workflow-review',
    };
    await saveRsiProposals(vault, [proposal]);
    await resolveRsiProposal(vault, store, proposal.id, 'accept');
    const start = vi.fn(async (_task: BotTaskRecord) => ({ cancel: async () => {} }));
    const executor = new RoutedBotTaskExecutor(
      { start },
      {
        resolveTaskRoute: () => ({ engine: 'oria-core', model: 'default' }),
        run: vi.fn(),
        stop: vi.fn(),
      }
    );
    const task = {
      id: 'frontend',
      botId: 'profile:default',
      title: 'Implement the UI',
      prompt: 'Keep the placeholder copy.',
      backend: 'oriaCore',
      tier: 'short',
      status: 'running',
      createdAt: 0,
      updatedAt: 0,
      budget: { maxDurationMs: 60_000, maxRetries: 1, checkpointIntervalMs: 5000 },
      retryCount: 0,
      approvals: [],
      tokenUsage: { input: 0, output: 0, total: 0 },
      eventSeq: 0,
    } satisfies BotTaskRecord;
    const sink: BotTaskExecutorSink = {
      output: vi.fn(),
      checkpoint: vi.fn(),
      usage: vi.fn(),
      approval: vi.fn(),
      settled: vi.fn(),
    };
    await executor.start(task, sink);
    const guided = start.mock.calls[0][0].prompt;
    expect(guided).toContain('Keep the placeholder copy.');
    expect(guided).toContain('Check the preview.');
    expect(guided).not.toContain('beyond the prompt budget');
    expect(guided.length).toBeLessThan(700);
    await executor.start({ ...task, metadata: { routingSlot: 'coding' } }, sink);
    expect(start.mock.calls[1][0].prompt).toBe(task.prompt);
  });

  it('records a scheduled settlement and updates adoption without duplicating the run', async () => {
    const ledger = new BotTaskLedgerService({ rootDir: join(root, 'bot-task-ledger') });
    const runner = new BotTaskRunnerService(ledger, {
      oriaCore: {
        mode: 'oriaCore',
        start: async (_task, sink) => {
          sink.settled({ ok: true, briefing: { summary: 'Delivered', artifacts: [] } });
          return { cancel: async () => {} };
        },
        resume: async () => null,
      },
    });
    try {
      const task = await runner.submitAndRun({
        botId: 'profile:default',
        backend: 'oriaCore',
        title: 'Daily digest',
        prompt: 'Summarize the day.',
        metadata: { triggerType: 'cron_interval', triggerKey: 'daily-digest' },
      });
      const routineId = hashRsiRoutineId('daily-digest');
      await waitFor(async () => {
        expect(await readRsiRoutineSignals(vault)).toMatchObject([
          { routineId, succeeded: true, userAdopted: false },
        ]);
      });
      await recordRsiRoutineTaskSettlement(await ledger.acknowledgeDelivery(task.id));
      expect(await readRsiRoutineSignals(vault)).toMatchObject([
        { routineId, succeeded: true, userAdopted: true },
      ]);
    } finally {
      await runner.shutdownForRestart();
    }
  });

  it.each([
    ['frontend', ['vision']],
    ['fast_utility', ['title_generation', 'compression', 'curator']],
    ['architecture', ['approval', 'triage_specifier']],
  ] as const)(
    'synchronizes %s auxiliary models on accept and rollback through IPC',
    async (slot, tasks) => {
      const target = 'api:openrouter/model';
      const metrics = {
        slot: slot as CliRoutingSlot,
        samples: 5,
        successRate: 1,
        retryRate: 0,
        regenerationRate: 0,
        medianLatencyMs: 50,
      };
      const proposal: RsiProposal = {
        id: rsiProposalId('routing-tune', slot),
        kind: 'routing-tune',
        slot,
        currentTarget: 'oria-default',
        recommendedTarget: target,
        rationale: 'Try the more reliable target.',
        status: 'pending',
        verifierGate: 'empirical-routing-metrics',
        evidence: {
          current: { ...metrics, target: 'oria-default' },
          recommended: { ...metrics, target },
        },
      };
      await saveRsiProposals(vault, [proposal]);
      const setAuxiliaryModel = vi.fn(async () => {});
      const dispose = configureRsiAuxiliaryModelSync({ setAuxiliaryModel });
      try {
        registerRsiIpc();
        const resolve = harness.handlers.get('rsi:resolve-proposal')!;
        setAuxiliaryModel.mockRejectedValueOnce(new Error('Temporary runtime failure'));
        await expect(resolve(event(), proposal.id, 'accept')).rejects.toThrow(
          'Temporary runtime failure'
        );
        setAuxiliaryModel.mockClear();
        await expect(resolve(event(), proposal.id, 'accept')).resolves.toEqual({ ok: true });
        expect(setAuxiliaryModel.mock.calls).toEqual(
          tasks.map((task) => [{ profile: null, task, provider: 'openrouter', model: 'model' }])
        );
        setAuxiliaryModel.mockClear();
        await expect(resolve(event(), proposal.id, 'rollback')).resolves.toEqual({ ok: true });
        expect(setAuxiliaryModel.mock.calls).toEqual(
          tasks.map((task) => [{ profile: null, task, provider: null, model: null }])
        );
      } finally {
        dispose();
      }
    }
  );

  it('supports browser preview worktree, RSI and SSH operations across a reload', async () => {
    const api = createMockApi(readState());
    const worktrees = api.worktree!.oriaCore!;
    const created = await worktrees.create({
      id: 'repo',
      path: '/repo',
      isAuto: false,
      profile: 'test',
    });
    expect(created.ok).toBe(true);
    const request = { sessionId: created.publicSessionId!, bindingId: created.binding!.id };
    const review = await api.rsiScanProposals!();
    const proposal = review.proposals[0];
    await expect(api.rsiResolveProposal!(proposal.id, 'accept')).resolves.toEqual({ ok: true });
    const ssh = api.ssh!;
    const changes = vi.fn();
    const unsubscribe = ssh.onDiscoveryAvailabilityChanged!(changes);
    await api.featureFlags!.set('enableSSH', false);
    await api.featureFlags!.set('enableSSH', true);
    expect(changes.mock.calls).toEqual([[false], [true]]);
    unsubscribe();
    const [host] = await ssh.discoverLocalHosts!();
    const connection = {
      name: host.name,
      host: host.host,
      username: host.username,
      authMethod: 'agent' as const,
    };
    await expect(ssh.test(connection)).resolves.toEqual({ ok: true });
    await ssh.add(connection);
    const [{ id }] = (await ssh.list()).connections;
    const reloaded = createMockApi(readState());
    await expect(reloaded.oriaCore.listSessions({ profile: 'test' })).resolves.toMatchObject([
      { sessionId: request.sessionId, cwd: created.binding!.worktreeRoot },
    ]);
    await expect(reloaded.worktree!.oriaCore!.listAll()).resolves.toMatchObject({
      bindings: [{ id: request.bindingId }],
    });
    await expect(reloaded.worktree!.oriaCore!.merge(request)).resolves.toEqual({ ok: true });
    await expect(reloaded.worktree!.oriaCore!.reconcile()).resolves.toMatchObject({
      bindings: [{ id: request.bindingId }],
    });
    await expect(reloaded.worktree!.oriaCore!.delete(request)).resolves.toMatchObject({
      ok: true,
      worktreeRemoved: true,
    });
    await expect(reloaded.worktree!.oriaCore!.retryCleanup(request)).resolves.toEqual({
      ok: true,
      worktreeRemoved: true,
    });
    await expect(reloaded.rsiListProposals!()).resolves.toMatchObject({
      archiveCount: 1,
      proposals: [{ status: 'accepted' }],
    });
    await expect(reloaded.rsiResolveProposal!(proposal.id, 'rollback')).resolves.toEqual({
      ok: true,
    });
    const terminal = await reloaded.ssh!.openTerminal!({ source: 'saved', id });
    expect(terminal.exited).toBe(false);
    await reloaded.terminal!.kill(terminal.sessionId);
    await expect(reloaded.ssh!.remove(id)).resolves.toEqual({ ok: true });
    await expect(reloaded.ssh!.list()).resolves.toEqual({ connections: [] });
  });

  it('persists routine tuning and links rollback to the acceptance audit', async () => {
    const routineId = hashRsiRoutineId('daily');
    const proposal: RsiProposal = {
      id: rsiProposalId('routine-tune', routineId, 'review-failures'),
      kind: 'routine-tune',
      routineId,
      recommendation: 'review-failures',
      rationale: 'Check prerequisites.',
      status: 'pending',
      evidence: { samples: 5, adoptionRate: 0, failureRate: 0.8 },
      verifierGate: 'routine-review',
    };
    await saveRsiProposals(vault, [proposal]);
    const acceptedPath = join(vault, 'accepted-routine-tuning.json');
    const archivePath = join(vault, 'rsi-archive.jsonl');
    await expect(resolveRsiProposal(vault, store, proposal.id, 'accept')).resolves.toEqual({
      ok: true,
    });
    const [accepted] = JSON.parse(await readFile(acceptedPath, 'utf8'));
    expect(accepted).toMatchObject({ id: proposal.id, routineId, status: 'accepted' });
    await expect(resolveRsiProposal(vault, store, proposal.id, 'rollback')).resolves.toEqual({
      ok: true,
    });
    expect(JSON.parse(await readFile(acceptedPath, 'utf8'))).toEqual([]);
    expect(
      (await readFile(archivePath, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    ).toMatchObject([
      { id: accepted.archiveId, proposalId: proposal.id, action: 'accept' },
      { parentId: accepted.archiveId, proposalId: proposal.id, action: 'rollback' },
    ]);
  });

  it('opens registered unattached worktrees only from the main frame and rejects escapes', async () => {
    const worktreeRoot = join(root, 'worktree');
    const outside = join(root, 'outside');
    await mkdir(worktreeRoot);
    await mkdir(outside);
    await symlink(outside, join(worktreeRoot, 'escape'));
    harness.listWorktrees.mockResolvedValue([{ worktreeRoot }]);
    registerFilesystemIpcHandlers();
    const open = harness.handlers.get('filesystem:openInEditor')!;
    await expect(open(event(), worktreeRoot)).resolves.toEqual({ ok: true, editor: 'default' });
    for (const target of [outside, join(worktreeRoot, 'escape')]) {
      await expect(open(event(), target)).resolves.toMatchObject({ ok: false });
    }
    await expect(open(event(2), worktreeRoot)).resolves.toMatchObject({ ok: false });
    await expect(open(event(1, {}), worktreeRoot)).resolves.toMatchObject({ ok: false });
    harness.sessionAuthorized.mockReturnValue(false);
    await expect(open(event(), worktreeRoot, undefined, 'unauthorized')).resolves.toMatchObject({
      ok: false,
    });
    expect(harness.openPath).toHaveBeenCalledExactlyOnceWith(worktreeRoot);
  });
});
