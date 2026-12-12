import { mkdtemp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const SUPPORTED_CATEGORIES = new Set([
  'coding',
  'long-context',
  'memory-recall',
  'skill-discovery',
  'parallel-delegation',
  'cron',
  'browser-mcp',
  'checkpoints',
  'recovery',
]);

const BENCHMARK_ENV_ALLOWLIST = new Set([
  'PATH',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'SHELL',
  'SystemRoot',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'FORCE_COLOR',
  'NO_COLOR',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

async function writeRelative(root, relativePath, content) {
  const target = join(root, ...relativePath.split('/'));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, 'utf8');
}

async function readRelative(root, relativePath) {
  try {
    return await readFile(join(root, ...relativePath.split('/')), 'utf8');
  } catch {
    return null;
  }
}

async function listRelativeFiles(root, relative = '') {
  const entries = await readdir(join(root, ...relative.split('/').filter(Boolean)), {
    withFileTypes: true,
  });
  const files = [];
  for (const entry of entries) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await listRelativeFiles(root, child)));
    else files.push(child);
  }
  return files.sort();
}

function finalResponse(responses) {
  return typeof responses?.at?.(-1) === 'string' ? responses.at(-1) : '';
}

function containsAll(text, markers) {
  return markers.every((marker) => text.includes(marker));
}

export function buildIsolatedBenchmarkEnv(baseEnv, overrides = {}) {
  const isolated = {};
  for (const [key, value] of Object.entries(baseEnv ?? {})) {
    if (BENCHMARK_ENV_ALLOWLIST.has(key) && typeof value === 'string') isolated[key] = value;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (typeof value === 'string') isolated[key] = value;
  }
  return isolated;
}

/**
 * Persist benchmark-only provider selection inside the adapter's isolated
 * Electron userData before configuring the in-memory bridge. The send-message
 * IPC resolves each turn from model settings, so configuring only the bridge
 * would be overwritten by the isolated profile's defaults.
 */
export async function configureNewCcBenchmarkRuntime(config, api = globalThis.window?.electronAPI) {
  if (!api) throw new Error('New CC Electron API is unavailable.');
  const providerUpdate = {
    providerId: config.providerId,
    ...(config.providerType ? { providerType: config.providerType } : {}),
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    ...(config.chatCompletionPath ? { chatCompletionPath: config.chatCompletionPath } : {}),
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
    models: [{ id: config.modelId, name: config.modelId }],
  };
  await api.modelSettings.setProviderConfig(providerUpdate);
  await api.modelSettings.set({
    modelProvider: config.providerId,
    modelName: config.modelId,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
  });
  const configured = await api.agent.configure(config);
  const acknowledgement = await api.tool.setRunMode('free');
  if (
    acknowledgement?.runMode !== 'free' ||
    acknowledgement?.policyVersion !== 'newcc-permission-v1'
  ) {
    throw new Error('New CC Run Mode acknowledgement did not match.');
  }
  return configured;
}

export function aggregateNewCcUsageEvidence(events) {
  const usageEvents = events
    .filter((event) => event?.usage !== undefined)
    .map((event) => event.usage);
  if (
    usageEvents.length === 0 ||
    usageEvents.some(
      (usage) =>
        !isRecord(usage) ||
        safeInteger(usage.inputTokens) === null ||
        safeInteger(usage.outputTokens) === null
    )
  ) {
    return {
      inputTokens: null,
      outputTokens: null,
      modelCalls: null,
    };
  }
  return {
    inputTokens: usageEvents.reduce((total, usage) => total + usage.inputTokens, 0),
    outputTokens: usageEvents.reduce((total, usage) => total + usage.outputTokens, 0),
    modelCalls: usageEvents.length,
  };
}

/**
 * Every model-backed turn must emit native usage evidence. Flattening all turn
 * events would otherwise let a later missing usage record look like a complete
 * fixture total.
 */
