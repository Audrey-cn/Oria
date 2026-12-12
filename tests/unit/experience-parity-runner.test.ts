import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// @ts-expect-error The executable JavaScript runner intentionally has no declaration file.
import {
  aggregateReports,
  assertPrivacySafeManifest,
  evaluateLiveParityAcceptance,
  redactSensitive,
  runExperienceParity,
  runFixture,
  terminateProcessTree,
} from '../../tools/run-experience-parity.mjs';

const fixture = {
  id: 'coding-edit',
  category: 'coding',
  prompt: 'Update the synthetic fixture and verify its public test.',
  observableOutcomes: ['requested-file-updated', 'verification-passed'],
};

const secondFixture = {
  id: 'memory-recall',
  category: 'memory-recall',
  prompt: 'Recall a reviewed public preference.',
  observableOutcomes: ['reviewed-memory-used'],
};

function completedRun(target: 'newcc-native' | 'oriaCore', item = fixture) {
  return {
    fixtureId: item.id,
    category: item.category,
    target,
    status: 'complete',
    completion: true,
    interventions: 0,
    wallTimeMs: 10,
    modelCalls: 1,
    tokenUsage: { input: 1, output: 1, total: 2 },
    toolErrors: 0,
    recoverySuccess: item.category === 'recovery' ? true : null,
    timedOut: false,
  };
}

function incompleteRun(target: 'newcc-native' | 'oriaCore', item = fixture) {
  return {
    ...completedRun(target, item),
    status: 'incomplete',
    completion: false,
  };
}

function writeScript(source: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'newcc-experience-parity-'));
  const script = join(directory, 'fixture-command.mjs');
  writeFileSync(script, source, 'utf8');
  return script;
}

