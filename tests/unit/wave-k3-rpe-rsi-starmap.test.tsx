import { realpathSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoutedBotTaskExecutor } from '../../electron/modules/bot-task-runner/routing-adapter';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import type { BotTaskExecutorSink } from '../../electron/modules/bot-task-runner/types';
import { RoutingPolicyStore } from '../../electron/modules/cli-agent-bot/routing-policy';
import {
  buildVaultInjection,
  listVaultNotes,
  recordVaultInjection,
  saveVaultNote,
  setVaultPath,
} from '../../electron/modules/memory/vault';
import { estimateContextTokens } from '../../electron/modules/context-engine/context-utils';
import { MemoryStarmapWorkspace } from '../../src/widgets/memory-starmap';
import { createOriaCoreModelService } from '../../electron/modules/oria-engine/service-models';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';
import {
  resolveRsiProposal,
  saveRsiProposals,
  synthesizeDreamRsiProposals,
} from '../../electron/modules/rsi/dream-evolve';
import { registerRsiIpc } from '../../electron/modules/rsi/ipc';
import { recordRsiRpeSignal } from '../../electron/modules/rsi/rpe-evolve';
import * as telemetry from '../../electron/modules/rsi/telemetry-archive';

import type { RpeWorkflowStatus } from '../../electron/shared/rpe-workflow';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';
import { ConnectorStorefrontSection } from '../../src/widgets/settings-shell/ui/ConnectorStorefrontSection';
import { isEnabled } from '../../electron/shared/featureFlags';

const rsiIpc = vi.hoisted(() => ({
  getPath: vi.fn(),
  handlers: new Map<string, (event: unknown) => Promise<unknown>>(),
}));

vi.mock('electron', () => ({
  app: { getPath: rsiIpc.getPath },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown) => Promise<unknown>) => {
      rsiIpc.handlers.set(channel, handler);
    },
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => (id === 1 ? { type: 'main' } : undefined),
  },
}));