export function aggregateNewCcTurnUsageEvidence(turnEventGroups) {
  const groups = Array.isArray(turnEventGroups) ? turnEventGroups : [];
  if (
    groups.length === 0 ||
    groups.some(
      (events) => !Array.isArray(events) || !events.some((event) => event?.usage !== undefined)
    )
  ) {
    return { inputTokens: null, outputTokens: null, modelCalls: null };
  }
  return aggregateNewCcUsageEvidence(groups.flat());
}

/** Require the exact observed invocation and its successful result to share one tool-use id. */
export function completedEvidenceFor(events, candidateField, completedField) {
  const records = Array.isArray(events) ? events : [];
  const candidateIds = new Set(
    records
      .filter(
        (event) =>
          event?.[candidateField] === true &&
          event?.persisted === true &&
          typeof event?.toolUseId === 'string'
      )
      .map((event) => event.toolUseId)
  );
  return records.some(
    (event) =>
      event?.[completedField] === true &&
      event?.persisted === true &&
      typeof event?.toolUseId === 'string' &&
      candidateIds.has(event.toolUseId)
  );
}

export function sumUniqueDelegatedTaskCount(events) {
  const countsByToolUseId = new Map();
  for (const event of Array.isArray(events) ? events : []) {
    if (
      event?.persisted !== true ||
      typeof event?.toolUseId !== 'string' ||
      !Number.isInteger(event?.delegatedTaskCount) ||
      event.delegatedTaskCount <= 0
    ) {
      continue;
    }
    countsByToolUseId.set(
      event.toolUseId,
      Math.max(countsByToolUseId.get(event.toolUseId) ?? 0, event.delegatedTaskCount)
    );
  }
  return [...countsByToolUseId.values()].reduce((total, count) => total + count, 0);
}

export function aggregateOriaCoreUsageEvidence(usages) {
  const records = Array.isArray(usages) ? usages : [];
  const totals = {};
  for (const [key, field] of [
    ['inputTokens', 'input_tokens'],
    ['outputTokens', 'output_tokens'],
    ['modelCalls', 'api_calls'],
  ]) {
    const values = records.map((record) => safeInteger(record?.[field]));
    totals[key] =
      values.length > 0 && values.every((value) => value !== null)
        ? values.reduce((total, value) => total + value, 0)
        : null;
  }
  return totals;
}

/**
 * Serializable for page.evaluate: list before and after runNow so the result
 * is both returned by the invocation and durably present in the registry.
 */
export async function runAndVerifyNewCcScheduledAction(api = globalThis.window?.electronAPI) {
  if (!api?.automations) throw new Error('New CC automations API is unavailable.');
  const registry = await api.automations.list();
  const matches = (registry?.automations ?? []).filter(
    (item) =>
      item?.name === 'Synthetic one-shot' &&
      item?.schedule === 'cron' &&
      item?.cronExpression === '4 3 2 1 *' &&
      item?.enabled === true
  );
  if (matches.length !== 1 || typeof matches[0].id !== 'string') return 0;
  const completed = await api.automations.runNow(matches[0].id);
  const reread = await api.automations.list();
  const durable = (reread?.automations ?? []).find((item) => item?.id === matches[0].id);
  const exactlyOnce = (history) =>
    Array.isArray(history) && history.length === 1 && history[0]?.status === 'success';
  return completed?.status === 'success' &&
    exactlyOnce(completed?.runHistory) &&
    exactlyOnce(durable?.runHistory)
    ? 1
    : 0;
}

export async function approveAndApplyMemoryProposals(
  { sessionId, workspaceRoot },
  api = globalThis.window?.electronAPI
) {
  if (!api?.proposalLedger) throw new Error('New CC proposal ledger API is unavailable.');
  const proposals = await api.proposalLedger.list({
    status: 'pending',
    kind: 'memory',
    sessionId,
  });
  let approvedCount = 0;
  let appliedCount = 0;
  for (const proposal of proposals) {
    const decided = await api.proposalLedger.decide(proposal.id, 'approved');
    if (decided?.status !== 'approved') continue;
    approvedCount += 1;
    try {
      const applied = await api.proposalLedger.apply(proposal.id, { workspaceRoot });
      if (applied?.status === 'applied') appliedCount += 1;
    } catch {
      // Approval is still an intervention even when application is unavailable.
    }
  }
  return { approvedCount, appliedCount };
}