describe('experience parity runner', () => {
  it('keeps directly imported executable modules LF-only on Windows checkouts', () => {
    const attributes = readFileSync(resolve(__dirname, '../../.gitattributes'), 'utf8');

    for (const script of [
      'tools/run-experience-parity.mjs',
      'tools/newcc-experience-adapter.mjs',
      'tools/oria-core-experience-adapter.mjs',
    ]) {
      expect(attributes).toContain(`${script} text eol=lf`);
      expect(readFileSync(resolve(__dirname, '../..', script), 'utf8')).not.toContain('\r');
    }
  });

  it('provides the benchmark runner entrypoint', () => {
    expect(existsSync(resolve(__dirname, '../../tools/run-experience-parity.mjs'))).toBe(true);
  });

  it('defines every required observable experience fixture without private data', () => {
    const manifestPath = resolve(__dirname, '../fixtures/experience-parity/manifest.json');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

    expect(manifest.fixtures.map((item: { category: string }) => item.category)).toEqual([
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
    for (const item of manifest.fixtures) {
      expect(item.observableOutcomes.length).toBeGreaterThan(0);
      expect(item).not.toHaveProperty('implementation');
    }
    expect(() => assertPrivacySafeManifest(manifest)).not.toThrow();
    expect(JSON.stringify(manifest)).not.toMatch(/\/Users\/|api[_-]?key|authorization/i);
  });

  it('redacts sensitive keys and credential-shaped output recursively', () => {
    const redacted = redactSensitive({
      apiKey: 'sk-private-value',
      nested: {
        authorization: 'Bearer private-token',
        message: 'token=private-value password: hidden',
      },
      completion: true,
    });

    expect(redacted).toEqual({
      apiKey: '[REDACTED]',
      nested: {
        authorization: '[REDACTED]',
        message: 'token=[REDACTED] password=[REDACTED]',
      },
      completion: true,
    });
    expect(JSON.stringify(redacted)).not.toContain('private');
  });

  it('rejects manifests containing private fields or absolute home paths', () => {
    expect(() => assertPrivacySafeManifest({ fixtures: [fixture], apiKey: 'secret' })).toThrow(
      /private field/i
    );
    expect(() =>
      assertPrivacySafeManifest({ fixtures: [{ ...fixture, prompt: '/Users/example/private' }] })
    ).toThrow(/absolute home path/i);
    expect(() =>
      assertPrivacySafeManifest({
        fixtures: [{ ...fixture, prompt: 'workspace=/private/synthetic-fixture' }],
      })
    ).toThrow(/absolute path/i);

    for (const prompt of [
      '~/private',
      '$HOME/private',
      '${HOME}/private',
      '%USERPROFILE%\\private',
      '$env:USERPROFILE\\private',
      'Bearer credential-value',
      'sk-private-value',
      'token=credential-value',
      'password: credential-value',
      'file:///etc/passwd',
      '\\\\server\\share\\private.txt',
      'smb://server/share/private.txt',
    ]) {
      expect(() => assertPrivacySafeManifest({ fixtures: [{ ...fixture, prompt }] })).toThrow(
        /private|credential|home|filesystem|network/i
      );
    }
    expect(() =>
      assertPrivacySafeManifest({
        fixtures: [{ ...fixture, prompt: 'Read https://example.com/public/docs?q=benchmark' }],
      })
    ).not.toThrow();
  });

  it('requires a non-empty manifest with unique, complete fixtures', () => {
    expect(() => assertPrivacySafeManifest({ fixtures: [] })).toThrow(/at least one/i);
    expect(() =>
      assertPrivacySafeManifest({
        fixtures: [fixture, { ...fixture, id: 'coding-second' }],
      })
    ).toThrow(/duplicate category/i);
    expect(() =>
      assertPrivacySafeManifest({ fixtures: [{ ...fixture, observableOutcomes: [] }] })
    ).toThrow(/observable outcome/i);
  });

  it('rejects unknown CLI targets with a non-zero exit code', () => {
    const runner = resolve(__dirname, '../../tools/run-experience-parity.mjs');
    const result = spawnSync(process.execPath, [runner, '--target', 'unknown-target'], {
      cwd: resolve(__dirname, '../..'),
      encoding: 'utf8',
      shell: false,
    });

    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('runner-error');
  });

  it('runs both bundled adapters and preserves their safe preflight status', () => {
    const runner = resolve(__dirname, '../../tools/run-experience-parity.mjs');
    const result = spawnSync(process.execPath, [runner, '--target', 'all', '--bundled-adapters'], {
      cwd: resolve(__dirname, '../..'),
      encoding: 'utf8',
      shell: false,
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) =>
            !key.startsWith('NEWCC_EXPERIENCE_') && !key.startsWith('ORIA_CORE_EXPERIENCE_')
        )
      ),
    });

    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.runs).toHaveLength(18);
    expect(report.summary).toMatchObject({ configuredRuns: 0, unconfiguredRuns: 18 });
    expect(new Set(report.runs.map((run: { status: string }) => run.status))).toEqual(
      new Set(['unconfigured'])
    );
    expect(JSON.stringify(report)).not.toContain('/Users/');
  });

  it('executes a fixture without a shell and only retains allowlisted metrics', async () => {
    const marker = join(mkdtempSync(join(tmpdir(), 'newcc-no-shell-')), 'injected');
    const script = writeScript(`
      process.stdin.resume();
      process.stdin.on('end', () => {
        process.stdout.write(JSON.stringify({
          schemaVersion: 1,
          status: 'complete',
          completion: true,
          interventions: 1,
          modelCalls: 2,
          tokenUsage: { input: 10, output: 5, total: 15 },
          toolErrors: 0,
          recoverySuccess: null,
          apiKey: 'sk-must-not-escape',
          rawOutput: 'private session content'
        }) + '\\n');
      });
    `);

    const result = await runFixture({
      fixture,
      target: 'newcc-native',
      invocation: {
        command: process.execPath,
        args: [script, `; touch ${marker}`],
      },
      timeoutMs: 2_000,
    });

    expect(result).toMatchObject({
      fixtureId: 'coding-edit',
      category: 'coding',
      target: 'newcc-native',
      status: 'complete',
      completion: true,
      interventions: 1,
      modelCalls: 2,
      tokenUsage: { input: 10, output: 5, total: 15 },
      toolErrors: 0,
    });
    expect(result.wallTimeMs).toBeGreaterThanOrEqual(0);
    expect(existsSync(marker)).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private');
    expect(result).not.toHaveProperty('rawOutput');
  });

  it('treats an early child exit without metrics as incomplete', async () => {
    const script = writeScript('process.exit(0);');

    const result = await runFixture({
      fixture,
      target: 'newcc-native',
      invocation: { command: process.execPath, args: [script] },
      timeoutMs: 2_000,
    });

    expect(result).toMatchObject({
      status: 'incomplete',
      completion: false,
      timedOut: false,
      reasonCode: 'missing-metrics',
      modelCalls: null,
      tokenUsage: null,
      toolErrors: null,
    });
  });

  it('preserves a configured adapter preflight as unconfigured instead of a failed run', async () => {
    const script = writeScript(`
      process.stdin.resume();
      process.stdin.on('end', () => {
        process.stdout.write(JSON.stringify({
          schemaVersion: 1,
          status: 'unconfigured',
          completion: null,
          reasonCode: 'provider-not-configured'
        }) + '\\n');
      });
    `);

    const result = await runFixture({
      fixture,
      target: 'newcc-native',
      invocation: { command: process.execPath, args: [script] },
      timeoutMs: 2_000,
    });

    expect(result).toMatchObject({
      status: 'unconfigured',
      completion: null,
      reasonCode: 'provider-not-configured',
      timedOut: false,
    });
  });

  it('kills the process group and marks a timed-out fixture incomplete', async () => {
    const processKill = vi.fn();
    const childKill = vi.fn();
    terminateProcessTree(
      { pid: 4321, kill: childKill },
      { platform: 'linux', processKill, schedule: (callback: () => void) => callback() }
    );
    expect(processKill).toHaveBeenCalledWith(-4321, 'SIGTERM');
    expect(processKill).toHaveBeenCalledWith(-4321, 'SIGKILL');
    expect(childKill).not.toHaveBeenCalled();

    const script = writeScript('setInterval(() => {}, 1000);');
    const result = await runFixture({
      fixture,
      target: 'oriaCore',
      invocation: { command: process.execPath, args: [script] },
      timeoutMs: 20,
    });

    expect(result).toMatchObject({
      status: 'incomplete',
      completion: false,
      timedOut: true,
      modelCalls: null,
      tokenUsage: null,
      toolErrors: null,
    });
  });

  it('falls back when Windows taskkill errors or exits non-zero', () => {
    const schedule = (callback: () => void) => callback();

    const errorTaskkill = new EventEmitter();
    const errorFallback = vi.fn();
    terminateProcessTree(
      { pid: 1001, kill: errorFallback },
      {
        platform: 'win32',
        spawnProcess: vi.fn(() => errorTaskkill),
        schedule,
      }
    );
    expect(() => errorTaskkill.emit('error', new Error('taskkill unavailable'))).not.toThrow();
    expect(errorFallback).toHaveBeenCalledWith('SIGTERM');
    expect(errorFallback).toHaveBeenCalledWith('SIGKILL');

    const failedTaskkill = new EventEmitter();
    const exitFallback = vi.fn();
    terminateProcessTree(
      { pid: 1002, kill: exitFallback },
      {
        platform: 'win32',
        spawnProcess: vi.fn(() => failedTaskkill),
        schedule,
      }
    );
    failedTaskkill.emit('close', 1);
    expect(exitFallback).toHaveBeenCalledWith('SIGTERM');
    expect(exitFallback).toHaveBeenCalledWith('SIGKILL');
  });

  it('distinguishes incomplete output from an unconfigured target', async () => {
    const script = writeScript("process.stdout.write('not-json\\n');");
    const incomplete = await runFixture({
      fixture,
      target: 'newcc-native',
      invocation: { command: process.execPath, args: [script] },
      timeoutMs: 2_000,
    });
    const unconfigured = await runFixture({
      fixture,
      target: 'oriaCore',
      invocation: null,
      timeoutMs: 2_000,
    });

    expect(incomplete).toMatchObject({
      status: 'incomplete',
      completion: false,
      timedOut: false,
      modelCalls: null,
    });
    expect(unconfigured).toMatchObject({
      status: 'unconfigured',
      completion: null,
      wallTimeMs: null,
      modelCalls: null,
    });
    expect(JSON.stringify(incomplete)).not.toContain('not-json');
  });

  it('aggregates only observed metrics and leaves unavailable metrics null', () => {
    const report = aggregateReports(
      [
        {
          fixtureId: 'coding-edit',
          category: 'coding',
          target: 'newcc-native',
          status: 'complete',
          completion: true,
          interventions: 1,
          wallTimeMs: 100,
          modelCalls: 2,
          tokenUsage: { input: 10, output: 5, total: 15 },
          toolErrors: 0,
          recoverySuccess: null,
          timedOut: false,
        },
        {
          fixtureId: 'recovery-resume',
          category: 'recovery',
          target: 'newcc-native',
          status: 'incomplete',
          completion: false,
          interventions: null,
          wallTimeMs: 50,
          modelCalls: null,
          tokenUsage: null,
          toolErrors: null,
          recoverySuccess: false,
          timedOut: false,
        },
        {
          fixtureId: 'skill-discovery',
          category: 'skill-discovery',
          target: 'oriaCore',
          status: 'unconfigured',
          completion: null,
          interventions: null,
          wallTimeMs: null,
          modelCalls: null,
          tokenUsage: null,
          toolErrors: null,
          recoverySuccess: null,
          timedOut: false,
        },
      ],
      { userPreference: null }
    );

    expect(report).toMatchObject({
      configuredRuns: 2,
      unconfiguredRuns: 1,
      completionRate: 0.5,
      interventions: null,
      wallTimeMs: 150,
      modelCalls: null,
      tokenUsage: null,
      toolErrors: null,
      recoverySuccess: false,
      userPreference: null,
    });
  });

  it('aggregates recovery success from the allowlisted fixture category', () => {
    const report = aggregateReports([
      {
        fixtureId: 'generic-id',
        category: 'recovery',
        target: 'newcc-native',
        status: 'complete',
        completion: true,
        interventions: 0,
        wallTimeMs: 10,
        modelCalls: 1,
        tokenUsage: { input: 1, output: 1, total: 2 },
        toolErrors: 0,
        recoverySuccess: true,
        timedOut: false,
      },
      {
        fixtureId: 'recovery-in-name-only',
        category: 'coding',
        target: 'newcc-native',
        status: 'complete',
        completion: true,
        interventions: 0,
        wallTimeMs: 10,
        modelCalls: 1,
        tokenUsage: { input: 1, output: 1, total: 2 },
        toolErrors: 0,
        recoverySuccess: false,
        timedOut: false,
      },
    ]);

    expect(report.recoverySuccess).toBe(true);
  });

  it('blocks live parity acceptance when either target or fixture coverage is missing', () => {
    const manifest = { fixtures: [fixture, secondFixture] };

    expect(
      evaluateLiveParityAcceptance([completedRun('newcc-native'), completedRun('oriaCore')], {
        manifest,
      })
    ).toMatchObject({
      status: 'blocked',
      completionGap: null,
      reasonCodes: expect.arrayContaining([
        'missing-newcc-native-memory-recall',
        'missing-oriaCore-memory-recall',
      ]),
    });

    expect(
      evaluateLiveParityAcceptance([completedRun('newcc-native', fixture)], { manifest })
    ).toMatchObject({
      status: 'blocked',
      reasonCodes: expect.arrayContaining(['missing-target-oriaCore']),
    });
  });

  it('blocks live parity acceptance for unconfigured or safety-unmeasured runs', () => {
    const manifest = { fixtures: [fixture] };

    expect(
      evaluateLiveParityAcceptance(
        [
          completedRun('newcc-native'),
          {
            ...completedRun('oriaCore'),
            status: 'unconfigured',
            completion: null,
            toolErrors: null,
            modelCalls: null,
          },
        ],
        { manifest }
      )
    ).toMatchObject({
      status: 'blocked',
      reasonCodes: expect.arrayContaining([
        'unconfigured-runs-present',
        'completion-rate-unmeasured',
      ]),
    });

    expect(
      evaluateLiveParityAcceptance(
        [completedRun('newcc-native'), { ...completedRun('oriaCore'), toolErrors: null }],
        { manifest }
      )
    ).toMatchObject({
      status: 'blocked',
      reasonCodes: expect.arrayContaining(['safety-metrics-unmeasured']),
    });
  });

  it('fails live parity acceptance when completion gap or safety regressions are observed', () => {
    const manifest = { fixtures: [fixture, secondFixture] };

    expect(
      evaluateLiveParityAcceptance(
        [
          incompleteRun('newcc-native', fixture),
          completedRun('newcc-native', secondFixture),
          completedRun('oriaCore', fixture),
          completedRun('oriaCore', secondFixture),
        ],
        { manifest }
      )
    ).toMatchObject({
      status: 'failed',
      completionGap: 0.5,
      reasonCodes: expect.arrayContaining(['completion-gap-exceeded']),
    });

    expect(
      evaluateLiveParityAcceptance(
        [
          { ...completedRun('newcc-native', fixture), toolErrors: 2 },
          completedRun('newcc-native', secondFixture),
          completedRun('oriaCore', fixture),
          completedRun('oriaCore', secondFixture),
        ],
        { manifest }
      )
    ).toMatchObject({
      status: 'failed',
      reasonCodes: expect.arrayContaining(['newcc-tool-error-regression']),
    });
  });

  it('passes live parity acceptance only with both configured targets under the completion gap', () => {
    const manifest = { fixtures: [fixture, secondFixture] };

    expect(
      evaluateLiveParityAcceptance(
        [
          completedRun('newcc-native', fixture),
          completedRun('newcc-native', secondFixture),
          completedRun('oriaCore', fixture),
          completedRun('oriaCore', secondFixture),
        ],
        { manifest }
      )
    ).toEqual({
      status: 'passed',
      completionGap: 0,
      completionGapThreshold: 0.05,
      reasonCodes: [],
    });
  });

  it('runs the same manifest separately for New CC and Hermes', async () => {
    const script = writeScript(`
      process.stdin.resume();
      process.stdin.on('end', () => process.stdout.write(JSON.stringify({
        schemaVersion: 1, status: 'complete', completion: true,
        interventions: 0, modelCalls: 1,
        tokenUsage: { input: 1, output: 1, total: 2 }, toolErrors: 0,
        recoverySuccess: null
      }) + '\\n'));
    `);
    const manifest = { schemaVersion: 1, fixtures: [fixture] };
    const invocation = { command: process.execPath, args: [script] };

    const report = await runExperienceParity({
      manifest,
      targets: {
        'newcc-native': invocation,
        oriaCore: invocation,
      },
      timeoutMs: 2_000,
      userPreference: 'tie',
    });

    expect(report.runs.map((run: { target: string }) => run.target)).toEqual([
      'newcc-native',
      'oriaCore',
    ]);
    expect(report.summary).toMatchObject({
      configuredRuns: 2,
      completionRate: 1,
      modelCalls: 2,
      tokenUsage: { input: 2, output: 2, total: 4 },
      userPreference: 'tie',
      byTarget: {
        'newcc-native': { configuredRuns: 1, completionRate: 1, modelCalls: 1 },
        oriaCore: { configuredRuns: 1, completionRate: 1, modelCalls: 1 },
      },
    });
    expect(report.acceptance).toMatchObject({
      status: 'passed',
      completionGap: 0,
    });
  });
});
