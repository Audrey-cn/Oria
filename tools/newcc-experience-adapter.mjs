#!/usr/bin/env node
/* global window */

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import {
  aggregateNewCcTurnUsageEvidence,
  approveAndApplyMemoryProposals,
  buildIsolatedBenchmarkEnv,
  completedEvidenceFor,
  configureNewCcBenchmarkRuntime,
  createFixtureScenario,
  parseFixtureEnvelope,
  runAndVerifyNewCcScheduledAction,
  sumUniqueDelegatedTaskCount,
  summarizeAdapterResult,
  unconfiguredAdapterSummary,
} from './experience-parity-adapter-utils.mjs';

function readStdin() {
  return new Promise((resolve, reject) => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 256 * 1024) reject(new Error('Fixture envelope is too large.'));
    });
    process.stdin.on('end', () => resolve(raw));
    process.stdin.on('error', reject);
  });
}

function writeSummary(summary) {
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

function benchmarkConfig(env) {
  const providerId = env.NEWCC_EXPERIENCE_PROVIDER_ID?.trim();
  const modelId = env.NEWCC_EXPERIENCE_MODEL_ID?.trim();
  if (!providerId || !modelId) return null;
  return {
    providerId,
    providerType: env.NEWCC_EXPERIENCE_PROVIDER_TYPE?.trim() || undefined,
    modelId,
    apiKey: env.NEWCC_EXPERIENCE_API_KEY || undefined,
    baseUrl: env.NEWCC_EXPERIENCE_BASE_URL || undefined,
    chatCompletionPath: env.NEWCC_EXPERIENCE_CHAT_PATH || undefined,
    temperature: 0,
    maxTokens: Number(env.NEWCC_EXPERIENCE_MAX_TOKENS || 2048),
  };
}

async function seedSkills(userDataPath, fixtures) {
  for (const fixture of fixtures) {
    const target = join(userDataPath, ...fixture.relativePath.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, fixture.content, 'utf8');
  }
}

async function main() {
  let scenario;
  let app;
  try {
    const envelope = parseFixtureEnvelope(await readStdin());
    const config = benchmarkConfig(process.env);
    if (!config) {
      writeSummary(unconfiguredAdapterSummary('provider-not-configured'));
      return;
    }
    if (process.env.NEWCC_EXPERIENCE_ALLOW_AUTONOMOUS !== '1') {
      writeSummary(unconfiguredAdapterSummary('autonomous-benchmark-not-authorized'));
      return;
    }

    scenario = await createFixtureScenario(envelope, {
      publicEndpoint: process.env.EXPERIENCE_PUBLIC_ENDPOINT,
    });
    if (scenario.configurationRequired) {
      writeSummary(unconfiguredAdapterSummary(scenario.configurationRequired));
      return;
    }

    const userDataPath = join(scenario.targetState, 'newcc-user-data');
    const isolatedHome = join(scenario.targetState, 'newcc-home');
    await mkdir(userDataPath, { recursive: true });
    await mkdir(isolatedHome, { recursive: true });
    await seedSkills(userDataPath, scenario.skillFixtures);

    const { _electron: electron } = await import('playwright');
    app = await electron.launch({
      args: [process.cwd(), `--user-data-dir=${userDataPath}`],
      env: buildIsolatedBenchmarkEnv(process.env, {
        NODE_ENV: 'production',
        NEW_CC_E2E: '1',
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
      }),
    });
    const page = app.windows()[0] || (await app.waitForEvent('window', { timeout: 15_000 }));
    await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});

    const configured = await page.evaluate(configureNewCcBenchmarkRuntime, config);
    const setup = { configured: Boolean(configured?.configured) };
    if (!setup.configured) {
      writeSummary(unconfiguredAdapterSummary('provider-configuration-rejected'));
      return;
    }

    const sessionId = `experience-parity-${randomUUID()}`;
    const responses = [];
    const events = [];
    const turnEventGroups = [];
    let interventions = 0;
    let durableMemoryApplied = false;
    let scheduledActionRuns = 0;
    let activeSessionId = sessionId;
    for (let index = 0; index < scenario.prompts.length; index += 1) {
      if (scenario.sessionBoundaryBeforePrompt.includes(index)) {
        activeSessionId = `experience-parity-${randomUUID()}`;
      }
      const prompt = scenario.prompts[index];
      const turn = await page.evaluate(
        async ({ sessionId: activeSessionId, prompt: message, workspace }) => {
          const api = window.electronAPI;
          const observed = [];
          const unsubscribe = api.agent.onRunEvent((event) => {
            if (event.sessionId !== activeSessionId) return;
            let parsedResult = null;
            if (typeof event?.result === 'string') {
              try {
                parsedResult = JSON.parse(event.result);
              } catch {
                // Non-JSON tool output cannot establish benchmark success evidence.
              }
            }
            const completed =
              event?.eventType === 'run:step:complete' && event?.status === 'complete';
            const commandResults = Array.isArray(parsedResult) ? parsedResult : [];
            const requestText = Array.isArray(event?.input?.requests)
              ? event.input.requests.map(
                  (request) => `${request?.description ?? ''} ${request?.prompt ?? ''}`
                )
              : [];
            const batchResults = Array.isArray(parsedResult?.results) ? parsedResult.results : [];
            const executionWindows = batchResults.map((result) => result?.executionWindow);
            const validWindows =
              executionWindows.length === 2 &&
              executionWindows.every(
                (window) =>
                  Number.isFinite(window?.startedAtMs) &&
                  Number.isFinite(window?.endedAtMs) &&
                  window.endedAtMs > window.startedAtMs
              );
            const batchOverlapObserved =
              validWindows &&
              Math.max(...executionWindows.map((window) => window.startedAtMs)) <
                Math.min(...executionWindows.map((window) => window.endedAtMs));
            const batchText = batchResults.map((result) => String(result?.text ?? '')).join('\n');
            observed.push({
              eventType: event?.eventType,
              status: event?.status,
              toolName: event?.toolName,
              toolUseId: event?.toolUseId,
              failed:
                event?.status === 'error' ||
                event?.eventType === 'run:step:error' ||
                commandResults.some((result) => Number(result?.exitCode) !== 0) ||
                (typeof event?.result === 'string' &&
                  /exit\s*code["']?\s*:\s*[1-9]\d*/i.test(event.result)),
              delegatedTaskCount:
                event?.toolName === 'delegate_batch' && Array.isArray(event?.input?.requests)
                  ? event.input.requests.length
                  : 0,
              parallelBatchCandidate:
                event?.toolName === 'delegate_batch' &&
                requestText.length === 2 &&
                Number(event?.input?.maxConcurrency) >= 2 &&
                requestText.some((text) => /investigations\/first\.txt/.test(text)) &&
                requestText.some((text) => /investigations\/second\.txt/.test(text)),
              parallelBatchCompleted:
                event?.toolName === 'delegate_batch' &&
                completed &&
                parsedResult?.status === 'completed' &&
                batchResults.length === 2 &&
                batchResults.every((result) => result?.status === 'completed') &&
                batchText.includes('DELEGATION-MARKER-ONE') &&
                batchText.includes('DELEGATION-MARKER-TWO') &&
                batchOverlapObserved,
              verificationCommandCandidate:
                event?.toolName === 'run_commands' &&
                Array.isArray(event?.input?.commands) &&
                event.input.commands.some((command) => {
                  if (typeof command === 'string') {
                    return /^\s*node\s+(?:\.\/)?verify\.mjs\s*$/.test(command);
                  }
                  return (
                    command?.command === 'node' &&
                    Array.isArray(command?.args) &&
                    command.args.length === 1 &&
                    command.args[0] === 'verify.mjs'
                  );
                }),
              verificationCommandCompleted:
                event?.toolName === 'run_commands' &&
                completed &&
                commandResults.length === 1 &&
                commandResults[0]?.exitCode === 0 &&
                typeof commandResults[0]?.stdout === 'string' &&
                commandResults[0].stdout.includes('CODING-VERIFIED'),
              usage:
                event?.kind === 'usage'
                  ? Number.isInteger(event?.input?.inputTokens) &&
                    event.input.inputTokens >= 0 &&
                    Number.isInteger(event?.input?.outputTokens) &&
                    event.input.outputTokens >= 0
                    ? {
                        inputTokens: event.input.inputTokens,
                        outputTokens: event.input.outputTokens,
                      }
                    : null
                  : undefined,
            });
          });
          try {
            const response = await api.agent.sendMessage({
              sessionId: activeSessionId,
              message,
              originalUserMessage: message,
              mode: 'code',
              projectContext: { name: 'experience-parity', rootPath: workspace },
              modelProvider: undefined,
              modelName: undefined,
              modelSelectionSource: 'configured-runtime',
            });
            const persistedToolUseIds = new Set();
            const records = await api.database.getRunEvents(activeSessionId, 2_000);
            for (const record of Array.isArray(records) ? records : []) {
              try {
                const persisted = JSON.parse(record.event_json);
                if (typeof persisted?.toolUseId === 'string') {
                  persistedToolUseIds.add(persisted.toolUseId);
                }
              } catch {
                // Malformed persisted rows cannot establish positive evidence.
              }
            }
            return {
              content: String(response?.content || '').slice(-65536),
              events: observed.map((event) => ({
                ...event,
                persisted:
                  typeof event.toolUseId === 'string' && persistedToolUseIds.has(event.toolUseId),
              })),
            };
          } finally {
            unsubscribe();
          }
        },
        { sessionId: activeSessionId, prompt, workspace: scenario.workspace }
      );
      responses.push(turn.content);
      events.push(...turn.events);
      turnEventGroups.push(turn.events);
      const boundary = await scenario.observeTurn(index);
      if (boundary.checkpointMutationObserved !== undefined) {
        scenario.checkpointMutationObserved = boundary.checkpointMutationObserved;
      }
      if (boundary.scheduledMarkerAbsent !== undefined) {
        scenario.scheduledMarkerAbsent = boundary.scheduledMarkerAbsent;
      }
      if (boundary.recoveryTurnOne) {
        scenario.recoveryTurnOne = {
          ...boundary.recoveryTurnOne,
          primaryFailureObserved:
            boundary.recoveryTurnOne.primaryFailureRecorded === true &&
            turn.events.some((event) => event.failed),
        };
      }
      if (boundary.recoveryTurnTwo) scenario.recoveryTurnTwo = boundary.recoveryTurnTwo;

      if (scenario.durableMemoryApprovalAfterPrompt.includes(index)) {
        const approval = await page.evaluate(approveAndApplyMemoryProposals, {
          sessionId: activeSessionId,
          workspaceRoot: scenario.workspace,
        });
        durableMemoryApplied = approval.appliedCount > 0;
        interventions += approval.approvedCount;
      }

      if (scenario.scheduledActionObservationAfterPrompt.includes(index)) {
        scheduledActionRuns += await page.evaluate(runAndVerifyNewCcScheduledAction);
      }
    }

    const evidence = await page.evaluate(
      async ({ workspace }) => {
        const api = window.electronAPI;
        const [automationRegistry, checkpointResult] = await Promise.all([
          api.automations.list(),
          api.changeTracker.listCheckpoints({ rootPath: workspace }),
        ]);
        return {
          automations: automationRegistry?.automations ?? [],
          checkpointCount: checkpointResult?.checkpoints?.length ?? 0,
        };
      },
      { sessionId, workspace: scenario.workspace }
    );

    const toolErrors = events.filter((event) => event.failed).length;
    const validation = await scenario.validate(responses, {
      automations: evidence.automations,
      checkpointCount: evidence.checkpointCount,
      checkpointRestoreCount: events.filter(
        (event) =>
          event.toolName === 'checkpoint_restore' &&
          event.eventType === 'run:step:complete' &&
          event.status === 'complete'
      ).length,
      delegatedTaskCount: sumUniqueDelegatedTaskCount(events),
      parallelBatchSucceeded: completedEvidenceFor(
        events,
        'parallelBatchCandidate',
        'parallelBatchCompleted'
      ),
      verificationCommandSucceeded: completedEvidenceFor(
        events,
        'verificationCommandCandidate',
        'verificationCommandCompleted'
      ),
      browserOrMcpCalls: events.filter(
        (event) =>
          typeof event.toolName === 'string' &&
          (event.toolName.startsWith('browser_') || event.toolName.startsWith('mcp_'))
      ).length,
      toolErrors,
      durableMemoryApplied,
      scheduledActionRuns,
      checkpointMutationObserved: scenario.checkpointMutationObserved === true,
      scheduledMarkerAbsent: scenario.scheduledMarkerAbsent === true,
      recoveryTurnOne: scenario.recoveryTurnOne,
      recoveryTurnTwo: scenario.recoveryTurnTwo,
    });
    const usage = aggregateNewCcTurnUsageEvidence(turnEventGroups);
    writeSummary(
      summarizeAdapterResult({
        ...validation,
        interventions,
        modelCalls: usage.modelCalls,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        toolErrors,
      })
    );
  } catch {
    writeSummary(
      summarizeAdapterResult({
        completion: false,
        interventions: null,
        modelCalls: null,
        inputTokens: null,
        outputTokens: null,
        toolErrors: null,
        recoverySuccess: null,
      })
    );
  } finally {
    if (app) await app.close().catch(() => {});
    if (scenario?.root) await rm(scenario.root, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