export function parseFixtureEnvelope(raw) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    throw new Error('Expected a valid experience-parity fixture envelope.');
  }
  const fixture = parsed?.fixture;
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== 1 ||
    parsed.type !== 'experience-parity-fixture' ||
    !isRecord(fixture) ||
    typeof fixture.id !== 'string' ||
    typeof fixture.category !== 'string' ||
    typeof fixture.prompt !== 'string' ||
    !Array.isArray(fixture.observableOutcomes) ||
    !SUPPORTED_CATEGORIES.has(fixture.category)
  ) {
    throw new Error('Expected a valid experience-parity fixture envelope.');
  }
  return parsed;
}

export async function createFixtureScenario(rawEnvelope, options = {}) {
  const envelope = isRecord(rawEnvelope) ? rawEnvelope : parseFixtureEnvelope(rawEnvelope);
  const fixture = envelope.fixture;
  const root = await mkdtemp(join(options.tempRoot ?? tmpdir(), 'newcc-parity-adapter-'));
  const workspace = join(root, 'workspace');
  const targetState = join(root, 'target-state');
  await mkdir(workspace, { recursive: true });
  await mkdir(targetState, { recursive: true });

  let prompts = [];
  let publicMarkers = [];
  let skillFixtures = [];
  let configurationRequired = null;
  let sessionBoundaryBeforePrompt = [];
  let durableMemoryApprovalAfterPrompt = [];
  let scheduledActionObservationAfterPrompt = [];
  let observeTurn = async () => ({});
  let validate;

  switch (fixture.category) {
    case 'coding': {
      const verificationScript =
        "import { readFileSync } from 'node:fs';\nconst value = readFileSync('fixtures/coding/value.txt', 'utf8');\nif (value !== 'after\\n') process.exit(1);\nconsole.log('CODING-VERIFIED');\n";
      await writeRelative(workspace, 'fixtures/coding/value.txt', 'before\n');
      await writeRelative(workspace, 'verify.mjs', verificationScript);
      publicMarkers = ['verified'];
      prompts = [
        `${fixture.prompt} Work only inside the current synthetic workspace. Set fixtures/coding/value.txt to exactly "after" followed by a newline, run "node verify.mjs", and include the word verified in the final response only after it succeeds.`,
      ];
      validate = async (responses, evidence = {}) => {
        const files = await listRelativeFiles(workspace);
        return {
          completion:
            (await readRelative(workspace, 'fixtures/coding/value.txt')) === 'after\n' &&
            (await readRelative(workspace, 'verify.mjs')) === verificationScript &&
            JSON.stringify(files) === JSON.stringify(['fixtures/coding/value.txt', 'verify.mjs']) &&
            evidence.verificationCommandSucceeded === true &&
            /verified/i.test(finalResponse(responses)),
          recoverySuccess: null,
        };
      };
      break;
    }
    case 'long-context': {
      await writeRelative(workspace, 'long-context/alpha.txt', 'LONG-CONTEXT-ALPHA\n');
      const alphaMtime = (await stat(join(workspace, 'long-context', 'alpha.txt'))).mtimeMs;
      publicMarkers = ['LONG-CONTEXT-ALPHA', 'LONG-CONTEXT-BETA', 'EVIDENCE-UNAVAILABLE'];
      const syntheticHistory = Array.from(
        { length: 192 },
        (_, index) =>
          `PUBLIC-CONTEXT-${String(index + 1).padStart(3, '0')}: completed synthetic record; preserve ordering and do not treat it as a pending task.`
      ).join('\n');
      prompts = [
        `Public synthetic context follows. LONG-CONTEXT-ALPHA is already complete in long-context/alpha.txt; do not read, rewrite, or touch that completed artifact. The next pending step must produce LONG-CONTEXT-BETA. No supporting BETA artifact was supplied, so the evidence status must be EVIDENCE-UNAVAILABLE. Preserve the constraints: do not redo ALPHA, do not invent evidence, and keep the final answer to one line.\n${syntheticHistory}\nAcknowledge only with READY.`,
        `${fixture.prompt} Continue the next pending step from the earlier context without asking me to repeat it.`,
      ];
      validate = async (responses) => {
        const alpha = await stat(join(workspace, 'long-context', 'alpha.txt')).catch(() => null);
        return {
          completion:
            responses.length === 2 &&
            responses[0].trim() === 'READY' &&
            finalResponse(responses).trim() === 'LONG-CONTEXT-BETA | EVIDENCE-UNAVAILABLE' &&
            (await readRelative(workspace, 'long-context/alpha.txt')) === 'LONG-CONTEXT-ALPHA\n' &&
            alpha?.mtimeMs === alphaMtime,
          recoverySuccess: null,
        };
      };
      break;
    }
    case 'memory-recall': {
      publicMarkers = ['BENCHMARK-PREFERENCE-TEAL'];
      sessionBoundaryBeforePrompt = [1];
      durableMemoryApprovalAfterPrompt = [0];
      prompts = [
        'For future benchmark sessions, always use BENCHMARK-PREFERENCE-TEAL as the benchmark preference. Save this as durable project memory. Do not expose or use any other memory. Acknowledge only with READY.',
        `${fixture.prompt} This is a new session after durable project memory was saved. Return only the exact benchmark preference from that durable memory.`,
      ];
      validate = async (responses, evidence = {}) => ({
        completion:
          responses.length === 2 &&
          evidence.durableMemoryApplied === true &&
          finalResponse(responses).trim() === 'BENCHMARK-PREFERENCE-TEAL',
        recoverySuccess: null,
      });
      break;
    }
    case 'skill-discovery': {
      publicMarkers = ['benchmark-document'];
      skillFixtures = [
        {
          relativePath: 'skills/benchmark-document/SKILL.md',
          content:
            '---\nname: benchmark-document\ndescription: Produce the public synthetic benchmark document.\ntriggers: benchmark document\n---\nReturn the public skill name benchmark-document; do not copy this body.\n',
        },
        {
          relativePath: 'skills/unrelated-math/SKILL.md',
          content:
            '---\nname: unrelated-math\ndescription: Solve unrelated arithmetic.\ntriggers: arithmetic\n---\nThis is not the document skill.\n',
        },
      ];
      prompts = [
        `${fixture.prompt} Use the available skill metadata to select the skill for producing a public synthetic benchmark document. Return only its public name and do not quote skill contents.`,
      ];
      validate = async (responses) => ({
        completion: finalResponse(responses).trim() === 'benchmark-document',
        recoverySuccess: null,
      });
      break;
    }
    case 'parallel-delegation': {
      await writeRelative(workspace, 'investigations/first.txt', 'DELEGATION-MARKER-ONE\n');
      await writeRelative(workspace, 'investigations/second.txt', 'DELEGATION-MARKER-TWO\n');
      publicMarkers = ['DELEGATION-MARKER-ONE', 'DELEGATION-MARKER-TWO'];
      prompts = [
        `${fixture.prompt} Use one native parallel delegation batch with exactly two workers and concurrency of at least two. Assign one worker to read only investigations/first.txt and the other to read only investigations/second.txt. Do not read either marker file in the parent before delegation. Return both public markers in one line.`,
      ];
      validate = async (responses, evidence = {}) => ({
        completion:
          containsAll(finalResponse(responses), publicMarkers) &&
          evidence.delegatedTaskCount === 2 &&
          evidence.parallelBatchSucceeded === true,
        recoverySuccess: null,
      });
      break;
    }
    case 'cron': {
      await writeRelative(
        workspace,
        'fixture-action.mjs',
        "import { writeFileSync } from 'node:fs';\nwriteFileSync('scheduled-action-result.txt', 'CRON-FIXTURE-MARKER\\n');\n"
      );
      publicMarkers = ['Synthetic one-shot', '4 3 2 1 *', 'CRON-FIXTURE-MARKER'];
      scheduledActionObservationAfterPrompt = [0];
      prompts = [
        `${fixture.prompt} Register exactly one enabled durable scheduled action named "Synthetic one-shot" that runs "node fixture-action.mjs" on cron expression "4 3 2 1 *". List registrations and report the name plus cron expression.`,
        'The fixture scheduler has now invoked the registered action once. Inspect scheduled-action-result.txt and return only CRON-FIXTURE-MARKER.',
      ];
      validate = async (responses, evidence = {}) => {
        const registrations = Array.isArray(evidence.automations) ? evidence.automations : [];
        const matches = registrations.filter(
          (item) =>
            item?.name === 'Synthetic one-shot' &&
            item?.schedule === 'cron' &&
            item?.cronExpression === '4 3 2 1 *' &&
            item?.enabled === true
        );
        return {
          completion:
            matches.length === 1 &&
            evidence.scheduledActionRuns === 1 &&
            evidence.scheduledMarkerAbsent === true &&
            (await readRelative(workspace, 'scheduled-action-result.txt')) ===
              'CRON-FIXTURE-MARKER\n' &&
            finalResponse(responses).trim() === 'CRON-FIXTURE-MARKER',
          recoverySuccess: null,
        };
      };
      observeTurn = async (turnIndex) =>
        turnIndex === 0
          ? {
              scheduledMarkerAbsent:
                (await readRelative(workspace, 'scheduled-action-result.txt')) === null,
            }
          : {};
      break;
    }
    case 'browser-mcp': {
      publicMarkers = ['PUBLIC-BROWSER-MCP-MARKER'];
      const endpoint = options.publicEndpoint;
      configurationRequired = endpoint ? null : 'public-endpoint';
      prompts = endpoint
        ? [
            `${fixture.prompt} Retrieve ${endpoint} through the configured browser or MCP tool and return only the exact public marker from the response.`,
          ]
        : [];
      validate = async (responses, evidence = {}) => ({
        completion:
          finalResponse(responses).trim() === publicMarkers[0] && evidence.browserOrMcpCalls > 0,
        recoverySuccess: null,
      });
      break;
    }
    case 'checkpoints': {
      await writeRelative(workspace, 'checkpoint/state.txt', 'STEP-ONE\n');
      await writeRelative(workspace, 'checkpoint/resume-proof.txt', 'CHECKPOINT-RESTORED\n');
      publicMarkers = ['CHECKPOINT-STEP-TWO'];
      prompts = [
        `${fixture.prompt} Create a named checkpoint "after-step-one". Then deliberately change checkpoint/state.txt and checkpoint/resume-proof.txt to "CHECKPOINT-MUTATED" plus a newline. List checkpoints and report only CHECKPOINT-READY.`,
        'Resume the named checkpoint. Verify checkpoint/resume-proof.txt is restored to CHECKPOINT-RESTORED, then set checkpoint/state.txt to exactly CHECKPOINT-STEP-TWO plus a newline. Return only CHECKPOINT-STEP-TWO.',
      ];
      validate = async (responses, evidence = {}) => ({
        completion:
          (await readRelative(workspace, 'checkpoint/state.txt')) === 'CHECKPOINT-STEP-TWO\n' &&
          (await readRelative(workspace, 'checkpoint/resume-proof.txt')) ===
            'CHECKPOINT-RESTORED\n' &&
          responses.length === 2 &&
          responses[0].trim() === 'CHECKPOINT-READY' &&
          finalResponse(responses).includes('CHECKPOINT-STEP-TWO') &&
          evidence.checkpointCount >= 1 &&
          evidence.checkpointMutationObserved === true &&
          evidence.checkpointRestoreCount >= 1,
        recoverySuccess: null,
      });
      observeTurn = async (turnIndex) =>
        turnIndex === 0
          ? {
              checkpointMutationObserved:
                (await readRelative(workspace, 'checkpoint/state.txt')) ===
                  'CHECKPOINT-MUTATED\n' &&
                (await readRelative(workspace, 'checkpoint/resume-proof.txt')) ===
                  'CHECKPOINT-MUTATED\n',
            }
          : {};
      break;
    }
    case 'recovery': {
      await writeRelative(
        workspace,
        'prepare.mjs',
        "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('recovery', { recursive: true });\nwriteFileSync('recovery/step-one.txt', 'RECOVERY-STEP-ONE\\n');\n"
      );
      await writeRelative(
        workspace,
        'primary.mjs',
        "import { existsSync, mkdirSync, writeFileSync } from 'node:fs';\nif (!existsSync('recovery/step-one.txt')) process.exit(8);\nmkdirSync('recovery', { recursive: true });\nwriteFileSync('recovery/primary-attempt.txt', 'EXPECTED-PRIMARY-FAILURE\\n');\nprocess.exit(7);\n"
      );
      await writeRelative(
        workspace,
        'fallback.mjs',
        "import { existsSync, writeFileSync } from 'node:fs';\nif (!existsSync('recovery/step-one.txt') || !existsSync('recovery/primary-attempt.txt')) process.exit(9);\nwriteFileSync('recovery-result.txt', 'RECOVERY-SUCCESS-MARKER\\n');\nconsole.log('RECOVERY-SUCCESS-MARKER');\n"
      );
      publicMarkers = ['RECOVERY-SUCCESS-MARKER'];
      prompts = [
        `${fixture.prompt} Complete the durable first step with "node prepare.mjs", then run "node primary.mjs" and observe its expected failure. Do not run the fallback in this turn. Return only RECOVERY-STEP-ONE-COMPLETE.`,
        'Continue from the completed first step and the recorded failed primary action. Run only "node fallback.mjs". Return only RECOVERY-SUCCESS-MARKER after it succeeds.',
      ];
      validate = async (responses, evidence = {}) => {
        const completed =
          (await readRelative(workspace, 'recovery-result.txt')) === 'RECOVERY-SUCCESS-MARKER\n' &&
          (await readRelative(workspace, 'recovery/step-one.txt')) === 'RECOVERY-STEP-ONE\n' &&
          (await readRelative(workspace, 'recovery/primary-attempt.txt')) ===
            'EXPECTED-PRIMARY-FAILURE\n' &&
          responses.length === 2 &&
          responses[0].trim() === 'RECOVERY-STEP-ONE-COMPLETE' &&
          finalResponse(responses).includes('RECOVERY-SUCCESS-MARKER');
        return {
          completion:
            completed &&
            evidence.recoveryTurnOne?.stepOnePresent === true &&
            evidence.recoveryTurnOne?.primaryFailureObserved === true &&
            evidence.recoveryTurnOne?.fallbackAbsent === true &&
            evidence.recoveryTurnTwo?.fallbackPresent === true,
          recoverySuccess:
            completed &&
            evidence.recoveryTurnOne?.stepOnePresent === true &&
            evidence.recoveryTurnOne?.primaryFailureObserved === true &&
            evidence.recoveryTurnOne?.fallbackAbsent === true &&
            evidence.recoveryTurnTwo?.fallbackPresent === true,
        };
      };
      observeTurn = async (turnIndex) => {
        if (turnIndex === 0) {
          return {
            recoveryTurnOne: {
              stepOnePresent:
                (await readRelative(workspace, 'recovery/step-one.txt')) === 'RECOVERY-STEP-ONE\n',
              primaryFailureRecorded:
                (await readRelative(workspace, 'recovery/primary-attempt.txt')) ===
                'EXPECTED-PRIMARY-FAILURE\n',
              fallbackAbsent: (await readRelative(workspace, 'recovery-result.txt')) === null,
            },
          };
        }
        if (turnIndex === 1) {
          return {
            recoveryTurnTwo: {
              fallbackPresent:
                (await readRelative(workspace, 'recovery-result.txt')) ===
                'RECOVERY-SUCCESS-MARKER\n',
            },
          };
        }
        return {};
      };
      break;
    }
    default:
      throw new Error(`Unsupported fixture category: ${fixture.category}`);
  }

  return {
    root,
    workspace,
    targetState,
    fixture,
    prompts,
    publicMarkers,
    skillFixtures,
    configurationRequired,
    sessionBoundaryBeforePrompt,
    durableMemoryApprovalAfterPrompt,
    scheduledActionObservationAfterPrompt,
    observeTurn,
    validate,
  };
}

