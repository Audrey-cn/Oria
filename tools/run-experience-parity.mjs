#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const TARGETS = ['newcc-native', 'oriaCore'];
const STATUS_VALUES = new Set(['complete', 'incomplete', 'unconfigured']);
const PREFERENCE_VALUES = new Set(['newcc-native', 'oriaCore', 'tie']);
const DEFAULT_COMPLETION_GAP_THRESHOLD = 0.05;
const MAX_CAPTURE_CHARS = 64 * 1024;
const PRIVATE_KEY_PATTERN =
  /^(?:api[_-]?key|authorization|password|secret|credential|cookie|access[_-]?token|refresh[_-]?token|token|session(?:content|data)?|memory(?:content|data)?)$/i;
const HOME_PATH_PATTERN =
  /(?:^|[\s"'])(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+)/;
const ABSOLUTE_PATH_PATTERN = /(?:^|[\s"'=:(])(?:\/(?!\/)[A-Za-z0-9._-]+(?:\/|$)|[A-Za-z]:\\)/;
const HOME_EXPRESSION_PATTERN =
  /(?:^|[\s"'=:(])~(?:[\\/]|$)|\$HOME(?:[\\/]|$)|\$\{HOME\}|%(?:USERPROFILE|HOME)%|%HOMEDRIVE%%HOMEPATH%|\$env:(?:USERPROFILE|HOME)\b/i;
const CREDENTIAL_STRING_PATTERN =
  /Bearer\s+[^\s,;]+|\bsk-[A-Za-z0-9._-]+\b|\b(?:token|password|secret|api[_-]?key)\s*[:=]\s*[^\s,;]+/i;
const FILESYSTEM_URI_PATTERN = /\b(?:file|smb):\/\/[^\s]+/i;
const WINDOWS_UNC_PATTERN = /(?:^|[\s"'=:(])\\\\[^\\\s]+\\[^\\\s]+/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function safeInteger(value) {
  const number = safeNumber(value);
  return number !== null && Number.isInteger(number) ? number : null;
}

function redactString(value) {
  return value
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9._-]+\b/g, '[REDACTED]')
    .replace(
      /\b(token|password|secret|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi,
      (_match, label) => `${label}=[REDACTED]`
    )
    .replace(/\/Users\/[^/\s]+/g, '[HOME_PATH_REDACTED]')
    .replace(/\/home\/[^/\s]+/g, '[HOME_PATH_REDACTED]')
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, '[HOME_PATH_REDACTED]');
}

export function redactSensitive(value, seen = new WeakSet()) {
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item, seen));
  if (!isRecord(value)) return value;
  if (seen.has(value)) return '[REDACTED:CIRCULAR]';
  seen.add(value);
  const output = {};
  for (const [key, nested] of Object.entries(value)) {
    output[key] = PRIVATE_KEY_PATTERN.test(key) ? '[REDACTED]' : redactSensitive(nested, seen);
  }
  seen.delete(value);
  return output;
}

export function assertPrivacySafeManifest(manifest) {
  const visit = (value, path = 'manifest') => {
    if (typeof value === 'string') {
      if (HOME_PATH_PATTERN.test(value)) {
        throw new Error(`Manifest contains an absolute home path at ${path}.`);
      }
      if (ABSOLUTE_PATH_PATTERN.test(value)) {
        throw new Error(`Manifest contains an absolute path at ${path}.`);
      }
      if (HOME_EXPRESSION_PATTERN.test(value)) {
        throw new Error(`Manifest contains a private home expression at ${path}.`);
      }
      if (CREDENTIAL_STRING_PATTERN.test(value)) {
        throw new Error(`Manifest contains a credential-shaped string at ${path}.`);
      }
      if (FILESYSTEM_URI_PATTERN.test(value)) {
        throw new Error(`Manifest contains a filesystem URI at ${path}.`);
      }
      if (WINDOWS_UNC_PATTERN.test(value)) {
        throw new Error(`Manifest contains a Windows network path at ${path}.`);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, `${path}[${index}]`));
      return;
    }
    if (!isRecord(value)) return;
    for (const [key, nested] of Object.entries(value)) {
      if (PRIVATE_KEY_PATTERN.test(key)) {
        throw new Error(`Manifest contains a private field at ${path}.${key}.`);
      }
      visit(nested, `${path}.${key}`);
    }
  };
  if (!isRecord(manifest) || !Array.isArray(manifest.fixtures)) {
    throw new Error('Manifest must contain a fixtures array.');
  }
  if (manifest.fixtures.length === 0) {
    throw new Error('Manifest must contain at least one fixture.');
  }
  visit(manifest);
  const fixtureIds = new Set();
  const categories = new Set();
  for (const fixture of manifest.fixtures) {
    if (
      !isRecord(fixture) ||
      typeof fixture.id !== 'string' ||
      !fixture.id.trim() ||
      typeof fixture.category !== 'string' ||
      !fixture.category.trim() ||
      typeof fixture.prompt !== 'string' ||
      !fixture.prompt.trim() ||
      !Array.isArray(fixture.observableOutcomes) ||
      fixture.observableOutcomes.length === 0 ||
      fixture.observableOutcomes.some((outcome) => typeof outcome !== 'string' || !outcome.trim())
    ) {
      throw new Error(
        'Every fixture must define id, category, prompt, and at least one observable outcome.'
      );
    }
    if (fixtureIds.has(fixture.id)) throw new Error(`Duplicate fixture id: ${fixture.id}`);
    if (categories.has(fixture.category)) {
      throw new Error(`Duplicate category: ${fixture.category}`);
    }
    fixtureIds.add(fixture.id);
    categories.add(fixture.category);
  }
  return manifest;
}

export function terminateProcessTree(child, options = {}) {
  const platform = options.platform ?? process.platform;
  const processKill = options.processKill ?? process.kill.bind(process);
  const schedule = options.schedule ?? ((callback) => setTimeout(callback, 100));
  const spawnProcess = options.spawnProcess ?? spawn;
  const pid = child?.pid;
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (platform === 'win32') {
    let fallbackStarted = false;
    const fallback = () => {
      if (fallbackStarted) return;
      fallbackStarted = true;
      child.kill?.('SIGTERM');
      const killTimer = schedule(() => child.kill?.('SIGKILL'));
      killTimer?.unref?.();
    };
    try {
      const taskkill = spawnProcess('taskkill', ['/pid', String(pid), '/T', '/F'], {
        shell: false,
        stdio: 'ignore',
        windowsHide: true,
      });
      if (typeof taskkill?.once !== 'function') fallback();
      else {
        taskkill.once('error', fallback);
        taskkill.once('close', (code) => {
          if (code !== 0) fallback();
        });
      }
    } catch {
      fallback();
    }
    return;
  }

  try {
    processKill(-pid, 'SIGTERM');
  } catch {
    child.kill?.('SIGTERM');
  }
  const killTimer = schedule(() => {
    try {
      processKill(-pid, 'SIGKILL');
    } catch {
      child.kill?.('SIGKILL');
    }
  });
  killTimer?.unref?.();
}

function emptyRun(fixture, target, status) {
  return {
    fixtureId: fixture.id,
    category: fixture.category,
    target,
    status,
    completion: status === 'unconfigured' ? null : false,
    interventions: null,
    wallTimeMs: null,
    modelCalls: null,
    tokenUsage: null,
    toolErrors: null,
    recoverySuccess: null,
    timedOut: false,
  };
}

function normalizeTokenUsage(value) {
  if (!isRecord(value)) return null;
  const input = safeInteger(value.input);
  const output = safeInteger(value.output);
  const total = safeInteger(value.total);
  if (input === null || output === null || total === null) return null;
  return { input, output, total };
}

function parseMetricSummary(stdout) {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const value = JSON.parse(lines[index]);
      if (isRecord(value) && value.schemaVersion === 1 && STATUS_VALUES.has(value.status)) {
        return value;
      }
    } catch {
      // Raw command output is intentionally discarded rather than reported.
    }
  }
  return null;
}

