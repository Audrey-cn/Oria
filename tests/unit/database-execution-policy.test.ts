import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileBackend } from '../../electron/services/database-file-backend';
import {
  createPermissionDecisionAuditRepository,
  createPermissionGrantRepository,
  createPermissionGrant,
  matchPermissionGrant,
  recordPermissionDecisionAudit,
  revokePermissionGrant,
  listPermissionGrants,
} from '@electron/services/database-execution-policy';
import { recordDecision } from '@electron/modules/execution-policy/audit-recorder';
import { parseCommandInput } from '@electron/modules/execution-policy';
import { createProductionPermissionEngine } from '@electron/modules/tool-registry/service';

const fileTestState = vi.hoisted(() => ({ userDataPath: '' }));
vi.mock('electron', () => ({ app: { getPath: () => fileTestState.userDataPath } }));
const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

const grant = {
  id: 'grant-1',
  scope: 'always' as const,
  surfaces_json: '["shell"]',
  rule_key: 'shell:ps',
  targets_json: '["command:ps"]',
  network_origins_json: '[]',
  created_by: 'user-1',
  granted_at: '2026-08-04T00:00:00.000Z',
  policy_version: '1',
  policy_fingerprint: 'policy-1',
};

function fileContext(fileBackend: FileBackend) {
  return {
    backend: 'file' as const,
    ensureReady: async () => undefined,
    sqlite: () => {
      throw new Error('SQLite unavailable');
    },
    persistFileBackend: () => fileBackend.persist(),
    warnReviewUnavailable: () => undefined,
    fileBackend,
  };
}

function durableGrant(overrides: Record<string, unknown> = {}) {
  return {
    id: 'durable-grant',
    scope: 'always' as const,
    surfaces: ['shell'],
    ruleKey: 'shell:ps',
    targetKeys: ['command:ps'],
    networkOrigins: [],
    createdBy: 'user-1',
    grantedAt: '2026-08-04T00:00:00.000Z',
    policyVersion: '1',
    policyFingerprint: 'policy-1',
    ...overrides,
  };
}