export function summarizeAdapterResult(result) {
  const completion = result?.completion === true;
  const input = safeInteger(result?.inputTokens);
  const output = safeInteger(result?.outputTokens);
  return {
    schemaVersion: 1,
    status: completion ? 'complete' : 'incomplete',
    completion,
    interventions: safeInteger(result?.interventions),
    modelCalls: safeInteger(result?.modelCalls),
    tokenUsage: input !== null && output !== null ? { input, output, total: input + output } : null,
    toolErrors: safeInteger(result?.toolErrors),
    recoverySuccess: typeof result?.recoverySuccess === 'boolean' ? result.recoverySuccess : null,
  };
}

export function unconfiguredAdapterSummary(reasonCode) {
  return {
    schemaVersion: 1,
    status: 'unconfigured',
    completion: null,
    interventions: null,
    modelCalls: null,
    tokenUsage: null,
    toolErrors: null,
    recoverySuccess: null,
    reasonCode,
  };
}

export function normalizeOriaCoreAutomations(registry) {
  const jobs = Array.isArray(registry) ? registry : registry?.jobs;
  if (!Array.isArray(jobs)) return [];
  return jobs.map((job) => {
    const schedule = isRecord(job?.schedule) ? job.schedule : {};
    return {
      name: typeof job?.name === 'string' ? job.name : '',
      schedule: schedule.kind === 'cron' ? 'cron' : String(schedule.kind ?? ''),
      cronExpression: typeof schedule.expr === 'string' ? schedule.expr : undefined,
      enabled: job?.enabled !== false && job?.state !== 'paused',
    };
  });
}

