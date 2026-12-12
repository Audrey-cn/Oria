import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  userData: '',
  executeApprovedCommand: vi.fn(),
  sendAgentMessage: vi.fn(),
  acquireStartupLease: vi.fn(),
  releaseLease: vi.fn(),
  persistedPermissionGrants: [] as Array<Record<string, unknown>>,
  createPermissionGrant: vi.fn(),
  requestApprovalForExecution: vi.fn(),
  consumeAuthorizedExecution: vi.fn(),
  consumeVerifiedExecution: vi.fn(),
  policyVersion: 'newcc-permission-v1',
  policyRunMode: 'free' as 'free' | 'standard',
  workspaceProjectId: 'project-1',
  workspaceRoot: '/canonical/project',
}));

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../../electron/modules/command-executor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../electron/modules/command-executor')>();
  return { ...actual, restrictedNodeStdinAvailable: () => true };
});

vi.mock('../../electron/shared/safe-command', () => ({
  validateSafeCommand: () => ({ valid: true }),
}));

vi.mock('../../electron/modules/automations/approved-execution', () => ({
  executeApprovedAutomationCommand: (...args: unknown[]) => mocks.executeApprovedCommand(...args),
}));

vi.mock('../../electron/modules/agent-bridge', () => ({
  agentBridgeService: {
    sendMessage: (...args: unknown[]) => mocks.sendAgentMessage(...args),
    sendAutomationMessage: (...args: unknown[]) => mocks.sendAgentMessage(...args),
  },
  subscribeAgentRunEvents: () => () => undefined,
}));

vi.mock('../../electron/modules/inbox/service', () => ({
  subscribeInboxStatusChange: () => () => undefined,
  recordAutomationRunInboxItem: vi.fn(),
}));

vi.mock('../../electron/modules/model-settings', () => ({
  modelSettingsService: {
    get: vi.fn(async () => ({
      modelProvider: 'openai',
      modelName: 'gpt-5.6',
      modelIntelligence: 'standard',
      modelSpeed: 'standard',
      modelThinkingMode: 'auto',
    })),
  },
}));

vi.mock('../../electron/modules/workspace-authority/default', () => ({
  getDefaultSessionWorkspaceAuthority: () => ({
    acquireStartupLease: (...args: unknown[]) => mocks.acquireStartupLease(...args),
  }),
}));

vi.mock('../../electron/modules/tool-registry', () => ({
  toolRegistryService: {
    getRunMode: () => ({
      runMode: mocks.policyRunMode,
      policyVersion: mocks.policyVersion,
      profile: {
        version: mocks.policyVersion,
        runMode: mocks.policyRunMode,
        source: 'interactive',
        environment: 'local',
        allowRecoverableWithoutPrompt: true,
        requireApprovalForEffects: false,
        smartReviewEnabled: false,
        requireDurableGrantForUnattended: false,
      },
    }),
    createPermissionGrant: (...args: unknown[]) => mocks.createPermissionGrant(...args),
    listPermissionGrants: async () => [...mocks.persistedPermissionGrants],
    revokePermissionGrant: vi.fn(),
    requestApprovalForExecution: (...args: unknown[]) => mocks.requestApprovalForExecution(...args),
    consumeAuthorizedExecution: (...args: unknown[]) => mocks.consumeAuthorizedExecution(...args),
    consumeVerifiedExecution: (...args: unknown[]) => mocks.consumeVerifiedExecution(...args),
  },
}));

vi.mock('chokidar', () => ({
  watch: () => ({ on: vi.fn(), close: vi.fn() }),
}));

import {
  automationService,
  dispatchAutomationEvent,
} from '../../electron/modules/automations/service';
import type { AutomationItem, AutomationRegistry } from '../../electron/modules/automations/types';

function automation(overrides: Partial<AutomationItem> = {}): AutomationItem {
  return {
    id: 'automation-1',
    name: 'Scoped automation',
    description: '',
    command: `node ${JSON.stringify(join(mocks.workspaceRoot, 'default.mjs'))}`,
    enabled: true,
    schedule: 'interval',
    intervalMinutes: 5,
    createdAt: '2026-08-04T00:00:00.000Z',
    updatedAt: '2026-08-04T00:00:00.000Z',
    status: 'pending',
    ...overrides,
  };
}