function appendBounded(current, chunk) {
  const next = `${current}${chunk.toString('utf8')}`;
  return next.length <= MAX_CAPTURE_CHARS ? next : next.slice(next.length - MAX_CAPTURE_CHARS);
}

export async function runFixture({ fixture, target, invocation, timeoutMs = 120_000 }) {
  if (!TARGETS.includes(target)) throw new Error('Unsupported experience-parity target.');
  if (!invocation) return emptyRun(fixture, target, 'unconfigured');
  if (
    typeof invocation.command !== 'string' ||
    !invocation.command.trim() ||
    !Array.isArray(invocation.args) ||
    invocation.args.some((arg) => typeof arg !== 'string')
  ) {
    throw new Error('Benchmark invocation must provide a command and string args array.');
  }

  const startedAt = performance.now();
  let stdout = '';
  let timedOut = false;
  let spawnFailed = false;
  const child = spawn(invocation.command, invocation.args, {
    cwd: invocation.cwd ?? process.cwd(),
    env: invocation.env ?? process.env,
    shell: false,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    stdout = appendBounded(stdout, chunk);
  });
  child.stderr.on('data', () => {
    // Drain and intentionally discard stderr to avoid retaining private output.
  });
  // A child may exit before consuming the fixture. Stdout remains the authority
  // for determining an incomplete run; ignore only the broken input pipe.
  child.stdin.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error;
  });
  child.stdin.end(
    `${JSON.stringify({
      schemaVersion: 1,
      type: 'experience-parity-fixture',
      fixture: {
        id: fixture.id,
        category: fixture.category,
        prompt: fixture.prompt,
        observableOutcomes: fixture.observableOutcomes,
      },
    })}\n`
  );

  const exitCode = await new Promise((resolveClose) => {
    let resolved = false;
    const finish = (code) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      resolveClose(code);
    };
    child.on('error', () => {
      spawnFailed = true;
      finish(null);
    });
    child.on('close', finish);
    const timer = setTimeout(
      () => {
        timedOut = true;
        terminateProcessTree(child);
        const fallback = setTimeout(() => finish(null), 500);
        fallback.unref?.();
      },
      Math.max(1, timeoutMs)
    );
    timer.unref?.();
  });

  const wallTimeMs = Math.max(0, Math.round(performance.now() - startedAt));
  const summary = !timedOut && !spawnFailed && exitCode === 0 ? parseMetricSummary(stdout) : null;
  stdout = '';
  if (!summary) {
    return {
      ...emptyRun(fixture, target, 'incomplete'),
      wallTimeMs,
      timedOut,
      reasonCode: timedOut ? 'timeout' : spawnFailed ? 'spawn-error' : 'missing-metrics',
    };
  }

  if (summary.status === 'unconfigured') {
    const reasonCode =
      typeof summary.reasonCode === 'string' && /^[a-z0-9-]{1,64}$/.test(summary.reasonCode)
        ? summary.reasonCode
        : 'adapter-unconfigured';
    return {
      ...emptyRun(fixture, target, 'unconfigured'),
      reasonCode,
    };
  }

  const complete = summary.status === 'complete' && summary.completion === true;
  return {
    fixtureId: fixture.id,
    category: fixture.category,
    target,
    status: complete ? 'complete' : 'incomplete',
    completion: complete,
    interventions: safeInteger(summary.interventions),
    wallTimeMs,
    modelCalls: safeInteger(summary.modelCalls),
    tokenUsage: normalizeTokenUsage(summary.tokenUsage),
    toolErrors: safeInteger(summary.toolErrors),
    recoverySuccess: typeof summary.recoverySuccess === 'boolean' ? summary.recoverySuccess : null,
    timedOut: false,
  };
}

