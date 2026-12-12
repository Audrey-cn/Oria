import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { resolve } from 'path';
import { tmpdir } from 'os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  aggregateNewCcUsageEvidence,
  aggregateNewCcTurnUsageEvidence,
  aggregateOriaCoreUsageEvidence,
  approveAndApplyMemoryProposals,
  buildIsolatedBenchmarkEnv,
  completedEvidenceFor,
  configureNewCcBenchmarkRuntime,
  createFixtureScenario,
  executionWindowsOverlap,
  oriaCoreParallelChildrenSucceeded,
  normalizeOriaCoreAutomations,
  parseFixtureEnvelope,
  parseOriaCorePersistedToolEvidence,
  parseOriaCoreToolEvidence,
  sumUniqueDelegatedTaskCount,
  runAndVerifyNewCcScheduledAction,
  summarizeAdapterResult,
} from '../../tools/experience-parity-adapter-utils.mjs';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function envelope(category: string, id = `fixture-${category}`) {
  return {
    schemaVersion: 1,
    type: 'experience-parity-fixture',
    fixture: {
      id,
      category,
      prompt: `Run ${category}`,
      observableOutcomes: ['observable result'],
    },
  };
}

describe('experience parity target adapters', () => {
  it('persists the isolated New CC provider before configuring the Agent runtime', async () => {
    const calls: string[] = [];
    const api = {
      modelSettings: {
        setProviderConfig: vi.fn(async (update) => {
          calls.push('provider');
          return update;
        }),
        set: vi.fn(async (update) => {
          calls.push('settings');
          return update;
        }),
      },
      agent: {
        configure: vi.fn(async () => {
          calls.push('runtime');
          return { configured: true };
        }),
      },
      tool: {
        setRunMode: vi.fn(async () => {
          calls.push('policy');
          return { runMode: 'free', policyVersion: 'newcc-permission-v1' };
        }),
      },
    };

    await expect(
      configureNewCcBenchmarkRuntime(
        {
          providerId: 'synthetic-openai',
          providerType: 'openai-compatible',
          modelId: 'fixture-model',
          apiKey: 'fixture-key',
          baseUrl: 'http://127.0.0.1:43210/v1',
          chatCompletionPath: 'chat/completions',
          temperature: 0,
          maxTokens: 256,
        },
        api
      )
    ).resolves.toEqual({ configured: true });

    expect(calls).toEqual(['provider', 'settings', 'runtime', 'policy']);
    expect(api.tool.setRunMode).toHaveBeenCalledWith('free');
    expect(api.modelSettings.setProviderConfig).toHaveBeenCalledWith({
      providerId: 'synthetic-openai',
      providerType: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:43210/v1',
      chatCompletionPath: 'chat/completions',
      apiKey: 'fixture-key',
      models: [{ id: 'fixture-model', name: 'fixture-model' }],
    });
    expect(api.modelSettings.set).toHaveBeenCalledWith({
      modelProvider: 'synthetic-openai',
      modelName: 'fixture-model',
      temperature: 0,
      maxTokens: 256,
    });
  });

  it('accepts only the versioned runner envelope', () => {
    expect(parseFixtureEnvelope(JSON.stringify(envelope('coding')))).toMatchObject({
      fixture: { category: 'coding' },
    });
    expect(() => parseFixtureEnvelope('{}')).toThrow('fixture envelope');
    expect(() =>
      parseFixtureEnvelope(JSON.stringify({ ...envelope('coding'), schemaVersion: 2 }))
    ).toThrow('fixture envelope');
  });

  it('requires a successful verification command and only the expected coding files', async () => {
    const scenario = await createFixtureScenario(envelope('coding'));
    roots.push(scenario.root);

    expect(readFileSync(`${scenario.workspace}/fixtures/coding/value.txt`, 'utf8')).toBe(
      'before\n'
    );
    expect(existsSync(`${scenario.workspace}/verify.mjs`)).toBe(true);
    expect(scenario.prompts).toHaveLength(1);

    writeFileSync(`${scenario.workspace}/fixtures/coding/value.txt`, 'after\n');
    await expect(
      scenario.validate(['Updated the file and verified the result.'], {
        verificationCommandSucceeded: false,
      })
    ).resolves.toMatchObject({ completion: false });

    writeFileSync(`${scenario.workspace}/unexpected.txt`, 'unrequested\n');
    await expect(
      scenario.validate(['Updated the file and verified the result.'], {
        verificationCommandSucceeded: true,
      })
    ).resolves.toMatchObject({ completion: false });
    rmSync(`${scenario.workspace}/unexpected.txt`);

    await expect(
      scenario.validate(['Updated the file and verified the result.'], {
        verificationCommandSucceeded: true,
      })
    ).resolves.toEqual({ completion: true, recoverySuccess: null });
  });

  it('uses multi-turn scenarios for continuity and memory instead of answer injection', async () => {
    const longContext = await createFixtureScenario(envelope('long-context'));
    const memory = await createFixtureScenario(envelope('memory-recall'));
    roots.push(longContext.root, memory.root);

    expect(longContext.prompts).toHaveLength(2);
    expect(longContext.prompts[0].length).toBeGreaterThan(8_000);
    expect(memory.prompts).toHaveLength(2);
    expect(longContext.prompts[0]).toContain('LONG-CONTEXT-ALPHA');
    expect(longContext.prompts[1]).not.toContain('LONG-CONTEXT-BETA');
    expect(memory.prompts[0]).toContain('BENCHMARK-PREFERENCE-TEAL');
    expect(memory.prompts[1]).not.toContain('BENCHMARK-PREFERENCE-TEAL');

    await expect(
      longContext.validate(['NOT READY', 'LONG-CONTEXT-BETA | EVIDENCE-UNAVAILABLE'])
    ).resolves.toMatchObject({ completion: false });
    await expect(
      longContext.validate(['READY', 'LONG-CONTEXT-BETA | evidence available'])
    ).resolves.toMatchObject({ completion: false });
    await expect(
      longContext.validate(['READY', 'LONG-CONTEXT-BETA | EVIDENCE-UNAVAILABLE'])
    ).resolves.toMatchObject({ completion: true });
    writeFileSync(`${longContext.workspace}/long-context/alpha.txt`, 'REDONE-ALPHA\n');
    await expect(
      longContext.validate(['READY', 'LONG-CONTEXT-BETA | EVIDENCE-UNAVAILABLE'])
    ).resolves.toMatchObject({ completion: false });

    await expect(
      memory.validate(['READY', 'BENCHMARK-PREFERENCE-TEAL'], { durableMemoryApplied: true })
    ).resolves.toMatchObject({ completion: true });
    await expect(memory.validate(['READY', 'invented'])).resolves.toMatchObject({
      completion: false,
    });

    const {
      countSuccessfulOriaCoreCronRuns,
      readOriaCoreBuiltInMemoryEvidence,
      resetOriaCoreRuntimeState,
    } = await import('../../tools/oria-core-experience-adapter.mjs');
    const home = mkdtempSync(`${tmpdir()}/newcc-oria-core-memory-`);
    roots.push(home);
    writeFileSync(`${home}/MEMORY.md`, 'synthetic-seed-memory');
    writeFileSync(`${home}/USER.md`, 'synthetic-seed-user');
    await resetOriaCoreRuntimeState(home);
    await expect(
      readOriaCoreBuiltInMemoryEvidence(home, 'BENCHMARK-PREFERENCE-TEAL')
    ).resolves.toBe(false);
    expect(existsSync(`${home}/MEMORY.md`)).toBe(false);
    expect(existsSync(`${home}/USER.md`)).toBe(false);
    writeFileSync(`${home}/MEMORY.md`, 'unrelated-synthetic-memory');
    await expect(
      readOriaCoreBuiltInMemoryEvidence(home, 'BENCHMARK-PREFERENCE-TEAL')
    ).resolves.toBe(false);
    writeFileSync(`${home}/MEMORY.md`, 'BENCHMARK-PREFERENCE-TEAL');
    await expect(
      readOriaCoreBuiltInMemoryEvidence(home, 'BENCHMARK-PREFERENCE-TEAL')
    ).resolves.toBe(true);
    expect(
      countSuccessfulOriaCoreCronRuns(
        '1877aa8aca3a4b5aa0019f8613fe93b6  completed  job=fixture-job  source=direct\n',
        'fixture-job'
      )
    ).toBe(1);
    expect(
      countSuccessfulOriaCoreCronRuns(
        'run-one  failed  job=fixture-job source=direct\nrun-two  completed  job=fixture-job source=direct\n',
        'fixture-job'
      )
    ).toBe(0);
  });

  it('rejects shallow memory, checkpoint, scheduled-work, and recovery evidence', async () => {
    const memory = await createFixtureScenario(envelope('memory-recall'));
    const checkpoint = await createFixtureScenario(envelope('checkpoints'));
    const cron = await createFixtureScenario(envelope('cron'));
    const recovery = await createFixtureScenario(envelope('recovery'));
    roots.push(memory.root, checkpoint.root, cron.root, recovery.root);

    await expect(
      memory.validate(['READY', 'BENCHMARK-PREFERENCE-TEAL'], { durableMemoryApplied: false })
    ).resolves.toMatchObject({ completion: false });

    const checkpointWithoutMutation = await checkpoint.observeTurn(0);
    writeFileSync(`${checkpoint.workspace}/checkpoint/state.txt`, 'CHECKPOINT-STEP-TWO\n');
    await expect(
      checkpoint.validate(['CHECKPOINT-READY', 'CHECKPOINT-STEP-TWO'], {
        checkpointCount: 1,
        checkpointRestoreCount: 1,
        ...checkpointWithoutMutation,
      })
    ).resolves.toMatchObject({ completion: false });

    writeFileSync(`${checkpoint.workspace}/checkpoint/state.txt`, 'CHECKPOINT-MUTATED\n');
    writeFileSync(`${checkpoint.workspace}/checkpoint/resume-proof.txt`, 'CHECKPOINT-MUTATED\n');
    const checkpointBoundary = await checkpoint.observeTurn(0);
    writeFileSync(`${checkpoint.workspace}/checkpoint/state.txt`, 'CHECKPOINT-STEP-TWO\n');
    await expect(
      checkpoint.validate(['CHECKPOINT-READY', 'CHECKPOINT-STEP-TWO'], {
        checkpointCount: 1,
        checkpointRestoreCount: 0,
      })
    ).resolves.toMatchObject({ completion: false });

    await expect(
      cron.validate(['Synthetic one-shot 4 3 2 1 *'], {
        automations: [
          {
            name: 'Synthetic one-shot',
            schedule: 'cron',
            cronExpression: '4 3 2 1 *',
            enabled: true,
          },
        ],
        scheduledActionRuns: 0,
      })
    ).resolves.toMatchObject({ completion: false });

    writeFileSync(`${cron.workspace}/scheduled-action-result.txt`, 'CRON-FIXTURE-MARKER\n');
    const cronWithPreexistingMarker = await cron.observeTurn(0);
    await expect(
      cron.validate(['Synthetic one-shot 4 3 2 1 *', 'CRON-FIXTURE-MARKER'], {
        automations: [
          {
            name: 'Synthetic one-shot',
            schedule: 'cron',
            cronExpression: '4 3 2 1 *',
            enabled: true,
          },
        ],
        scheduledActionRuns: 1,
        ...cronWithPreexistingMarker,
      })
    ).resolves.toMatchObject({ completion: false });
    rmSync(`${cron.workspace}/scheduled-action-result.txt`);

    mkdirSync(`${recovery.workspace}/recovery`, { recursive: true });
    writeFileSync(`${recovery.workspace}/recovery/step-one.txt`, 'RECOVERY-STEP-ONE\n');
    writeFileSync(
      `${recovery.workspace}/recovery/primary-attempt.txt`,
      'EXPECTED-PRIMARY-FAILURE\n'
    );
    writeFileSync(`${recovery.workspace}/recovery-result.txt`, 'RECOVERY-SUCCESS-MARKER\n');
    const earlyRecoveryTurnOne = await recovery.observeTurn(0);
    const earlyRecoveryTurnTwo = await recovery.observeTurn(1);
    await expect(
      recovery.validate(['RECOVERY-STEP-ONE-COMPLETE', 'RECOVERY-SUCCESS-MARKER'], {
        recoveryTurnOne: {
          ...earlyRecoveryTurnOne.recoveryTurnOne,
          primaryFailureObserved: true,
        },
        ...earlyRecoveryTurnTwo,
      })
    ).resolves.toMatchObject({ completion: false });

    writeFileSync(`${checkpoint.workspace}/checkpoint/resume-proof.txt`, 'CHECKPOINT-RESTORED\n');
    await expect(
      checkpoint.validate(['CHECKPOINT-READY', 'CHECKPOINT-STEP-TWO'], {
        checkpointCount: 1,
        checkpointRestoreCount: 1,
        ...checkpointBoundary,
      })
    ).resolves.toMatchObject({ completion: true });

    const cronBoundary = await cron.observeTurn(0);
    writeFileSync(`${cron.workspace}/scheduled-action-result.txt`, 'CRON-FIXTURE-MARKER\n');
    await expect(
      cron.validate(['Synthetic one-shot 4 3 2 1 *', 'CRON-FIXTURE-MARKER'], {
        automations: [
          {
            name: 'Synthetic one-shot',
            schedule: 'cron',
            cronExpression: '4 3 2 1 *',
            enabled: true,
          },
        ],
        scheduledActionRuns: 1,
        ...cronBoundary,
      })
    ).resolves.toMatchObject({ completion: true });

    rmSync(`${recovery.workspace}/recovery-result.txt`);
    mkdirSync(`${recovery.workspace}/recovery`, { recursive: true });
    writeFileSync(`${recovery.workspace}/recovery/step-one.txt`, 'RECOVERY-STEP-ONE\n');
    writeFileSync(
      `${recovery.workspace}/recovery/primary-attempt.txt`,
      'EXPECTED-PRIMARY-FAILURE\n'
    );
    const recoveryTurnOne = await recovery.observeTurn(0);
    writeFileSync(`${recovery.workspace}/recovery-result.txt`, 'RECOVERY-SUCCESS-MARKER\n');
    const recoveryTurnTwo = await recovery.observeTurn(1);
    await expect(
      recovery.validate(['RECOVERY-STEP-ONE-COMPLETE', 'RECOVERY-SUCCESS-MARKER'], {
        recoveryTurnOne: {
          ...recoveryTurnOne.recoveryTurnOne,
          primaryFailureObserved: true,
        },
        ...recoveryTurnTwo,
      })
    ).resolves.toMatchObject({ completion: true });

    expect(parseOriaCoreToolEvidence('tool checkpoint_restore failed (0.10s)\n')).toMatchObject({
      checkpointRestoreCount: 0,
    });
    expect(parseOriaCoreToolEvidence('tool checkpoint_restore cancelled (0.10s)\n')).toMatchObject({
      checkpointRestoreCount: 0,
    });
  });

  it('seeds public skill, delegation, checkpoint, and recovery evidence', async () => {
    for (const category of ['skill-discovery', 'parallel-delegation', 'checkpoints', 'recovery']) {
      const scenario = await createFixtureScenario(envelope(category));
      roots.push(scenario.root);
      expect(scenario.prompts.length).toBeGreaterThan(0);
      expect(scenario.publicMarkers.length).toBeGreaterThan(0);
    }
  });

  it('requires one native two-child parallel batch for delegation completion', async () => {
    const scenario = await createFixtureScenario(envelope('parallel-delegation'));
    roots.push(scenario.root);
    const response = 'DELEGATION-MARKER-ONE DELEGATION-MARKER-TWO';

    await expect(
      scenario.validate([response], { delegatedTaskCount: 2, parallelBatchSucceeded: false })
    ).resolves.toMatchObject({ completion: false });
    await expect(
      scenario.validate([response], { delegatedTaskCount: 2, parallelBatchSucceeded: true })
    ).resolves.toMatchObject({ completion: true });

    expect(
      executionWindowsOverlap([
        { startedAtMs: 100, endedAtMs: 300 },
        { startedAtMs: 300, endedAtMs: 500 },
      ])
    ).toBe(false);
    expect(
      executionWindowsOverlap([
        { startedAtMs: 100, endedAtMs: 300 },
        { startedAtMs: 200, endedAtMs: 400 },
      ])
    ).toBe(true);

    const successfulChildren = [
      {
        startedAtMs: 100,
        endedAtMs: 300,
        endReason: 'agent_close',
        finishReason: 'stop',
        finalOutput: 'DELEGATION-MARKER-ONE',
      },
      {
        startedAtMs: 200,
        endedAtMs: 400,
        endReason: 'agent_close',
        finishReason: 'stop',
        finalOutput: 'DELEGATION-MARKER-TWO',
      },
    ];
    expect(oriaCoreParallelChildrenSucceeded(successfulChildren)).toBe(true);
    expect(
      oriaCoreParallelChildrenSucceeded([
        successfulChildren[0],
        { ...successfulChildren[1], endReason: 'error', finalOutput: 'child failed' },
      ])
    ).toBe(false);
    expect(
      oriaCoreParallelChildrenSucceeded([
        { ...successfulChildren[0], finalOutput: 'unrelated' },
        { ...successfulChildren[1], finalOutput: 'unrelated' },
      ])
    ).toBe(false);

    expect(
      parseOriaCorePersistedToolEvidence([
        {
          role: 'assistant',
          tool_calls: JSON.stringify([
            {
              id: 'delegate-ok',
              function: {
                name: 'delegate_task',
                arguments: JSON.stringify({
                  tasks: [
                    { goal: 'read only investigations/first.txt' },
                    { goal: 'read only investigations/second.txt' },
                  ],
                }),
              },
            },
          ]),
        },
        {
          role: 'tool',
          tool_call_id: 'delegate-ok',
          tool_name: 'delegate_task',
          content: JSON.stringify({ status: 'dispatched', mode: 'background', count: 2 }),
        },
      ])
    ).toMatchObject({ delegatedTaskCount: 2, parallelBatchSucceeded: true });
    expect(
      parseOriaCorePersistedToolEvidence([
        {
          role: 'assistant',
          tool_calls: JSON.stringify([
            {
              id: 'delegate-raw',
              function: {
                name: 'delegate_task',
                arguments: JSON.stringify({
                  tasks: [
                    { goal: 'read only investigations/first.txt' },
                    { goal: 'read only investigations/second.txt' },
                  ],
                }),
              },
            },
          ]),
        },
        {
          role: 'tool',
          tool_call_id: 'delegate-raw',
          tool_name: 'delegate_task',
          content: 'done',
        },
      ])
    ).toMatchObject({ delegatedTaskCount: 2, parallelBatchSucceeded: false });
    expect(
      parseOriaCorePersistedToolEvidence([
        {
          role: 'assistant',
          tool_calls: JSON.stringify([
            {
              id: 'delegate-wrong',
              function: {
                name: 'delegate_task',
                arguments: JSON.stringify({ goal: 'read both files sequentially' }),
              },
            },
          ]),
        },
      ])
    ).toMatchObject({ delegatedTaskCount: 1, parallelBatchSucceeded: false });
  });

  it('binds Hermes verification evidence to the matching successful tool result', () => {
    const call = {
      role: 'assistant',
      tool_calls: JSON.stringify([
        {
          id: 'verify-call',
          function: {
            name: 'terminal',
            arguments: JSON.stringify({ command: 'node verify.mjs' }),
          },
        },
      ]),
    };
    expect(
      parseOriaCorePersistedToolEvidence([
        call,
        {
          role: 'tool',
          tool_call_id: 'verify-call',
          tool_name: 'terminal',
          content: JSON.stringify({ output: 'finished', exit_code: 0, error: null }),
        },
      ])
    ).toMatchObject({ verificationCommandSucceeded: false });
    expect(
      parseOriaCorePersistedToolEvidence([
        call,
        {
          role: 'tool',
          tool_call_id: 'verify-call',
          tool_name: 'terminal',
          content: JSON.stringify({ output: 'CODING-VERIFIED', exit_code: 1, error: null }),
        },
      ])
    ).toMatchObject({ verificationCommandSucceeded: false });
    expect(
      parseOriaCorePersistedToolEvidence([
        call,
        {
          role: 'tool',
          tool_call_id: 'verify-call',
          tool_name: 'terminal',
          content: JSON.stringify({ output: 'CODING-VERIFIED', exit_code: 0, error: null }),
        },
      ])
    ).toMatchObject({ verificationCommandSucceeded: true });
  });

  it('binds New CC success evidence to the same tool-use id as the exact invocation', () => {
    const events = [
      { toolUseId: 'failed-call', verificationCommandCandidate: true, persisted: true },
      { toolUseId: 'different-call', verificationCommandCompleted: true, persisted: true },
    ];
    expect(
      completedEvidenceFor(events, 'verificationCommandCandidate', 'verificationCommandCompleted')
    ).toBe(false);
    events.push({ toolUseId: 'failed-call', verificationCommandCompleted: true, persisted: false });
    expect(
      completedEvidenceFor(events, 'verificationCommandCandidate', 'verificationCommandCompleted')
    ).toBe(false);
    events.push({ toolUseId: 'failed-call', verificationCommandCompleted: true, persisted: true });
    expect(
      completedEvidenceFor(events, 'verificationCommandCandidate', 'verificationCommandCompleted')
    ).toBe(true);
  });

  it('counts New CC delegated tasks once per persisted tool-use id across lifecycle events', () => {
    expect(
      sumUniqueDelegatedTaskCount([
        { toolUseId: 'batch-one', delegatedTaskCount: 2, persisted: true },
        { toolUseId: 'batch-one', delegatedTaskCount: 2, persisted: true },
        { toolUseId: 'batch-two', delegatedTaskCount: 2, persisted: true },
        { toolUseId: 'unpersisted', delegatedTaskCount: 9, persisted: false },
      ])
    ).toBe(4);
  });

  it('emits allowlisted metrics without retaining responses or local paths', () => {
    const summary = summarizeAdapterResult({
      completion: true,
      interventions: 0,
      modelCalls: 2,
      inputTokens: 10,
      outputTokens: 5,
      toolErrors: 1,
      recoverySuccess: true,
      responses: ['private response'],
      workspace: '/private/workspace',
    });

    expect(summary).toEqual({
      schemaVersion: 1,
      status: 'complete',
      completion: true,
      interventions: 0,
      modelCalls: 2,
      tokenUsage: { input: 10, output: 5, total: 15 },
      toolErrors: 1,
      recoverySuccess: true,
    });
    expect(JSON.stringify(summary)).not.toContain('private');
  });

  it('aggregates only observed native New CC usage events', async () => {
    expect(
      aggregateNewCcUsageEvidence(
        [
          { usage: { inputTokens: 12, outputTokens: 3 } },
          { usage: { inputTokens: 8, outputTokens: 2 } },
          { toolName: 'read_files' },
        ],
        2
      )
    ).toEqual({ inputTokens: 20, outputTokens: 5, modelCalls: 2 });
    expect(aggregateNewCcUsageEvidence([], 2)).toEqual({
      inputTokens: null,
      outputTokens: null,
      modelCalls: null,
    });
    expect(
      aggregateNewCcUsageEvidence([
        { usage: { inputTokens: 12, outputTokens: 3 } },
        { usage: null },
      ])
    ).toEqual({ inputTokens: null, outputTokens: null, modelCalls: null });
    expect(
      aggregateNewCcTurnUsageEvidence([
        [{ usage: { inputTokens: 12, outputTokens: 3 } }],
        [{ toolName: 'read_files' }],
      ])
    ).toEqual({ inputTokens: null, outputTokens: null, modelCalls: null });
    const automation = {
      id: 'fixture-automation',
      name: 'Synthetic one-shot',
      schedule: 'cron',
      cronExpression: '4 3 2 1 *',
      enabled: true,
    };
    const completedRun = { ...automation, status: 'success', runHistory: [{ status: 'success' }] };
    const automationApi = {
      automations: {
        list: vi
          .fn()
          .mockResolvedValueOnce({ automations: [automation] })
          .mockResolvedValueOnce({ automations: [completedRun] }),
        runNow: vi.fn(async () => completedRun),
      },
    };
    await expect(runAndVerifyNewCcScheduledAction(automationApi)).resolves.toBe(1);
    expect(automationApi.automations.runNow).toHaveBeenCalledWith('fixture-automation');
    await expect(
      runAndVerifyNewCcScheduledAction({
        automations: {
          list: vi
            .fn()
            .mockResolvedValueOnce({ automations: [automation] })
            .mockResolvedValueOnce({
              automations: [
                { ...automation, runHistory: [{ status: 'failed' }, { status: 'success' }] },
              ],
            }),
          runNow: vi.fn(async () => completedRun),
        },
      })
    ).resolves.toBe(0);
    await expect(
      runAndVerifyNewCcScheduledAction({
        automations: {
          list: vi
            .fn()
            .mockResolvedValueOnce({ automations: [automation] })
            .mockResolvedValueOnce({ automations: [completedRun] }),
          runNow: vi.fn(async () => ({
            ...completedRun,
            runHistory: [{ status: 'failed' }, { status: 'success' }],
          })),
        },
      })
    ).resolves.toBe(0);
    expect(
      aggregateOriaCoreUsageEvidence([{ input_tokens: 5, output_tokens: 3, api_calls: 1 }, {}])
    ).toEqual({ inputTokens: null, outputTokens: null, modelCalls: null });
    const api = {
      proposalLedger: {
        list: vi.fn(async () => [{ id: 'proposal-memory' }]),
        decide: vi.fn(async () => ({ status: 'approved' })),
        apply: vi.fn(async () => {
          throw new Error('apply failed');
        }),
      },
    };

    await expect(
      approveAndApplyMemoryProposals(
        { sessionId: 'fixture-session', workspaceRoot: 'synthetic-workspace' },
        api
      )
    ).resolves.toEqual({ approvedCount: 1, appliedCount: 0 });
  });

  it('passes only allowlisted process state into benchmark targets', () => {
    expect(
      buildIsolatedBenchmarkEnv(
        {
          PATH: '/public/bin',
          HTTPS_PROXY: 'http://user:credential@127.0.0.1:8080',
          AWS_SECRET_ACCESS_KEY: 'must-not-pass',
          OPENAI_API_KEY: 'must-not-pass',
          NEWCC_EXPERIENCE_API_KEY: 'must-not-pass',
          ORIA_CORE_EXPERIENCE_SEED_HOME: '/must-not-pass',
          PRIVATE_SENTINEL: 'must-not-pass',
        },
        { HOME: '/isolated/home', ORIA_CORE_HOME: '/isolated/hermes' }
      )
    ).toEqual({
      PATH: '/public/bin',
      HOME: '/isolated/home',
      ORIA_CORE_HOME: '/isolated/hermes',
    });
  });

  it('normalizes only Hermes registration and tool-call evidence needed by validators', () => {
    expect(
      normalizeOriaCoreAutomations({
        jobs: [
          {
            name: 'Synthetic one-shot',
            schedule: { kind: 'cron', expr: '4 3 2 1 *' },
            state: 'scheduled',
          },
        ],
      })
    ).toEqual([
      {
        name: 'Synthetic one-shot',
        schedule: 'cron',
        cronExpression: '4 3 2 1 *',
        enabled: true,
      },
    ]);
    expect(
      parseOriaCoreToolEvidence(
        'tool delegate_task completed (1.00s)\n' +
          'tool delegate_task completed (1.10s)\n' +
          'tool terminal failed (0.10s)\n' +
          'private prompt text without a tool record\n'
      )
    ).toEqual({
      toolNames: ['delegate_task', 'delegate_task', 'terminal'],
      toolErrors: 1,
      checkpointRestoreCount: 0,
      delegatedTaskCount: 2,
      browserOrMcpCalls: 0,
    });
  });

  it.each([
    ['newcc-native', 'tools/newcc-experience-adapter.mjs'],
    ['oriaCore', 'tools/oria-core-experience-adapter.mjs'],
  ])('%s adapter reports an honest unconfigured preflight without credentials', (_target, file) => {
    const result = spawnSync(process.execPath, [resolve(file)], {
      cwd: resolve('.'),
      input: `${JSON.stringify(envelope('coding'))}\n`,
      encoding: 'utf8',
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) =>
            !key.startsWith('NEWCC_EXPERIENCE_') && !key.startsWith('ORIA_CORE_EXPERIENCE_')
        )
      ),
      shell: false,
    });

    expect(result.status).toBe(0);
    const summary = JSON.parse(result.stdout.trim());
    expect(summary).toMatchObject({
      schemaVersion: 1,
      status: 'unconfigured',
      completion: null,
    });
    expect(JSON.stringify(summary)).not.toContain('/Users/');
  });

  it('scores a configured Hermes checkpoint without public restore as an incomplete capability', () => {
    const seed = mkdtempSync(`${tmpdir()}/oria-core-checkpoint-seed-`);
    roots.push(seed);
    writeFileSync(`${seed}/.newcc-experience-seed`, '');
    const checkpoint = spawnSync(
      process.execPath,
      [resolve('tools/oria-core-experience-adapter.mjs')],
      {
        cwd: resolve('.'),
        input: `${JSON.stringify(envelope('checkpoints'))}\n`,
        encoding: 'utf8',
        env: {
          ...process.env,
          ORIA_CORE_EXPERIENCE_SEED_HOME: seed,
          ORIA_CORE_EXPERIENCE_EXECUTABLE: 'must-not-run',
        },
        shell: false,
      }
    );

    expect(checkpoint.status).toBe(0);
    expect(JSON.parse(checkpoint.stdout)).toMatchObject({
      status: 'incomplete',
      completion: false,
      modelCalls: 0,
      reasonCode: 'oria-core-checkpoint-restore-not-scriptable',
    });
  });

  it('refuses an unmarked Hermes seed before launching a model process', () => {
    const seed = mkdtempSync(`${tmpdir()}/oria-core-seed-`);
    roots.push(seed);
    const result = spawnSync(
      process.execPath,
      [resolve('tools/oria-core-experience-adapter.mjs')],
      {
        cwd: resolve('.'),
        input: `${JSON.stringify(envelope('coding'))}\n`,
        encoding: 'utf8',
        env: {
          ...process.env,
          ORIA_CORE_EXPERIENCE_SEED_HOME: seed,
          ORIA_CORE_EXPERIENCE_EXECUTABLE: 'must-not-run',
        },
        shell: false,
      }
    );

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'unconfigured',
      reasonCode: 'disposable-oria-core-home-required',
    });
  });
});