function writeGrantableEntry(
  name = 'grantable.mjs',
  source = 'console.log("GRANTABLE")\n'
): string {
  mkdirSync(mocks.workspaceRoot, { recursive: true });
  const entryPath = join(mocks.workspaceRoot, name);
  writeFileSync(entryPath, source, 'utf8');
  return `node ${JSON.stringify(entryPath)}`;
}

function writeRegistry(registry: AutomationRegistry): void {
  writeFileSync(
    join(mocks.userData, 'automations.json'),
    JSON.stringify(registry, null, 2),
    'utf8'
  );
}

async function issueReviewedGrant(
  automationId: string,
  capability: 'shell' | 'agent-prompt',
  expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
) {
  const preview = await automationService.previewUnattended({
    automationId,
    sessionId: 'session-1',
    capability,
    expiresAt,
  });
  return automationService.grantUnattended({ previewId: preview.previewId, expiresAt });
}

describe('automation authorization security', () => {
  beforeEach(() => {
    mocks.userData = mkdtempSync(join(tmpdir(), 'newcc-automation-policy-'));
    mocks.workspaceRoot = join(mocks.userData, 'default-workspace');
    writeGrantableEntry('default.mjs');
    vi.clearAllMocks();
    mocks.executeApprovedCommand.mockResolvedValue({ stdout: 'ok', stderr: '', exitCode: 0 });
    mocks.sendAgentMessage.mockResolvedValue({ content: 'agent result' });
    mocks.acquireStartupLease.mockImplementation(async (sessionId: string) => ({
      workspace: {
        sessionId,
        projectId: mocks.workspaceProjectId,
        workspaceKind: 'project',
        workspaceRoot: mocks.workspaceRoot,
      },
      release: mocks.releaseLease,
    }));
    mocks.persistedPermissionGrants.length = 0;
    mocks.policyVersion = 'newcc-permission-v1';
    mocks.policyRunMode = 'free';
    mocks.workspaceProjectId = 'project-1';
    mocks.requestApprovalForExecution.mockResolvedValue({
      approved: true,
      reason: 'allowlist',
      outcome: 'allowed',
      authorizedExecution: {},
      authorizationClaims: {
        requestId: 'request-agent-launch',
        toolCallId: 'tool-agent-launch',
        runId: 'run-agent-launch',
        normalizedRuleKey: 'risk.effectful-action',
        policyFingerprint: 'policy',
        requestFingerprint: 'request',
      },
    });
    mocks.consumeAuthorizedExecution.mockReturnValue({});
    mocks.consumeVerifiedExecution.mockReturnValue(true);
    mocks.createPermissionGrant.mockImplementation(async (grant: Record<string, unknown>) => {
      mocks.persistedPermissionGrants.push(grant);
      return grant;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(mocks.userData, { recursive: true, force: true });
  });

  it('returns needs-authorization without executing when a scheduled effect has no grant', async () => {
    writeRegistry({ automations: [automation()], unattendedGrants: [] });

    const result = await automationService.run('automation-1', 'schedule');

    expect(result).toMatchObject({
      status: 'error',
      lastErrorCode: 'automation_needs_authorization',
    });
    expect(mocks.acquireStartupLease).not.toHaveBeenCalled();
    expect(mocks.executeApprovedCommand).not.toHaveBeenCalled();
  });

  it('records needs-authorization when an event grant is revoked before the trigger fires', async () => {
    writeRegistry({
      automations: [
        automation({
          triggers: [{ kind: 'session-end', sessionId: 'trigger-session' }],
        }),
      ],
      unattendedGrants: [],
    });
    const grant = await issueReviewedGrant('automation-1', 'shell');
    const persisted = mocks.persistedPermissionGrants.find(
      (candidate) => candidate.id === grant.id
    );
    if (!persisted) throw new Error('Expected the unattended grant to be persisted.');
    persisted.revokedAt = new Date().toISOString();

    await dispatchAutomationEvent({ kind: 'session-end', sessionId: 'trigger-session' });

    const [result] = (await automationService.list()).automations;
    expect(result).toMatchObject({
      status: 'error',
      lastErrorCode: 'automation_needs_authorization',
      runHistory: [
        expect.objectContaining({
          source: 'event',
          status: 'error',
          errorCode: 'automation_needs_authorization',
        }),
      ],
    });
    expect(mocks.executeApprovedCommand).not.toHaveBeenCalled();
  });

  it('runs a paused scheduled definition manually through the interactive approval path', async () => {
    writeRegistry({
      automations: [automation({ enabled: false, command: 'npm test' })],
      unattendedGrants: [],
    });

    const result = await automationService.run('automation-1', 'manual', {
      sessionId: 'session-1',
      workspaceRoot: '/canonical/project',
    });

    expect(result.status).toBe('success');
    expect(mocks.executeApprovedCommand).toHaveBeenCalledWith(
      'npm test',
      expect.objectContaining({
        sessionId: 'session-1',
        workspaceRoot: '/canonical/project',
        runId: expect.any(String),
      }),
      'manual'
    );
  });

  it('retires a legacy Agent-prompt grant instead of authorizing unknown downstream effects', async () => {
    writeRegistry({
      automations: [automation({ agentPrompt: 'Inspect and update the project.' })],
      unattendedGrants: [
        {
          id: 'legacy-agent-grant',
          automationId: 'automation-1',
          sessionId: 'session-1',
          projectId: 'project-1',
          workspaceRoot: mocks.workspaceRoot,
          capability: 'agent-prompt',
          grantedAt: '2026-08-04T00:00:00.000Z',
          expiresAt: '2030-08-04T00:00:00.000Z',
        },
      ],
    });

    const result = await automationService.run('automation-1', 'schedule');

    expect(result).toMatchObject({
      status: 'error',
      lastErrorCode: 'automation_needs_authorization',
      lastAuthorizationReason: 'legacy-agent-effects-unknown',
    });
    expect(mocks.sendAgentMessage).not.toHaveBeenCalled();
  });

  it('creates a complete exact unattended grant in the unified store only', async () => {
    const definition = await automationService.add({
      name: 'Restricted Node grant',
      command: writeGrantableEntry('complete-grant.mjs'),
      schedule: 'interval',
      intervalMinutes: 5,
    });

    const grant = await issueReviewedGrant(definition.id, 'shell');

    expect(grant).toMatchObject({
      automationId: definition.id,
      sessionId: 'session-1',
      projectId: 'project-1',
      workspaceRoot: mocks.workspaceRoot,
      capability: 'shell',
      surfaces: ['shell'],
      targetKeys: expect.arrayContaining([
        'tool:run_commands',
        'command:node --permission -',
        `resource:automation:${definition.id}`,
        expect.stringMatching(/^path:/),
        expect.stringMatching(/^resource:sha256:[a-f0-9]{64}$/),
      ]),
      networkOrigins: [],
      createdBy: 'user:session-1',
      policyVersion: 'newcc-permission-v1',
      policyFingerprint:
        '{"version":"newcc-permission-v1","runMode":"free","source":"interactive","environment":"local"}',
    });
    expect(mocks.persistedPermissionGrants).toHaveLength(1);
    expect((await automationService.list()).unattendedGrants).toEqual([]);
  });

  it('refuses a scheduled file-backed command after its authorized entry bytes change', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    const entryPath = join(workspaceRoot, 'scheduled-entry.mjs');
    mkdirSync(workspaceRoot);
    writeFileSync(entryPath, "console.log('AUTHORIZED');\n", 'utf8');
    mocks.workspaceRoot = workspaceRoot;

    const definition = await automationService.add({
      name: 'Digest-bound entry',
      command: `node ${JSON.stringify(entryPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });
    const grant = await issueReviewedGrant(definition.id, 'shell');
    await automationService.setEnabled(definition.id, true);

    expect(grant.targetKeys).toEqual(
      expect.arrayContaining([
        `path:${realpathSync(entryPath)}`,
        `resource:sha256:${createHash('sha256')
          .update("console.log('AUTHORIZED');\n")
          .digest('hex')}`,
      ])
    );

    writeFileSync(entryPath, "console.log('TAMPERED');\n", 'utf8');
    const result = await automationService.run(definition.id, 'schedule');

    expect(result).toMatchObject({
      status: 'error',
      lastErrorCode: 'automation_needs_authorization',
    });
    expect(mocks.executeApprovedCommand).not.toHaveBeenCalled();
  });

  it('carries the authorized entry path and digest into the scheduled execution request', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    const entryPath = join(workspaceRoot, 'scheduled-entry.mjs');
    const source = "console.log('AUTHORIZED');\n";
    mkdirSync(workspaceRoot);
    writeFileSync(entryPath, source, 'utf8');
    mocks.workspaceRoot = workspaceRoot;
    const definition = await automationService.add({
      name: 'Entry-target execution',
      command: `node ${JSON.stringify(entryPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });
    await issueReviewedGrant(definition.id, 'shell');
    await automationService.setEnabled(definition.id, true);

    const result = await automationService.run(definition.id, 'schedule');

    expect(result.status).toBe('success');
    expect(mocks.executeApprovedCommand).toHaveBeenCalledWith(
      'node --permission -',
      expect.objectContaining({
        trustedCommandStdin: expect.any(Object),
        permissionTargets: expect.arrayContaining([
          expect.objectContaining({
            kind: 'path',
            normalizedValue: realpathSync(entryPath),
            access: 'execute',
          }),
          expect.objectContaining({
            kind: 'resource',
            normalizedValue: `sha256:${createHash('sha256').update(source).digest('hex')}`,
            access: 'execute',
          }),
        ]),
      }),
      'schedule'
    );
  });

  it.each([
    ['./entry', 'a directly addressed executable'],
    ['php entry.php', 'php'],
    ['bun entry.ts', 'bun'],
    ['deno run entry.ts', 'deno'],
    ['npm test', 'unmodeled launcher'],
    ['env node entry.mjs', 'indirect launcher'],
    ['custom-runner entry.mjs', 'script-like argument'],
    ['node --no-warnings entry.mjs', 'node flags'],
    ['awk -f payload.awk', 'unmodeled awk launcher'],
  ])('refuses unattended authorization for %s (%s)', async (command) => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    mkdirSync(workspaceRoot);
    writeFileSync(join(workspaceRoot, 'entry'), '#!/bin/sh\necho unsafe\n', 'utf8');
    writeFileSync(join(workspaceRoot, 'entry.php'), '<?php echo "unsafe"; ?>\n', 'utf8');
    writeFileSync(join(workspaceRoot, 'entry.ts'), 'console.log("unsafe")\n', 'utf8');
    writeFileSync(join(workspaceRoot, 'entry.mjs'), 'console.log("unsafe")\n', 'utf8');
    writeFileSync(join(workspaceRoot, 'payload.awk'), '{ print $0 }\n', 'utf8');
    mocks.workspaceRoot = workspaceRoot;
    const definition = await automationService.add({
      name: `Rejected ${command}`,
      command,
      schedule: 'interval',
      intervalMinutes: 5,
    });

    await expect(issueReviewedGrant(definition.id, 'shell')).rejects.toThrow(
      /direct self-contained Node entry/i
    );
    expect(mocks.createPermissionGrant).not.toHaveBeenCalled();
  });

  it('accepts exactly 10 MiB and rejects 10 MiB plus one byte', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    mkdirSync(workspaceRoot);
    mocks.workspaceRoot = workspaceRoot;
    const exactPath = join(workspaceRoot, 'exact.mjs');
    const oversizedPath = join(workspaceRoot, 'oversized.mjs');
    writeFileSync(exactPath, Buffer.alloc(10 * 1024 * 1024, 0x20));
    writeFileSync(oversizedPath, Buffer.alloc(10 * 1024 * 1024 + 1, 0x20));
    const exact = await automationService.add({
      name: 'Exact boundary',
      command: `node ${JSON.stringify(exactPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });
    const oversized = await automationService.add({
      name: 'Over boundary',
      command: `node ${JSON.stringify(oversizedPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });

    await expect(issueReviewedGrant(exact.id, 'shell')).resolves.toMatchObject({
      automationId: exact.id,
    });
    await expect(issueReviewedGrant(oversized.id, 'shell')).rejects.toThrow(
      /bounded regular file/i
    );
  });

  it('refuses a symlink entry that escapes the canonical workspace', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    const outsidePath = join(mocks.userData, 'outside.mjs');
    mkdirSync(workspaceRoot);
    writeFileSync(outsidePath, 'console.log("outside")\n', 'utf8');
    const entryPath = join(workspaceRoot, 'entry.mjs');
    symlinkSync(outsidePath, entryPath);
    mocks.workspaceRoot = workspaceRoot;
    const definition = await automationService.add({
      name: 'Symlink escape',
      command: `node ${JSON.stringify(entryPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });

    await expect(issueReviewedGrant(definition.id, 'shell')).rejects.toThrow(/workspace/i);
  });

  it('binds opaque entry bytes without source-text dependency heuristics', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    const entryPath = join(workspaceRoot, 'entry.mjs');
    mkdirSync(workspaceRoot);
    writeFileSync(entryPath, "import './dependency.mjs';\n", 'utf8');
    writeFileSync(join(workspaceRoot, 'dependency.mjs'), 'console.log("dependency")\n', 'utf8');
    mocks.workspaceRoot = workspaceRoot;
    const definition = await automationService.add({
      name: 'Relative dependency',
      command: `node ${JSON.stringify(entryPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });

    await expect(issueReviewedGrant(definition.id, 'shell')).resolves.toMatchObject({
      targetKeys: expect.arrayContaining([expect.stringMatching(/^resource:sha256:[a-f0-9]{64}$/)]),
    });
  });

  it('carries validated bytes opaquely if the original changes before execution', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    const entryPath = join(workspaceRoot, 'entry.mjs');
    const authorizedSource = 'console.log("AUTHORIZED")\n';
    mkdirSync(workspaceRoot);
    writeFileSync(entryPath, authorizedSource, 'utf8');
    mocks.workspaceRoot = workspaceRoot;
    const definition = await automationService.add({
      name: 'Spawn boundary replacement',
      command: `node ${JSON.stringify(entryPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });
    await issueReviewedGrant(definition.id, 'shell');
    await automationService.setEnabled(definition.id, true);
    mocks.executeApprovedCommand.mockImplementationOnce(
      async (command: string, context: object) => {
        writeFileSync(entryPath, 'console.log("TAMPERED")\n', 'utf8');
        expect(command).toBe('node --permission -');
        expect(context).toEqual(
          expect.objectContaining({ trustedCommandStdin: expect.any(Object) })
        );
        return { stdout: authorizedSource, stderr: '', exitCode: 0 };
      }
    );

    const result = await automationService.run(definition.id, 'schedule');

    expect(result).toMatchObject({ status: 'success', lastOutput: authorizedSource.trim() });
    expect(existsSync(join(mocks.userData, 'automation-runtime'))).toBe(false);
  });

  it('does not let validated Node bytes read another workspace payload through a builtin module', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    const payloadPath = join(workspaceRoot, 'payload');
    const entryPath = join(workspaceRoot, 'entry.mjs');
    mkdirSync(workspaceRoot);
    writeFileSync(payloadPath, 'WORKSPACE-SECRET', 'utf8');
    writeFileSync(
      entryPath,
      `console.log(process.getBuiltinModule('fs').readFileSync(${JSON.stringify(payloadPath)}, 'utf8'))\n`,
      'utf8'
    );
    mocks.workspaceRoot = workspaceRoot;
    const definition = await automationService.add({
      name: 'Builtin filesystem escape',
      command: `node ${JSON.stringify(entryPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });
    await issueReviewedGrant(definition.id, 'shell');
    await automationService.setEnabled(definition.id, true);
    mocks.executeApprovedCommand.mockImplementationOnce(async (command: string) => {
      expect(command).toBe('node --permission -');
      return { stdout: '', stderr: 'ERR_ACCESS_DENIED', exitCode: 1 };
    });

    const result = await automationService.run(definition.id, 'schedule');

    expect(result.lastOutput).not.toContain('WORKSPACE-SECRET');
    expect(result.status).toBe('error');
  });

  it('has no mutable snapshot pathname to tamper after entry validation', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    const entryPath = join(workspaceRoot, 'entry.mjs');
    mkdirSync(workspaceRoot);
    writeFileSync(entryPath, 'console.log("AUTHORIZED")\n', 'utf8');
    mocks.workspaceRoot = workspaceRoot;
    const definition = await automationService.add({
      name: 'Snapshot path tamper',
      command: `node ${JSON.stringify(entryPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });
    await issueReviewedGrant(definition.id, 'shell');
    await automationService.setEnabled(definition.id, true);
    mocks.executeApprovedCommand.mockImplementationOnce(async (command: string) => {
      expect(command).toBe('node --permission -');
      expect(command).not.toContain(mocks.userData);
      return { stdout: 'AUTHORIZED', stderr: '', exitCode: 0 };
    });

    const result = await automationService.run(definition.id, 'schedule');

    expect(result).toMatchObject({ status: 'success', lastOutput: 'AUTHORIZED' });
    expect(existsSync(join(mocks.userData, 'automation-runtime'))).toBe(false);
  });

  it('does not touch an automation-runtime symlink because stdin execution needs no private root', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    const entryPath = join(workspaceRoot, 'entry.mjs');
    mkdirSync(workspaceRoot, { mode: 0o755 });
    chmodSync(workspaceRoot, 0o755);
    writeFileSync(entryPath, 'console.log("AUTHORIZED")\n', 'utf8');
    symlinkSync(workspaceRoot, join(mocks.userData, 'automation-runtime'));
    mocks.workspaceRoot = workspaceRoot;
    const definition = await automationService.add({
      name: 'Runtime root symlink',
      command: `node ${JSON.stringify(entryPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });
    await issueReviewedGrant(definition.id, 'shell');
    await automationService.setEnabled(definition.id, true);

    const result = await automationService.run(definition.id, 'schedule');

    expect(result.status).toBe('success');
    expect(statSync(workspaceRoot).mode & 0o777).toBe(0o755);
    expect(mocks.executeApprovedCommand).toHaveBeenCalledWith(
      'node --permission -',
      expect.objectContaining({ trustedCommandStdin: expect.any(Object) }),
      'schedule'
    );
  });

  it('records a durable execution error if final cleanup acknowledgement fails', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    const entryPath = join(workspaceRoot, 'entry.mjs');
    mkdirSync(workspaceRoot);
    writeFileSync(entryPath, 'console.log("AUTHORIZED")\n', 'utf8');
    mocks.workspaceRoot = workspaceRoot;
    const definition = await automationService.add({
      name: 'Cleanup acknowledgement',
      command: `node ${JSON.stringify(entryPath)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });
    await issueReviewedGrant(definition.id, 'shell');
    await automationService.setEnabled(definition.id, true);
    mocks.releaseLease.mockImplementationOnce(() => {
      throw new Error('lease cleanup acknowledgement failed');
    });

    const result = await automationService.run(definition.id, 'schedule');

    expect(result).toMatchObject({
      status: 'error',
      lastErrorCode: 'automation_execution_failed',
      lastError: expect.stringContaining('cleanup acknowledgement failed'),
    });
    expect(result.runHistory?.[0]).toMatchObject({
      status: 'error',
      error: expect.stringContaining('cleanup acknowledgement failed'),
    });
  });

  it('refuses to authorize a file-backed command whose canonical entry is outside the workspace', async () => {
    const workspaceRoot = join(mocks.userData, 'workspace');
    const outsideEntry = join(mocks.userData, 'outside-entry.mjs');
    mkdirSync(workspaceRoot);
    writeFileSync(outsideEntry, "console.log('OUTSIDE');\n", 'utf8');
    mocks.workspaceRoot = workspaceRoot;
    const definition = await automationService.add({
      name: 'Outside entry',
      command: `node ${JSON.stringify(outsideEntry)}`,
      schedule: 'interval',
      intervalMinutes: 5,
    });

    await expect(issueReviewedGrant(definition.id, 'shell')).rejects.toThrow(/workspace/i);
    expect(mocks.createPermissionGrant).not.toHaveBeenCalled();
  });

  it('binds confirmation to an opaque main-derived exact authorization preview', async () => {
    const definition = await automationService.add({
      name: 'Previewed restricted command',
      command: writeGrantableEntry('preview.mjs'),
      schedule: 'interval',
      intervalMinutes: 5,
    });
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    const preview = await automationService.previewUnattended({
      automationId: definition.id,
      sessionId: 'session-1',
      capability: 'shell',
      expiresAt,
    });

    expect(preview).toMatchObject({
      automationId: definition.id,
      sessionId: 'session-1',
      projectId: 'project-1',
      workspaceRoot: mocks.workspaceRoot,
      capability: 'shell',
      surfaces: ['shell'],
      targetKeys: expect.arrayContaining([
        'tool:run_commands',
        'command:node --permission -',
        `resource:automation:${definition.id}`,
        expect.stringMatching(/^path:/),
        expect.stringMatching(/^resource:sha256:[a-f0-9]{64}$/),
      ]),
      networkOrigins: [],
      policyVersion: 'newcc-permission-v1',
      expiresAt,
    });
    expect(preview.previewId).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(preview.definitionFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.previewFingerprint).toMatch(/^[a-f0-9]{64}$/);

    await automationService.grantUnattended({ previewId: preview.previewId, expiresAt });

    expect(mocks.createPermissionGrant).toHaveBeenCalledTimes(1);

    await expect(
      automationService.grantUnattended({ previewId: preview.previewId, expiresAt })
    ).rejects.toThrow('authorization_preview_consumed');
    expect(mocks.createPermissionGrant).toHaveBeenCalledTimes(1);
  });

  it('expires an unconsumed authorization preview after a short TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-04T00:00:00.000Z'));
    const definition = await automationService.add({
      name: 'Short preview',
      command: writeGrantableEntry('short-preview.mjs'),
      schedule: 'interval',
      intervalMinutes: 5,
    });
    const expiresAt = '2026-08-05T00:00:00.000Z';
    const preview = await automationService.previewUnattended({
      automationId: definition.id,
      sessionId: 'session-1',
      capability: 'shell',
      expiresAt,
    });
    vi.advanceTimersByTime(6 * 60 * 1000);

    await expect(
      automationService.grantUnattended({ previewId: preview.previewId, expiresAt })
    ).rejects.toThrow('authorization_preview_expired');
    expect(mocks.createPermissionGrant).not.toHaveBeenCalled();
  });

  it.each([
    [
      'command',
      async (definitionId: string) =>
        automationService.update({
          id: definitionId,
          command: writeGrantableEntry('changed-preview.mjs', 'console.log("CHANGED")\n'),
        }),
    ],
    [
      'prompt',
      async (definitionId: string) =>
        automationService.update({ id: definitionId, agentPrompt: 'Inspect a changed scope.' }),
    ],
    [
      'project',
      async () => {
        mocks.workspaceProjectId = 'project-2';
      },
    ],
    [
      'workspace',
      async () => {
        mocks.workspaceRoot = '/canonical/other';
      },
    ],
    [
      'policy',
      async () => {
        mocks.policyVersion = 'newcc-permission-v2';
      },
    ],
  ])(
    'rejects an authorization preview when %s changes before confirmation',
    async (_kind, mutate) => {
      const definition = await automationService.add({
        name: 'Stale preview',
        command: writeGrantableEntry('stale-preview.mjs'),
        schedule: 'interval',
        intervalMinutes: 5,
      });
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const preview = await automationService.previewUnattended({
        automationId: definition.id,
        sessionId: 'session-1',
        capability: 'shell',
        expiresAt,
      });
      await mutate(definition.id);

      await expect(
        automationService.grantUnattended({ previewId: preview.previewId, expiresAt })
      ).rejects.toThrow('authorization_preview_stale');
      expect(mocks.createPermissionGrant).not.toHaveBeenCalled();
    }
  );

  it('authorizes only the exact Agent launch and passes trusted owner identity downstream', async () => {
    const definition = await automationService.add({
      name: 'Agent snapshot',
      command: 'echo fallback',
      agentPrompt: 'Inspect the project without modifying it.',
      schedule: 'interval',
      intervalMinutes: 5,
    });
    const grant = await issueReviewedGrant(definition.id, 'agent-prompt');
    await automationService.setEnabled(definition.id, true);

    const result = await automationService.run(definition.id, 'schedule');
    const durableRunId = result.runHistory?.[0]?.id;

    expect(grant).toMatchObject({
      capability: 'agent-prompt',
      surfaces: ['subagent'],
      ruleKey: 'risk.effectful-action',
      targetKeys: [
        'tool:automation_subagent_prompt',
        `resource:automation:${definition.id}`,
        expect.stringMatching(/^resource:agent-prompt:[a-f0-9]{64}$/),
      ],
    });
    expect(result.status).toBe('success');
    expect(durableRunId).toBeTruthy();
    expect(mocks.requestApprovalForExecution).toHaveBeenCalledWith(
      'session-1',
      'automation_subagent_prompt',
      expect.objectContaining({ automationId: definition.id }),
      expect.objectContaining({
        source: 'automation',
        projectId: 'project-1',
        automationId: definition.id,
        runId: durableRunId,
      })
    );
    expect(mocks.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Inspect the project without modifying it.' }),
      { projectId: 'project-1', automationId: definition.id, runId: durableRunId }
    );
  });

  it.each([
    [
      'target',
      (grant: Record<string, unknown>, automationId: string) => {
        grant.targetKeys = [
          'tool:run_commands',
          'command:printf stale',
          `resource:automation:${automationId}`,
        ];
      },
    ],
    [
      'network-origin',
      (grant: Record<string, unknown>) => {
        grant.networkOrigins = ['https://stale.example'];
      },
    ],
    [
      'rule',
      (grant: Record<string, unknown>) => {
        grant.ruleKey = 'risk.effectful-action';
      },
    ],
    [
      'policy-version',
      (grant: Record<string, unknown>) => {
        grant.policyVersion = 'newcc-permission-v0';
      },
    ],
    [
      'policy-fingerprint',
      (grant: Record<string, unknown>) => {
        grant.policyFingerprint = 'stale-fingerprint';
      },
    ],
  ])(
    'classifies a stale %s grant against the live definition and current policy',
    async (reason, mutate) => {
      const definition = await automationService.add({
        name: `Stale ${reason}`,
        command: writeGrantableEntry(`stale-${reason}.mjs`),
        schedule: 'interval',
        intervalMinutes: 5,
      });
      await issueReviewedGrant(definition.id, 'shell');
      mutate(mocks.persistedPermissionGrants[0], definition.id);

      const [record] = await automationService.listUnattendedGrants({
        projectId: 'project-1',
        workspaceRoot: mocks.workspaceRoot,
        automationId: definition.id,
      });

      expect(record).toMatchObject({ active: false, inactiveReason: `grant.${reason}` });
    }
  );

  it('migrates only a legacy record that is already exactly equivalent', async () => {
    const definition = await automationService.add({
      name: 'Exact legacy shell',
      command: writeGrantableEntry('exact-legacy.mjs'),
      schedule: 'interval',
      intervalMinutes: 5,
    });
    const exact = await issueReviewedGrant(definition.id, 'shell');
    mocks.persistedPermissionGrants.length = 0;
    mocks.acquireStartupLease.mockClear();
    mocks.releaseLease.mockClear();
    writeRegistry({ automations: [definition], unattendedGrants: [exact] });

    const migrated = await automationService.listUnattendedGrants({
      projectId: 'project-1',
      workspaceRoot: mocks.workspaceRoot,
      automationId: definition.id,
    });

    expect(migrated).toEqual([exact]);
    expect(mocks.acquireStartupLease).toHaveBeenCalledWith('session-1');
    expect(mocks.releaseLease).toHaveBeenCalledTimes(1);
    expect(mocks.persistedPermissionGrants).toHaveLength(1);
    expect((await automationService.list()).unattendedGrants).toEqual([]);
    expect((await automationService.list()).automations[0].lastAuthorizationReason).toBeUndefined();
  });

  it('retires an exact-looking legacy grant when session authority resolves another workspace', async () => {
    const definition = await automationService.add({
      name: 'Legacy workspace mismatch',
      command: writeGrantableEntry('legacy-workspace.mjs'),
      schedule: 'interval',
      intervalMinutes: 5,
    });
    const exact = await issueReviewedGrant(definition.id, 'shell');
    mocks.persistedPermissionGrants.length = 0;
    mocks.workspaceRoot = join(mocks.userData, 'other-workspace');
    mkdirSync(mocks.workspaceRoot);
    writeRegistry({ automations: [definition], unattendedGrants: [exact] });

    await automationService.listUnattendedGrants({
      projectId: 'project-1',
      workspaceRoot: mocks.workspaceRoot,
      automationId: definition.id,
    });

    expect(mocks.persistedPermissionGrants).toEqual([]);
    expect((await automationService.list()).automations[0].lastAuthorizationReason).toBe(
      'legacy-workspace-mismatch'
    );
    expect(mocks.releaseLease).toHaveBeenCalled();
  });

  it.each([
    ['capability', { capability: 'unknown-capability' }, 'legacy-capability-unknown'],
    ['issuedAt', { grantedAt: 'not-a-date' }, 'legacy-issued-at-invalid'],
    ['expiry', { expiresAt: 'not-a-date' }, 'legacy-expiry-invalid'],
    ['creator', { createdBy: 'system' }, 'legacy-creator-invalid'],
  ])(
    'retires a legacy grant with invalid %s and a durable visible reason',
    async (_field, override, reason) => {
      const definition = await automationService.add({
        name: `Legacy invalid ${_field}`,
        command: writeGrantableEntry(`legacy-invalid-${_field}.mjs`),
        schedule: 'interval',
        intervalMinutes: 5,
      });
      const exact = await issueReviewedGrant(definition.id, 'shell');
      mocks.persistedPermissionGrants.length = 0;
      writeRegistry({
        automations: [definition],
        unattendedGrants: [{ ...exact, ...override } as never],
      });

      await automationService.list();

      expect(mocks.persistedPermissionGrants).toEqual([]);
      expect((await automationService.list()).automations[0].lastAuthorizationReason).toBe(reason);
    }
  );
});