function aggregateKnown(runs, key) {
  if (runs.length === 0 || runs.some((run) => typeof run[key] !== 'number')) return null;
  return runs.reduce((total, run) => total + run[key], 0);
}

export function aggregateReports(runs, { userPreference = null } = {}) {
  if (userPreference !== null && !PREFERENCE_VALUES.has(userPreference)) {
    throw new Error('User preference must be newcc-native, oriaCore, tie, or null.');
  }
  const configured = runs.filter((run) => run.status !== 'unconfigured');
  const complete = configured.filter((run) => run.status === 'complete').length;
  const allTokensKnown =
    configured.length > 0 && configured.every((run) => normalizeTokenUsage(run.tokenUsage));
  const recoveryRuns = configured.filter((run) => run.category === 'recovery');
  const recoveryKnown =
    recoveryRuns.length > 0 &&
    recoveryRuns.every((run) => typeof run.recoverySuccess === 'boolean');
  return {
    configuredRuns: configured.length,
    unconfiguredRuns: runs.length - configured.length,
    completionRate: configured.length > 0 ? complete / configured.length : null,
    interventions: aggregateKnown(configured, 'interventions'),
    wallTimeMs: aggregateKnown(configured, 'wallTimeMs'),
    modelCalls: aggregateKnown(configured, 'modelCalls'),
    tokenUsage: allTokensKnown
      ? configured.reduce(
          (total, run) => ({
            input: total.input + run.tokenUsage.input,
            output: total.output + run.tokenUsage.output,
            total: total.total + run.tokenUsage.total,
          }),
          { input: 0, output: 0, total: 0 }
        )
      : null,
    toolErrors: aggregateKnown(configured, 'toolErrors'),
    recoverySuccess: recoveryKnown
      ? recoveryRuns.every((run) => run.recoverySuccess === true)
      : null,
    userPreference,
  };
}

