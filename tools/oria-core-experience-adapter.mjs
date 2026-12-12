#!/usr/bin/env node

import { access, cp, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  aggregateOriaCoreUsageEvidence,
  buildIsolatedBenchmarkEnv,
  createFixtureScenario,
  oriaCoreParallelChildrenSucceeded,
  normalizeOriaCoreAutomations,
  parseFixtureEnvelope,
  parseOriaCorePersistedToolEvidence,
  parseOriaCoreToolEvidence,
  summarizeAdapterResult,
  unconfiguredAdapterSummary,
} from './experience-parity-adapter-utils.mjs';

const MAX_RESPONSE_CHARS = 64 * 1024;
const ORIA_CORE_BUILT_IN_MEMORY_FILES = ['MEMORY.md', 'USER.md'];

function readStdin() {
  return new Promise((resolveInput, reject) => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 256 * 1024) reject(new Error('Fixture envelope is too large.'));
    });
    process.stdin.on('end', () => resolveInput(raw));
    process.stdin.on('error', reject);
  });
}

function writeSummary(summary) {
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

async function seedSkills(oriaCoreHome, fixtures) {
  for (const fixture of fixtures) {
    const relative = fixture.relativePath.replace(/^skills\//, 'skills/');
    const target = join(oriaCoreHome, ...relative.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, fixture.content, 'utf8');
  }
}

function runOriaCore({ command, args, cwd, env, timeoutMs }) {
  return new Promise((resolveRun) => {
    const child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun(result);
    };
    child.stdout.on('data', (chunk) => {
      stdout = `${stdout}${chunk.toString('utf8')}`.slice(-MAX_RESPONSE_CHARS);
    });
    child.stderr.on('data', () => {});
    child.on('error', () => finish({ exitCode: null, stdout: '', timedOut: false }));
    child.on('close', (code) => finish({ exitCode: code, stdout, timedOut: false }));
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish({ exitCode: null, stdout: '', timedOut: true });
    }, timeoutMs);
    timer.unref?.();
  });
}

async function readUsage(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return {};
  }
}

async function readOriaCoreLog(home) {
  try {
    return await readFile(join(home, 'logs', 'agent.log'), 'utf8');
  } catch {
    return '';
  }
}

function appendedLogText(before, after) {
  return after.startsWith(before) ? after.slice(before.length) : after;
}

export async function readOriaCoreBuiltInMemoryEvidence(home, expectedMarker) {
  if (typeof expectedMarker !== 'string' || !expectedMarker) return false;
  for (const relativePath of ORIA_CORE_BUILT_IN_MEMORY_FILES) {
    try {
      const content = await readFile(join(home, relativePath), 'utf8');
      if (content.includes(expectedMarker)) return true;
    } catch {
      // Continue until every built-in durable memory surface has been checked.
    }
  }
  return false;
}