describe('Wave K3 RSI closed loop', () => {
  let userData: string;
  let vaultDir: string;
  const timestamp = '2026-12-07T00:00:00.000Z';

  beforeEach(async () => {
    userData = await mkdtemp(join(tmpdir(), 'oria-wave-k3-rsi-'));
    vaultDir = join(userData, 'custom-vault');
    rsiIpc.getPath.mockReturnValue(userData);
    await setVaultPath(vaultDir);
    rsiIpc.handlers.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(userData, { recursive: true, force: true });
  });

  // Route telemetry writes are serialized off the request's completion path.
  // Observe the real final write instead of polling the disk on a one-second timer.
  function observeOutcomeWrites(expected: number) {
    const stored = Promise.withResolvers<void>();
    const write = telemetry.recordRsiOutcome;
    let count = 0;
    vi.spyOn(telemetry, 'recordRsiOutcome').mockImplementation((directory, outcome) => {
      const pending = write(directory, outcome);
      if (++count === expected) stored.resolve(pending);
      return pending;
    });
    return stored.promise;
  }

  it('records the failed CLI and the native fallback in the configured vault', async () => {
    const task: BotTaskRecord = {
      id: 'routed-task',
      botId: 'profile:default',
      title: 'Implement the UI',
      prompt: 'Private task prompt',
      backend: 'oriaCore',
      tier: 'long-running',
      status: 'running',
      createdAt: 0,
      updatedAt: 0,
      startedAt: 0,
      budget: { maxDurationMs: 60_000, maxRetries: 1, checkpointIntervalMs: 5000 },
      retryCount: 0,
      approvals: [],
      tokenUsage: { input: 0, output: 0, total: 0 },
      eventSeq: 0,
    };
    const sink: BotTaskExecutorSink = {
      output: vi.fn(),
      checkpoint: vi.fn(),
      usage: vi.fn(),
      approval: vi.fn(async () => 'approved' as const),
      settled: vi.fn(),
    };
    let now = 100;
    const executor = new RoutedBotTaskExecutor(
      {
        start: async (_task, routedSink) => {
          now += 23;
          routedSink.settled({ ok: true, briefing: { summary: 'Done', artifacts: [] } });
          return { cancel: async () => {} };
        },
      },
      {
        resolveTaskRoute: () => ({
          engine: 'codex-cli',
          model: 'default',
          fallback: { engine: 'oria-core', model: 'api:openrouter/vendor/model' },
        }),
        run: async () => {
          now += 18;
          return { ok: false, error: 'Could not start CLI' };
        },
        stop: async () => {},
      },
      () => now
    );

    const stored = observeOutcomeWrites(2);
    await executor.start(task, sink);
    await stored;
    expect(await telemetry.readRsiOutcomes(vaultDir)).toMatchObject([
      {
        slot: 'frontend',
        target: 'cli:codex-cli',
        latencyMs: 18,
        succeeded: false,
        retried: false,
      },
      {
        slot: 'frontend',
        target: 'api:openrouter/vendor/model',
        latencyMs: 23,
        succeeded: true,
        retried: true,
      },
    ]);
    expect(sink.settled).toHaveBeenCalledTimes(1);
    expect(await readFile(join(vaultDir, 'rsi-outcomes.jsonl'), 'utf-8')).not.toContain(
      task.prompt
    );
  });

  it('records a failed Fast Utility rewrite against the selected API route', async () => {
    const request = vi.fn(async (method: string) => {
      if (method !== 'model.options') throw new Error('provider unavailable');
      return {
        profile: 'research',
        provider: 'openrouter',
        model: 'vendor/fast-model',
        providers: [{ slug: 'openrouter', configured: true, models: ['vendor/fast-model'] }],
        refreshed_at: timestamp,
      };
    });
    const service = createOriaCoreModelService({
      taskRouting: {
        resolveTaskRoute: () => ({
          engine: 'oria-core',
          model: 'api:openrouter/vendor/fast-model',
        }),
        run: vi.fn(),
        stop: vi.fn(),
      },
      supervisor: { request } as unknown as OriaCoreSupervisorPort,
      hubRest: vi.fn(),
      requestVoid: vi.fn(),
      liveSessionTargets: new Map(),
      listedManagedOwners: new Map(),
      createdPublicToStoredSession: new Map(),
      sessionProfiles: new Map(),
      liveSessionId: vi.fn(),
      resolveModelSession: vi.fn(),
    });
    const stored = observeOutcomeWrites(1);
    await expect(
      service.rewriteComposerPrompt({
        requestId: 'rewrite-1',
        profile: 'research',
        input: 'Private draft',
        language: 'en',
      })
    ).resolves.toEqual({ suggestion: null, error: 'request_failed' });
    await stored;
    expect(await telemetry.readRsiOutcomes(vaultDir)).toMatchObject([
      {
        slot: 'fast_utility',
        target: 'api:openrouter/vendor/fast-model',
        latencyMs: expect.any(Number),
        succeeded: false,
        retried: false,
      },
    ]);
    expect(await readFile(join(vaultDir, 'rsi-outcomes.jsonl'), 'utf-8')).not.toContain(
      'Private draft'
    );
  });

  async function saveReviewFixtures() {
    const outcomes: telemetry.RsiOutcome[] = Array.from({ length: 5 }, () => ({
      slot: 'coding',
      target: 'oria-default',
      latencyMs: 100,
      succeeded: false,
      retried: true,
      userRegenerated: false,
      timestamp,
    }));
    const proposals = synthesizeDreamRsiProposals({
      outcomes,
      memoryIndexSummary: { noteCount: 0, tokenEstimate: 0 },
      existingProposals: [],
    });
    await saveRsiProposals(vaultDir, proposals);
    return {
      workflow: proposals.find(({ kind }) => kind === 'workflow-rule')!,
      patch: proposals.find(({ kind }) => kind === 'skill-patch')!,
    };
  }

  it('persists a workflow rule and links its rollback audit to the acceptance', async () => {
    const { workflow } = await saveReviewFixtures();
    const store = new RoutingPolicyStore(userData);
    const rulesPath = join(vaultDir, 'accepted-workflow-rules.json');
    const accept = () => resolveRsiProposal(vaultDir, store, workflow.id, 'accept');
    expect(await Promise.all([accept(), accept()])).toEqual([{ ok: true }, { ok: true }]);
    const [accepted] = await telemetry.readRsiArchiveEntries(vaultDir);
    expect(accepted).toMatchObject({ proposalId: workflow.id, action: 'accept' });
    expect(JSON.parse(await readFile(rulesPath, 'utf-8'))).toMatchObject([
      { id: workflow.id, status: 'accepted', archiveId: accepted.id },
    ]);

    await expect(resolveRsiProposal(vaultDir, store, workflow.id, 'rollback')).resolves.toEqual({
      ok: true,
    });
    expect(JSON.parse(await readFile(rulesPath, 'utf-8'))).toEqual([]);
    expect(await telemetry.readRsiArchiveEntries(vaultDir)).toMatchObject([
      { id: accepted.id, action: 'accept' },
      { parentId: accepted.id, proposalId: workflow.id, action: 'rollback' },
    ]);
  });

  it('accepts a skill patch as a durable Markdown draft and archives the review', async () => {
    const { patch } = await saveReviewFixtures();
    const store = new RoutingPolicyStore(userData);
    await expect(resolveRsiProposal(vaultDir, store, patch.id, 'accept')).resolves.toEqual({
      ok: true,
    });
    const draft = await readFile(
      join(vaultDir, 'rsi-skill-patch-inbox', `${patch.id}.md`),
      'utf-8'
    );
    expect(draft).toContain('status: draft');
    expect(draft).toContain(patch.rationale);
    expect(await telemetry.readRsiArchiveEntries(vaultDir)).toMatchObject([
      { proposalId: patch.id, action: 'accept' },
    ]);
  });

  it('scans current signals through the main-frame IPC and returns durable archive history', async () => {
    const { workflow } = await saveReviewFixtures();
    await resolveRsiProposal(vaultDir, new RoutingPolicyStore(userData), workflow.id, 'accept');
    for (let i = 0; i < 3; i++) {
      await recordRsiRpeSignal(vaultDir, {
        toolCategory: 'spreadsheet',
        succeeded: false,
        failureKind: 'missing-input',
        timestamp,
      });
    }
    registerRsiIpc();
    const scan = rsiIpc.handlers.get('rsi:scan-proposals');
    expect(scan).toBeTypeOf('function');
    const mainFrame = {};
    const sender = { id: 1, isDestroyed: () => false, mainFrame };
    await expect(scan!({ sender, senderFrame: {} })).rejects.toThrow('Main window');
    await expect(scan!({ sender, senderFrame: mainFrame })).resolves.toMatchObject({
      proposals: expect.arrayContaining([
        {
          kind: 'workflow-rule',
          evidence: expect.objectContaining({ failureKind: 'missing-input' }),
          status: 'pending',
          id: expect.any(String),
          rationale: expect.any(String),
          verifierGate: 'workflow-review',
        },
      ]),
      archiveCount: 1,
      archive: [{ action: 'accept', proposalId: workflow.id }],
    });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('manages RPE through the dedicated storefront lifecycle', async () => {
  const status: RpeWorkflowStatus = {
    enabled: true,
    available: true,
    bundledOriaCoreVersion: '1.0',
    rpeHostVersion: '2.0',
    capabilities: null,
  };
  const getStatus = vi.fn(async () => status);
  const setEnabled = vi.fn(async ({ enabled }: { enabled: boolean }) => ({ ...status, enabled }));
  vi.stubGlobal('electronAPI', { rpeWorkflow: { getStatus, setEnabled } });
  const { container } = render(<ConnectorStorefrontSection language="en" labels={{}} />);
  const row = container.querySelector('[data-connector-card="rpe-harness"]') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: /RPE.Harness/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Disable' }));
  await waitFor(() => expect(setEnabled).toHaveBeenCalledWith({ enabled: false }));
  expect(getStatus).toHaveBeenCalled();
});

it('adopts only a Host-authenticated MCP draft in the same session and workspace', async () => {
  const workspace = realpathSync(tmpdir());
  const draft = {
    operation_id: 'rpe-op-1',
    owner: 'newcc-window-33',
    status: 'awaiting_confirmation',
    generation: 1,
    digest: 'digest-1',
    host_context: {
      owner: 'newcc-window-33',
      session_id: 'chat-1',
      source_ref: 'mcp-stdio',
      workspace,
    },
  };
  const runner = { runHostCommand: vi.fn(async () => draft) };
  const service = createRpeWorkflowService({
    runner,
    bundledOriaCoreVersion: '1.0',
    dbPath: '/tmp/k3/host.sqlite',
  });
  const adopt = service.adoptMcpTask;
  expect(await adopt(33, { operationId: 'rpe-op-1', sessionId: 'chat-2', workspace })).toBeNull();
  expect(
    await adopt(33, { operationId: 'rpe-op-1', sessionId: 'chat-1', workspace })
  ).toMatchObject({
    status: 'awaiting_confirmation',
    operationId: 'rpe-op-1',
  });
  expect(await service.listTasks(33)).toEqual([expect.objectContaining({ sessionId: 'chat-1' })]);
});

it('persists confirmation and execution IDs in the native ledger and reports only real execution to RSI', async () => {
  const { createProposalLedgerService } =
    await import('../../electron/modules/proposal-ledger/service');
  const directory = await mkdtemp(join(tmpdir(), 'k3-rpe-ledger-'));
  const workspace = realpathSync(directory);
  const dbPath = join(workspace, 'host.sqlite');
  const reviewLedger = createProposalLedgerService({ rootPath: workspace });
  const onVerification = vi.fn(async () => {});
  const operationId = 'rpe-op-receipts';
  const digest = 'rpe-digest';
  let status = 'awaiting_confirmation';
  let confirmationId: string | null = null;
  let runId: string | null = null;
  const runHostCommand = vi.fn(async (args: readonly string[]) => {
    if (args[0] === 'confirm') {
      expect(args).toContain('--trusted-action');
      status = 'confirmed';
      confirmationId = 'confirmation-1';
    }
    if (args[0] === 'execute') {
      expect(args).toContain('confirmation-1');
      status = 'succeeded';
      runId = 'run-1';
    }
    return {
      owner: 'newcc-window-33',
      operation_id: operationId,
      proposal_id: 'host-proposal',
      status,
      generation: 1,
      digest,
      confirmation_id: confirmationId,
      run_id: runId,
      draft: { capability: 'json.normalize' },
      host_context: {
        owner: 'newcc-window-33',
        source_ref: 'mcp-stdio',
        session_id: 'chat-1',
        workspace,
      },
    };
  });
  try {
    const service = createRpeWorkflowService({
      runner: { runHostCommand },
      dbPath,
      bundledOriaCoreVersion: '1.0',
      reviewLedger,
      onVerification,
    });
    await service.adoptMcpTask(33, { operationId, sessionId: 'chat-1', workspace });
    const [proposal] = await service.listReviews(33, 'chat-1');
    expect(proposal).toMatchObject({ status: 'pending', digest, confirmationId: null });
    expect(await service.listReviews(34, 'chat-1')).toEqual([]);
    await expect(reviewLedger.decideProposal(proposal.id, 'approved')).rejects.toThrow('RPE Host');
    await service.confirmTask(33, { operationId, digest, generation: 1 });
    expect(await service.listReviews(33, 'chat-1')).toMatchObject([
      { id: proposal.id, status: 'approved', confirmationId: 'confirmation-1', runId: null },
    ]);
    expect(runHostCommand.mock.calls.map(([args]) => args[0])).not.toContain('execute');
    expect(onVerification).not.toHaveBeenCalled();

    await service.executeOperation(33, operationId);
    expect(
      await createProposalLedgerService({ rootPath: workspace }).getProposal(proposal.id)
    ).toMatchObject({
      status: 'applied',
      rpeReceipt: { confirmationId: 'confirmation-1', runId: 'run-1' },
    });
    expect(onVerification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        succeeded: true,
        failureKind: null,
        toolCategory: 'json',
      })
    );
    await service.executeOperation(33, operationId);
    expect(runHostCommand.mock.calls.filter(([args]) => args[0] === 'execute')).toHaveLength(1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('enables SSH host management in a fresh profile', () => {
  expect(isEnabled('enableSSH')).toBe(true);
});

describe('Memory Starmap HUD', () => {
  const payload =
    '{"id":"b","type":"preference","scope":"global","confidence":0.9,"tokens":33,"text":"Stored payload","links":[]}';

  afterEach(() => {
    cleanup();
    localStorage.removeItem('oria.feature-hints.v1');
    vi.unstubAllGlobals();
  });

  it('restores tip dismissal and opens the collapsed index on request', async () => {
    vi.stubGlobal('electronAPI', {
      memoryVault: {
        list: async () => ({
          notes: [{ id: 'a', title: 'Alpha', body: 'First note', category: 'project' }],
        }),
      },
    });
    const { unmount } = render(<MemoryStarmapWorkspace language="en" />);
    const drawer = await screen.findByRole('button', { name: /Connection index/ });
    expect(drawer.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /Alpha.*Project/ })).toBeNull();
    fireEvent.click(drawer);
    expect(screen.getByRole('button', { name: /Alpha.*Project/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss tip' }));
    unmount();
    render(<MemoryStarmapWorkspace language="en" />);
    await screen.findByText('First note');
    expect(screen.queryByRole('button', { name: 'Dismiss tip' })).toBeNull();
  });

  it('follows a Markdown wiki link and shows the exact recorded injection in the AI lens', async () => {
    vi.stubGlobal('electronAPI', {
      memoryVault: {
        list: async () => ({
          notes: [
            {
              id: 'a',
              title: 'Alpha',
              body: 'See **[[Beta|the linked preference]]**',
              category: 'project',
            },
            { id: 'b', title: 'Beta', body: 'Human text', category: 'preference' },
          ],
          injections: {
            b: {
              payload,
              tokens: 33,
              confidence: 0.9,
              lastInjectedAt: '2026-12-07T10:00:00Z',
              injectionCount: 2,
              conversationCount: 1,
              contextTokens: 8_000,
            },
          },
        }),
      },
    });
    render(<MemoryStarmapWorkspace language="en" />);
    fireEvent.click(await screen.findByRole('button', { name: 'the linked preference' }));
    expect(screen.getByText('Human text')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'AI view' }));
    const inspector = screen.getByRole('complementary');
    expect(within(inspector).getByRole('heading', { name: 'Beta' })).toBeTruthy();
    expect(inspector.querySelector('pre')?.textContent).toBe(payload);
    expect(within(inspector).getByRole('progressbar').getAttribute('value')).toBe('33');
    fireEvent.click(screen.getByRole('button', { name: 'Hide details panel' }));
    expect(inspector.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Show details panel' }));
    expect(inspector.querySelector('pre')?.textContent).toBe(payload);
  });
});

describe('Starmap model injection provenance', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it('delivers whole JSON rows within the model budget and retains the actual recorded bytes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'oria-starmap-injection-'));
    roots.push(root);
    const note = await saveVaultNote(root, {
      title: 'Project preference',
      body: 'Keep responses brief. [[Design]]',
      category: 'preference',
      userCreated: true,
    });
    const batch = buildVaultInjection([note]);
    expect(estimateContextTokens(batch)).toBeLessThanOrEqual(1200);
    expect(JSON.parse(batch)).toMatchObject({
      id: note.id,
      type: 'preference',
      scope: 'global',
      text: expect.stringContaining('Keep responses brief.'),
      links: ['Design'],
      tokens: estimateContextTokens(batch),
    });
    expect((await listVaultNotes(root)).injections?.[note.id]).toBeUndefined();
    await recordVaultInjection(root, batch, { sessionId: 'session-a', turnId: 'turn-1' });
    await recordVaultInjection(root, batch, { sessionId: 'session-a', turnId: 'turn-1' });
    await recordVaultInjection(root, batch, { sessionId: 'session-a', turnId: 'turn-2' });
    await saveVaultNote(root, { id: note.id, body: 'Edited afterward.', userCreated: true });
    expect((await listVaultNotes(root)).injections?.[note.id]).toMatchObject({
      payload: batch,
      injectionCount: 2,
      conversationCount: 1,
    });

    const many = Array.from({ length: 36 }, (_, i) => ({
      ...note,
      id: 'entry-' + i,
      body: '大量文本。'.repeat(200),
    }));
    const limited = buildVaultInjection(many);
    expect(estimateContextTokens(limited)).toBeLessThanOrEqual(1200);
    const lines = limited.split('\n').map((line) => JSON.parse(line));
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.length).toBeLessThan(many.length);
  });
});