function unique(values) {
  return [...new Set(values)];
}

function expectedFixtureIdsFromManifest(manifest) {
  if (!isRecord(manifest) || !Array.isArray(manifest.fixtures)) return [];
  return manifest.fixtures
    .map((fixture) => (isRecord(fixture) && typeof fixture.id === 'string' ? fixture.id : null))
    .filter(Boolean);
}

function fixtureCoverageReasonCodes(runs, expectedFixtureIds) {
  const reasons = [];
  for (const target of TARGETS) {
    const targetRuns = runs.filter((run) => run.target === target);
    const fixtureIds = targetRuns.map((run) => run.fixtureId);
    for (const fixtureId of expectedFixtureIds) {
      if (!fixtureIds.includes(fixtureId)) {
        reasons.push(`missing-${target}-${fixtureId}`);
      }
    }
    for (const fixtureId of unique(fixtureIds)) {
      const count = fixtureIds.filter((id) => id === fixtureId).length;
      if (count > 1) reasons.push(`duplicate-${target}-${fixtureId}`);
      if (!expectedFixtureIds.includes(fixtureId))
        reasons.push(`unexpected-${target}-${fixtureId}`);
    }
  }
  return reasons;
}

export function evaluateLiveParityAcceptance(
  runs,
  { manifest = null, completionGapThreshold = DEFAULT_COMPLETION_GAP_THRESHOLD } = {}
) {
  const reasonCodes = [];
  const expectedFixtureIds = expectedFixtureIdsFromManifest(manifest);
  const byTarget = Object.fromEntries(
    TARGETS.map((target) => [target, runs.filter((run) => run.target === target)])
  );

  for (const target of TARGETS) {
    if (byTarget[target].length === 0) reasonCodes.push(`missing-target-${target}`);
  }
  if (expectedFixtureIds.length === 0) reasonCodes.push('missing-fixture-manifest');
  reasonCodes.push(...fixtureCoverageReasonCodes(runs, expectedFixtureIds));
  if (runs.some((run) => run.status === 'unconfigured')) {
    reasonCodes.push('unconfigured-runs-present');
  }

  const targetSummaries = Object.fromEntries(
    TARGETS.map((target) => [target, aggregateReports(byTarget[target])])
  );
  const newCcSummary = targetSummaries['newcc-native'];
  const oriaCoreSummary = targetSummaries.oriaCore;
  const newCcCompletion = newCcSummary.completionRate;
  const oriaCoreCompletion = oriaCoreSummary.completionRate;

  if (newCcCompletion === null || oriaCoreCompletion === null) {
    reasonCodes.push('completion-rate-unmeasured');
  }
  if (
    byTarget['newcc-native'].some(
      (run) =>
        run.status !== 'unconfigured' &&
        (typeof run.toolErrors !== 'number' || typeof run.modelCalls !== 'number')
    ) ||
    byTarget.oriaCore.some(
      (run) =>
        run.status !== 'unconfigured' &&
        (typeof run.toolErrors !== 'number' || typeof run.modelCalls !== 'number')
    )
  ) {
    reasonCodes.push('safety-metrics-unmeasured');
  }

  if (reasonCodes.length > 0) {
    return {
      status: 'blocked',
      completionGap: null,
      completionGapThreshold,
      reasonCodes: unique(reasonCodes),
    };
  }

  const completionGap = Math.abs(newCcCompletion - oriaCoreCompletion);
  const failureCodes = [];
  if (completionGap > completionGapThreshold) failureCodes.push('completion-gap-exceeded');
  if (newCcSummary.toolErrors > oriaCoreSummary.toolErrors) {
    failureCodes.push('newcc-tool-error-regression');
  }
  if (byTarget['newcc-native'].some((run) => run.timedOut === true)) {
    failureCodes.push('newcc-timeout-regression');
  }
  const newCcRecoveryRuns = byTarget['newcc-native'].filter((run) => run.category === 'recovery');
  if (newCcRecoveryRuns.length > 0) {
    if (newCcRecoveryRuns.some((run) => run.recoverySuccess !== true)) {
      failureCodes.push('newcc-recovery-regression');
    }
  }

  return {
    status: failureCodes.length > 0 ? 'failed' : 'passed',
    completionGap,
    completionGapThreshold,
    reasonCodes: failureCodes,
  };
}