export async function readOriaCoreEvidence(home, memoryMarker) {
  let registry = {};
  let logText = '';
  let checkpointCount = 0;
  let durableMemoryApplied = false;
  try {
    registry = JSON.parse(await readFile(join(home, 'cron', 'jobs.json'), 'utf8'));
  } catch {
    // The fixture may not create any scheduled jobs.
  }
  logText = await readOriaCoreLog(home);
  try {
    checkpointCount = (await readdir(join(home, 'checkpoints'), { withFileTypes: true })).filter(
      (entry) => entry.isDirectory()
    ).length;
  } catch {
    // The checkpoint directory is optional until a checkpoint is created.
  }
  durableMemoryApplied = await readOriaCoreBuiltInMemoryEvidence(home, memoryMarker);
  let persistedToolEvidence = {
    delegatedTaskCount: 0,
    parallelBatchSucceeded: false,
    verificationCommandSucceeded: false,
  };
  let parallelChildEvidenceSucceeded = false;
  try {
    const { default: Database } = await import('better-sqlite3');
    const database = new Database(join(home, 'state.db'), { readonly: true, fileMustExist: true });
    try {
      const rows = database
        .prepare(
          'SELECT role, tool_call_id, tool_calls, tool_name, content, effect_disposition FROM messages WHERE tool_calls IS NOT NULL OR tool_call_id IS NOT NULL'
        )
        .all();
      persistedToolEvidence = parseOriaCorePersistedToolEvidence(rows);
      const children = database
        .prepare(
          `SELECT
             s.started_at AS startedAtMs,
             s.ended_at AS endedAtMs,
             s.end_reason AS endReason,
             s.model_config AS modelConfig,
             (
               SELECT m.content
               FROM messages m
               WHERE m.session_id = s.id AND m.role = 'assistant' AND m.active = 1
               ORDER BY m.timestamp DESC, m.id DESC
               LIMIT 1
             ) AS finalOutput,
             (
               SELECT m.finish_reason
               FROM messages m
               WHERE m.session_id = s.id AND m.role = 'assistant' AND m.active = 1
               ORDER BY m.timestamp DESC, m.id DESC
               LIMIT 1
             ) AS finishReason
           FROM sessions s
           WHERE s.parent_session_id IS NOT NULL`
        )
        .all()
        .filter((row) => {
          try {
            return Boolean(JSON.parse(String(row.modelConfig ?? '{}'))._delegate_from);
          } catch {
            return false;
          }
        });
      parallelChildEvidenceSucceeded = oriaCoreParallelChildrenSucceeded(children);
    } finally {
      database.close();
    }
  } catch {
    // A fixture with no persisted transcript has no positive tool-call evidence.
  }
  return {
    automations: normalizeOriaCoreAutomations(registry),
    checkpointCount,
    durableMemoryApplied,
    ...parseOriaCoreToolEvidence(logText),
    ...persistedToolEvidence,
    parallelChildEvidenceSucceeded,
  };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function countSuccessfulOriaCoreCronRuns(output, jobId) {
  const exactJob = new RegExp(`\\bjob=${escapeRegExp(jobId)}\\b`, 'i');
  const runs = String(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => exactJob.test(line))
    .map((line) => line.split(/\s+/)[1]?.toLowerCase());
  return runs.length === 1 && runs[0] === 'completed' ? 1 : 0;
}

export async function triggerOriaCoreScheduledAction({ command, cwd, env, home, timeoutMs }) {
  let registry;
  try {
    registry = JSON.parse(await readFile(join(home, 'cron', 'jobs.json'), 'utf8'));
  } catch {
    return 0;
  }
  const jobs = Array.isArray(registry) ? registry : registry?.jobs;
  const matches = Array.isArray(jobs)
    ? jobs.filter(
        (job) => job?.name === 'Synthetic one-shot' && typeof (job?.id ?? job?.job_id) === 'string'
      )
    : [];
  if (matches.length !== 1) return 0;
  const jobId = matches[0].id ?? matches[0].job_id;
  const queued = await runOriaCore({
    command,
    args: ['cron', 'run', jobId],
    cwd,
    env,
    timeoutMs,
  });
  if (queued.exitCode !== 0 || queued.timedOut) return 0;
  const ticked = await runOriaCore({
    command,
    args: ['cron', 'tick'],
    cwd,
    env,
    timeoutMs,
  });
  if (ticked.exitCode !== 0 || ticked.timedOut) return 0;
  const history = await runOriaCore({
    command,
    args: ['cron', 'runs', jobId, '--limit', '2'],
    cwd,
    env,
    timeoutMs,
  });
  if (history.exitCode !== 0 || history.timedOut) return 0;
  const successfulRuns = countSuccessfulOriaCoreCronRuns(history.stdout, jobId);
  return successfulRuns === 1 ? successfulRuns : 0;
}

export async function resetOriaCoreRuntimeState(home) {
  for (const relativePath of ['logs', 'sessions', 'cron', 'checkpoints', 'memories']) {
    await rm(join(home, relativePath), { recursive: true, force: true });
  }
  for (const relativePath of ORIA_CORE_BUILT_IN_MEMORY_FILES) {
    await rm(join(home, relativePath), { force: true });
  }
  await rm(join(home, 'state.db'), { force: true });
  await mkdir(join(home, 'logs'), { recursive: true });
}

async function assertNoSymlinks(root) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const target = join(root, entry.name);
    const stat = await lstat(target);
    if (stat.isSymbolicLink()) throw new Error('Oria Core benchmark seed must not contain symlinks.');
    if (stat.isDirectory()) await assertNoSymlinks(target);
  }
}