describe('database execution policy persistence', () => {
  it('recreates the production engine over durable grants and audit storage after restart', async () => {
    fileTestState.userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-production-policy-'));
    temporaryDirectories.push(fileTestState.userDataPath);
    const parsed = parseCommandInput('npm install example');
    if (!parsed.ok) throw new Error(parsed.reason);
    const request = {
      requestId: 'request-production',
      sessionId: 'session-production',
      runId: 'run-production',
      toolCallId: 'tool-production',
      surface: 'shell' as const,
      action: 'execute',
      targets: [
        {
          kind: 'command' as const,
          value: 'npm install example',
          normalizedValue: 'npm install example',
        },
      ],
      source: 'interactive' as const,
      environment: 'local' as const,
      runMode: 'standard' as const,
      command: parsed.command,
    };
    const firstBackend = new FileBackend();
    firstBackend.init();
    const firstEngine = createProductionPermissionEngine(fileContext(firstBackend) as never);

    await expect(firstEngine.evaluate(request)).resolves.toMatchObject({ decision: 'prompt' });
    await expect(
      firstEngine.resolvePrompt(request, { action: 'allow-always' })
    ).resolves.toMatchObject({ decision: 'allow', grantScope: 'always' });

    const restartedBackend = new FileBackend();
    restartedBackend.init();
    const restartedEngine = createProductionPermissionEngine(
      fileContext(restartedBackend) as never
    );
    await expect(restartedEngine.evaluate(request)).resolves.toMatchObject({
      decision: 'allow',
      decisionSource: 'grant',
      grantScope: 'always',
    });
    expect(restartedBackend.permissionDecisionAudit.size).toBeGreaterThanOrEqual(3);
  });

  it('does not persist a database grant for an allow-once resolution', async () => {
    fileTestState.userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-once-policy-'));
    temporaryDirectories.push(fileTestState.userDataPath);
    const parsed = parseCommandInput('npm install example');
    if (!parsed.ok) throw new Error(parsed.reason);
    const backend = new FileBackend();
    backend.init();
    const context = fileContext(backend);
    const engine = createProductionPermissionEngine(context as never);
    const request = {
      requestId: 'request-once',
      sessionId: 'session-once',
      runId: 'run-once',
      toolCallId: 'tool-once',
      surface: 'shell' as const,
      action: 'execute',
      targets: [
        {
          kind: 'command' as const,
          value: 'npm install example',
          normalizedValue: 'npm install example',
        },
      ],
      source: 'interactive' as const,
      environment: 'local' as const,
      runMode: 'standard' as const,
      command: parsed.command,
    };

    await expect(engine.evaluate(request)).resolves.toMatchObject({ decision: 'prompt' });
    await expect(engine.resolvePrompt(request, { action: 'allow-once' })).resolves.toMatchObject({
      decision: 'allow',
      grantScope: 'once',
    });
    expect(await listPermissionGrants(context as never)).toEqual([]);
    await expect(engine.evaluate(request)).resolves.toMatchObject({
      decision: 'prompt',
      decisionSource: expect.not.stringMatching(/^grant$/),
    });
  });

  it('returns copied grant rows and restores persisted file rows into a new repository', async () => {
    const rows: (typeof grant)[] = [];
    const first = createPermissionGrantRepository({ fileRows: rows });
    await first.create(grant);
    const listed = await first.list();
    listed[0].rule_key = 'mutated';

    const restarted = createPermissionGrantRepository({ fileRows: rows });
    expect(await restarted.list()).toEqual([grant]);
    await expect(restarted.create(grant)).rejects.toThrow(/already exists/i);
  });

  it('records redacted decisions without persisting secret target values', async () => {
    const rows: Array<Record<string, unknown>> = [];
    const audits = createPermissionDecisionAuditRepository({ fileRows: rows });

    await recordDecision(audits, {
      request: {
        requestId: 'request-1',
        sessionId: 'session-1',
        runId: 'run-1',
        toolCallId: 'tool-1',
        surface: 'shell',
        action: 'execute',
        targets: [
          {
            kind: 'url',
            value: 'https://example.com?token=secret-value',
            normalizedValue: 'https://example.com',
          },
        ],
        source: 'interactive',
        environment: 'local',
        runMode: 'standard',
      },
      decision: {
        decision: 'allow',
        ruleId: 'mode.standard',
        risk: 'safe',
        reason: 'safe',
        decisionSource: 'mode',
        recoverable: false,
      },
    });

    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain('secret-value');
    expect(JSON.stringify(rows[0])).toContain('sha256:');
    expect(JSON.parse(String(rows[0].target_summary_json))).toEqual([
      expect.objectContaining({ kind: 'url', normalizedValue: 'https://example.com' }),
    ]);
  });

  it('makes audit failure and unsafe reviewer serialization non-throwing', async () => {
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    const result = await recordDecision(
      {
        recordDecision: async () => {
          throw new Error('disk unavailable');
        },
      },
      {
        request: {
          requestId: 'request-1',
          sessionId: 'session-1',
          runId: 'run-1',
          toolCallId: 'tool-1',
          surface: 'shell',
          action: 'execute',
          targets: [],
          source: 'interactive',
          environment: 'local',
          runMode: 'standard',
        },
        decision: {
          decision: 'allow',
          ruleId: 'mode.standard',
          risk: 'safe',
          reason: 'safe',
          decisionSource: 'mode',
          recoverable: false,
        },
        reviewerOutcome: { cycle, count: BigInt(1) },
      },
      () => {
        throw new Error('logger unavailable');
      }
    );
    expect(result).toBeNull();
  });

  it('keeps the decision audit append-only across fallback repository calls', async () => {
    const rows: Array<Record<string, unknown>> = [];
    const audits = createPermissionDecisionAuditRepository({ fileRows: rows });
    const audit = {
      id: 'audit-1',
      requestId: 'request-1',
      sessionId: 'session-1',
      runId: 'run-1',
      toolCallId: 'tool-1',
      surface: 'shell',
      action: 'execute',
      targetSummaryJson: '[]',
      runMode: 'standard',
      source: 'interactive',
      ruleId: 'mode.standard',
      risk: 'safe',
      decision: 'allow',
      decisionSource: 'mode',
      createdAt: '2026-08-04T00:00:00.000Z',
    };
    await audits.recordDecision(audit);
    await expect(audits.recordDecision(audit)).rejects.toThrow(/already exists/i);
    expect(rows).toHaveLength(1);
  });

  it('accepts a once grant only when the SQLite delete reports one changed row', async () => {
    const rows = [
      {
        ...grant,
        scope: 'once' as const,
        request_id: 'request-1',
        tool_call_id: 'tool-1',
      },
    ];
    const ctx = {
      backend: 'sqlite' as const,
      ensureReady: async () => undefined,
      sqlite: () => ({
        prepare: (sql: string) =>
          sql.startsWith('SELECT')
            ? {
                all: () => rows.map((row) => ({ ...row })),
                get: () => undefined,
                run: () => ({ changes: 0 }),
              }
            : {
                all: () => [],
                get: () => undefined,
                run: () => ({ changes: rows.splice(0, 1).length }),
              },
      }),
    };
    const request = {
      requestId: 'request-1',
      sessionId: 'session-1',
      runId: 'run-1',
      toolCallId: 'tool-1',
      surface: 'shell',
      action: 'execute',
      targets: [{ kind: 'command', value: 'ps', normalizedValue: 'ps' }],
      source: 'interactive',
      environment: 'local',
      runMode: 'standard',
      ruleKey: 'shell:ps',
    };
    const matches = await Promise.all([
      matchPermissionGrant(ctx as never, request as never),
      matchPermissionGrant(ctx as never, request as never),
    ]);
    expect(matches.filter(Boolean)).toHaveLength(1);
  });

  it('persists JSON fallback grants through a real restart and rolls every file mutation back on persist failure', async () => {
    fileTestState.userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-policy-'));
    temporaryDirectories.push(fileTestState.userDataPath);
    const backend = new FileBackend();
    backend.init();
    const context = fileContext(backend);
    await createPermissionGrant(context as never, durableGrant() as never);
    await createPermissionGrant(
      context as never,
      durableGrant({
        id: 'once-grant',
        scope: 'once',
        requestId: 'request-1',
        toolCallId: 'tool-1',
      }) as never
    );

    const restarted = new FileBackend();
    restarted.init();
    expect(await listPermissionGrants(fileContext(restarted) as never)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'durable-grant' }),
        expect.objectContaining({ id: 'once-grant' }),
      ])
    );

    context.persistFileBackend = () => {
      throw new Error('persist failed');
    };
    await expect(
      createPermissionGrant(context as never, durableGrant({ id: 'not-saved' }) as never)
    ).rejects.toThrow('persist failed');
    await expect(revokePermissionGrant(context as never, 'durable-grant')).rejects.toThrow(
      'persist failed'
    );
    await expect(
      recordPermissionDecisionAudit(
        context as never,
        {
          id: 'audit-not-saved',
          requestId: 'request-1',
          sessionId: 'session-1',
          runId: 'run-1',
          toolCallId: 'tool-1',
          surface: 'shell',
          action: 'execute',
          targetSummaryJson: '[]',
          runMode: 'standard',
          source: 'interactive',
          ruleId: 'mode.standard',
          risk: 'safe',
          decision: 'allow',
          decisionSource: 'mode',
          createdAt: '2026-08-04T00:00:00.000Z',
        } as never
      )
    ).rejects.toThrow('persist failed');
    await expect(
      matchPermissionGrant(
        context as never,
        {
          requestId: 'request-1',
          sessionId: 'session-1',
          runId: 'run-1',
          toolCallId: 'tool-1',
          surface: 'shell',
          action: 'execute',
          targets: [{ kind: 'command', value: 'ps', normalizedValue: 'ps' }],
          source: 'interactive',
          environment: 'local',
          runMode: 'standard',
          ruleKey: 'shell:ps',
        } as never
      )
    ).rejects.toThrow('persist failed');
    expect(backend.permissionGrants.has('not-saved')).toBe(false);
    expect(backend.permissionGrants.get('durable-grant')?.revoked_at).toBeUndefined();
    expect(backend.permissionDecisionAudit.has('audit-not-saved')).toBe(false);
    expect(backend.permissionGrants.has('once-grant')).toBe(true);
    const restartedAfterFailure = new FileBackend();
    restartedAfterFailure.init();
    expect(restartedAfterFailure.permissionGrants.has('not-saved')).toBe(false);
    expect(restartedAfterFailure.permissionGrants.get('durable-grant')?.revoked_at).toBeUndefined();
    expect(restartedAfterFailure.permissionGrants.has('once-grant')).toBe(true);
    expect(restartedAfterFailure.permissionDecisionAudit.has('audit-not-saved')).toBe(false);
  });
});