export async function runExperienceParity({
  manifest,
  targets,
  timeoutMs = 120_000,
  userPreference = null,
}) {
  assertPrivacySafeManifest(manifest);
  const runs = [];
  for (const target of TARGETS) {
    if (!(target in targets)) continue;
    for (const fixture of manifest.fixtures) {
      runs.push(await runFixture({ fixture, target, invocation: targets[target], timeoutMs }));
    }
  }
  return {
    schemaVersion: 1,
    manifestId: typeof manifest.id === 'string' ? manifest.id : 'experience-parity',
    runs,
    acceptance: evaluateLiveParityAcceptance(runs, { manifest }),
    summary: {
      ...aggregateReports(runs, { userPreference }),
      byTarget: Object.fromEntries(
        TARGETS.filter((target) => runs.some((run) => run.target === target)).map((target) => [
          target,
          aggregateReports(
            runs.filter((run) => run.target === target),
            { userPreference: null }
          ),
        ])
      ),
    },
  };
}

function parseArgs(args) {
  const parsed = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) parsed[key] = true;
    else {
      parsed[key] = value;
      index += 1;
    }
  }
  return parsed;
}

function parseInvocation(command, argsJson) {
  if (!command) return null;
  let args = [];
  if (argsJson) {
    const parsed = JSON.parse(argsJson);
    if (!Array.isArray(parsed) || parsed.some((arg) => typeof arg !== 'string')) {
      throw new Error('Benchmark args JSON must be an array of strings.');
    }
    args = parsed;
  }
  return { command, args };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const bundledAdapters = args['bundled-adapters'] === true;
  const manifestPath = resolve(
    String(args.manifest ?? 'tests/fixtures/experience-parity/manifest.json')
  );
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const selected = String(args.target ?? 'all');
  if (!['all', ...TARGETS].includes(selected)) {
    throw new Error('Unsupported experience-parity target.');
  }
  const targets = {};
  if (selected === 'all' || selected === 'newcc-native') {
    targets['newcc-native'] = bundledAdapters
      ? {
          command: process.execPath,
          args: [resolve('tools/newcc-experience-adapter.mjs')],
        }
      : parseInvocation(
          args['newcc-command'] ?? process.env.NEWCC_EXPERIENCE_COMMAND,
          args['newcc-args-json'] ?? process.env.NEWCC_EXPERIENCE_ARGS_JSON
        );
  }
  if (selected === 'all' || selected === 'oriaCore') {
    targets.oriaCore = bundledAdapters
      ? {
          command: process.execPath,
          args: [resolve('tools/oria-core-experience-adapter.mjs')],
        }
      : parseInvocation(
          args['oria-core-command'] ?? args['hermes-command'] ?? process.env.ORIA_CORE_EXPERIENCE_COMMAND,
          args['oria-core-args-json'] ?? args['hermes-args-json'] ?? process.env.ORIA_CORE_EXPERIENCE_ARGS_JSON
        );
  }
  const preference = args['user-preference'] ? String(args['user-preference']) : null;
  const report = await runExperienceParity({
    manifest,
    targets,
    timeoutMs: Number(args['timeout-ms'] ?? 120_000),
    userPreference: preference,
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write('{"status":"incomplete","reasonCode":"runner-error"}\n');
    process.exitCode = 1;
  });
}