async function main() {
  let scenario;
  try {
    const envelope = parseFixtureEnvelope(await readStdin());
    const seedHome = process.env.ORIA_CORE_EXPERIENCE_SEED_HOME?.trim();
    if (!seedHome) {
      writeSummary(unconfiguredAdapterSummary('isolated-oria-core-home-not-configured'));
      return;
    }
    try {
      await access(join(resolve(seedHome), '.newcc-experience-seed'));
      await assertNoSymlinks(resolve(seedHome));
    } catch {
      writeSummary(unconfiguredAdapterSummary('disposable-oria-core-home-required'));
      return;
    }
    scenario = await createFixtureScenario(envelope, {
      publicEndpoint: process.env.EXPERIENCE_PUBLIC_ENDPOINT,
    });
    if (scenario.configurationRequired) {
      writeSummary(unconfiguredAdapterSummary(scenario.configurationRequired));
      return;
    }
    if (scenario.fixture.category === 'checkpoints') {
      writeSummary({
        ...summarizeAdapterResult({
          completion: false,
          interventions: 0,
          modelCalls: 0,
          inputTokens: 0,
          outputTokens: 0,
          toolErrors: 0,
          recoverySuccess: false,
        }),
        reasonCode: 'oria-core-checkpoint-restore-not-scriptable',
      });
      return;
    }

    const runHome = join(scenario.targetState, 'oria-core-home');
    await cp(resolve(seedHome), runHome, { recursive: true, force: false, errorOnExist: true });
    await resetOriaCoreRuntimeState(runHome);
    await seedSkills(runHome, scenario.skillFixtures);
    const command = process.env.ORIA_CORE_EXPERIENCE_EXECUTABLE || 'oriaCore';
    const isolatedHome = join(runHome, 'home');
    await mkdir(isolatedHome, { recursive: true });
    const timeoutMs = Number(process.env.ORIA_CORE_EXPERIENCE_TIMEOUT_MS || 120_000);
    const responses = [];
    const usages = [];
    let toolErrors = 0;
    let scheduledActionRuns = 0;
    let scheduledUsageUnknown = false;
    let checkpointMutationObserved = false;
    let scheduledMarkerAbsent = false;
    let recoveryTurnOne;
    let recoveryTurnTwo;
    const targetEnv = buildIsolatedBenchmarkEnv(process.env, {
      ORIA_CORE_HOME: runHome,
      HOME: isolatedHome,
      USERPROFILE: isolatedHome,
    });

    for (let index = 0; index < scenario.prompts.length; index += 1) {
      const usagePath = join(scenario.targetState, `usage-${index}.json`);
      const args = [
        ...(index > 0 && !scenario.sessionBoundaryBeforePrompt.includes(index)
          ? ['--continue']
          : []),
        '--no-restore-cwd',
        '--usage-file',
        usagePath,
        '--oneshot',
        scenario.prompts[index],
      ];
      if (process.env.ORIA_CORE_EXPERIENCE_MODEL) {
        args.unshift('--model', process.env.ORIA_CORE_EXPERIENCE_MODEL);
      }
      if (process.env.ORIA_CORE_EXPERIENCE_PROVIDER) {
        args.unshift('--provider', process.env.ORIA_CORE_EXPERIENCE_PROVIDER);
      }
      const logBefore = await readOriaCoreLog(runHome);
      const run = await runOriaCore({
        command,
        args,
        cwd: scenario.workspace,
        env: targetEnv,
        timeoutMs,
      });
      const usage = await readUsage(usagePath);
      const turnTools = parseOriaCoreToolEvidence(
        appendedLogText(logBefore, await readOriaCoreLog(runHome))
      );
      usages.push(usage);
      responses.push(run.stdout.trim());
      toolErrors += turnTools.toolErrors;
      const boundary = await scenario.observeTurn(index);
      if (boundary.checkpointMutationObserved !== undefined) {
        checkpointMutationObserved = boundary.checkpointMutationObserved;
      }
      if (boundary.scheduledMarkerAbsent !== undefined) {
        scheduledMarkerAbsent = boundary.scheduledMarkerAbsent;
      }
      if (boundary.recoveryTurnOne) {
        recoveryTurnOne = {
          ...boundary.recoveryTurnOne,
          primaryFailureObserved:
            boundary.recoveryTurnOne.primaryFailureRecorded === true && turnTools.toolErrors > 0,
        };
      }
      if (boundary.recoveryTurnTwo) recoveryTurnTwo = boundary.recoveryTurnTwo;
      if (scenario.scheduledActionObservationAfterPrompt.includes(index)) {
        scheduledUsageUnknown = true;
        scheduledActionRuns += await triggerOriaCoreScheduledAction({
          command,
          cwd: scenario.workspace,
          env: targetEnv,
          home: runHome,
          timeoutMs,
        });
      }
    }

    const persisted = await readOriaCoreEvidence(runHome, scenario.publicMarkers[0]);
    const validation = await scenario.validate(responses, {
      automations: persisted.automations,
      checkpointCount: persisted.checkpointCount,
      checkpointRestoreCount: persisted.checkpointRestoreCount,
      delegatedTaskCount: persisted.delegatedTaskCount,
      parallelBatchSucceeded:
        persisted.parallelBatchSucceeded && persisted.parallelChildEvidenceSucceeded,
      verificationCommandSucceeded: persisted.verificationCommandSucceeded,
      browserOrMcpCalls: persisted.browserOrMcpCalls,
      toolErrors,
      durableMemoryApplied: persisted.durableMemoryApplied,
      scheduledActionRuns,
      checkpointMutationObserved,
      scheduledMarkerAbsent,
      recoveryTurnOne,
      recoveryTurnTwo,
    });
    const usage = aggregateOriaCoreUsageEvidence(scheduledUsageUnknown ? [...usages, null] : usages);
    writeSummary(
      summarizeAdapterResult({
        ...validation,
        interventions: 0,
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
    if (scenario?.root) await rm(scenario.root, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