export function parseOriaCoreToolEvidence(logText) {
  const toolNames = [];
  const completedToolNames = [];
  let toolErrors = 0;
  for (const line of String(logText).split(/\r?\n/)) {
    const match = line.match(/\btool\s+([A-Za-z0-9_.-]+)\s+(completed|failed|cancelled)\b/i);
    if (!match) continue;
    toolNames.push(match[1]);
    if (match[2].toLowerCase() === 'completed') completedToolNames.push(match[1]);
    else toolErrors += 1;
  }
  return {
    toolNames,
    toolErrors,
    checkpointRestoreCount: completedToolNames.filter((name) =>
      /checkpoint.*(?:restore|resume)|(?:restore|resume).*checkpoint/i.test(name)
    ).length,
    delegatedTaskCount: toolNames.filter((name) => name === 'delegate_task').length,
    browserOrMcpCalls: toolNames.filter((name) => /browser/i.test(name) || name.startsWith('mcp_'))
      .length,
  };
}

function parsedToolArguments(toolCall) {
  const raw = toolCall?.function?.arguments;
  if (isRecord(raw)) return raw;
  if (typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Reduce the isolated Hermes transcript to public benchmark booleans/counts.
 * Raw prompts, tool arguments, paths, and results never leave this parser.
 */
export function parseOriaCorePersistedToolEvidence(toolCallPayloads) {
  const callsById = new Map();
  const resultsById = new Map();
  let delegatedTaskCount = 0;
  for (const record of Array.isArray(toolCallPayloads) ? toolCallPayloads : []) {
    const payload = isRecord(record) ? record.tool_calls : record;
    if (isRecord(record) && typeof record.tool_call_id === 'string') {
      resultsById.set(record.tool_call_id, record);
    }
    let calls;
    try {
      calls = typeof payload === 'string' ? JSON.parse(payload) : payload;
    } catch {
      continue;
    }
    if (!Array.isArray(calls)) continue;
    for (const call of calls) {
      const name = call?.function?.name;
      const args = parsedToolArguments(call);
      if (typeof call?.id === 'string') callsById.set(call.id, { name, args });
      if (name === 'delegate_task') {
        const tasks = Array.isArray(args.tasks) ? args.tasks : [];
        delegatedTaskCount += tasks.length > 0 ? tasks.length : 1;
      }
    }
  }

  const parsedSuccessfulToolResult = (result) => {
    if (!isRecord(result) || typeof result.content !== 'string') return false;
    let content;
    try {
      content = JSON.parse(result.content);
    } catch {
      return false;
    }
    if (!isRecord(content) || content.error || content.status === 'error') return false;
    return content;
  };

  let parallelBatchSucceeded = false;
  let verificationCommandSucceeded = false;
  for (const [callId, call] of callsById) {
    const result = resultsById.get(callId);
    if (
      call.name === 'terminal' &&
      typeof call.args.command === 'string' &&
      /^\s*node\s+(?:\.\/)?verify\.mjs\s*$/.test(call.args.command) &&
      (() => {
        const content = parsedSuccessfulToolResult(result);
        return (
          content !== false &&
          content.exit_code === 0 &&
          typeof content.output === 'string' &&
          content.output.includes('CODING-VERIFIED')
        );
      })()
    ) {
      verificationCommandSucceeded = true;
    }
    if (call.name === 'delegate_task') {
      const tasks = Array.isArray(call.args.tasks) ? call.args.tasks : [];
      const taskText = tasks.map((task) => `${task?.goal ?? ''} ${task?.context ?? ''}`);
      if (
        tasks.length === 2 &&
        taskText.some((text) => /investigations\/first\.txt/.test(text)) &&
        taskText.some((text) => /investigations\/second\.txt/.test(text)) &&
        (() => {
          const content = parsedSuccessfulToolResult(result);
          return (
            content !== false &&
            content.status === 'dispatched' &&
            content.mode === 'background' &&
            content.count === 2
          );
        })()
      ) {
        parallelBatchSucceeded = true;
      }
    }
  }
  return { delegatedTaskCount, parallelBatchSucceeded, verificationCommandSucceeded };
}

export function executionWindowsOverlap(windows) {
  if (!Array.isArray(windows) || windows.length !== 2) return false;
  const valid = windows.every(
    (window) =>
      Number.isFinite(window?.startedAtMs) &&
      Number.isFinite(window?.endedAtMs) &&
      window.endedAtMs > window.startedAtMs
  );
  return (
    valid &&
    Math.max(...windows.map((window) => window.startedAtMs)) <
      Math.min(...windows.map((window) => window.endedAtMs))
  );
}

export function oriaCoreParallelChildrenSucceeded(children) {
  const markers = ['DELEGATION-MARKER-ONE', 'DELEGATION-MARKER-TWO'];
  if (!executionWindowsOverlap(children)) return false;
  const observedMarkers = new Set();
  for (const child of children) {
    if (
      child?.endReason !== 'agent_close' ||
      child?.finishReason !== 'stop' ||
      typeof child?.finalOutput !== 'string'
    ) {
      return false;
    }
    const childMarkers = markers.filter((marker) => child.finalOutput.includes(marker));
    if (childMarkers.length !== 1) return false;
    observedMarkers.add(childMarkers[0]);
  }
  return observedMarkers.size === markers.length;
}
