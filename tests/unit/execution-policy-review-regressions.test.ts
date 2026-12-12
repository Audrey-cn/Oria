import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@electron/modules/agent-bridge/kernel/kernel-config-store', () => ({
  readKernelSettings: vi.fn(() => ({})),
  writeKernelSettings: vi.fn(),
}));

import {
  InMemoryPermissionGrantStore,
  NewCcPermissionEngine,
  adaptToolPermissionSurface,
  createSurfaceCapabilityResolver,
  isActiveGrant,
  issueTrustedSubagentBoundary,
  readTrustedSubagentBoundary,
  subagentPermissionBoundaryAuthority,
  type PermissionGrant,
  type PermissionGrantStore,
} from '@electron/modules/execution-policy';
import {
  getCuaDriverPermissionStatus,
  type CuaDriverPermissionStatus,
} from '@electron/modules/computer-use/cua-driver-runtime';
import { KernelManager } from '@electron/modules/agent-bridge/kernel-manager';
import { ApprovalManager } from '@electron/modules/tool-registry/approval-manager';

const temporaryPaths: string[] = [];

class DeferredGrantStore implements PermissionGrantStore {
  private readonly backing = new InMemoryPermissionGrantStore();
  private releasePersistence!: () => void;
  private markPersistenceStarted!: () => void;
  readonly persistenceStarted = new Promise<void>((resolve) => {
    this.markPersistenceStarted = resolve;
  });
  private readonly persistenceReleased = new Promise<void>((resolve) => {
    this.releasePersistence = resolve;
  });

  constructor(private readonly revokeFailure?: 'null' | 'throw') {}

  async createGrant(grant: PermissionGrant): Promise<PermissionGrant> {
    const persisted = await this.backing.createGrant(grant);
    this.markPersistenceStarted();
    await this.persistenceReleased;
    return persisted;
  }

  release(): void {
    this.releasePersistence();
  }

  listGrants(): Promise<PermissionGrant[]> {
    return this.backing.listGrants();
  }

  revokeGrant(id: string, revokedAt?: string): Promise<PermissionGrant | null> {
    if (this.revokeFailure === 'null') return Promise.resolve(null);
    if (this.revokeFailure === 'throw') return Promise.reject(new Error('rollback unavailable'));
    return this.backing.revokeGrant(id, revokedAt);
  }

  match(request: Parameters<PermissionGrantStore['match']>[0]): Promise<PermissionGrant | null> {
    return this.backing.match(request);
  }
}

afterEach(async () => {
  await Promise.all(
    temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  );
});

function permissionRequest(adapted: ReturnType<typeof adaptToolPermissionSurface>) {
  return {
    requestId: 'review-request',
    sessionId: 'root-session',
    runId: 'root-run',
    toolCallId: 'review-call',
    source: 'interactive' as const,
    environment: 'local' as const,
    runMode: 'free' as const,
    workspaceRoot: process.cwd(),
    toolName: 'review-tool',
    ...adapted,
  };
}

function unknownStatus(execute: () => string): CuaDriverPermissionStatus {
  return getCuaDriverPermissionStatus(
    { installed: true, mcpCommand: '/trusted/cua-driver' },
    execute
  );
}

describe('Task 8 review regressions', () => {
  it.each([
    {
      label: 'malformed output',
      execute: () => '{not-json',
      reason: 'malformed-output',
      detail: /malformed/i,
    },
    {
      label: 'JSON null output',
      execute: () => 'null',
      reason: 'malformed-output',
      detail: /malformed/i,
    },
    {
      label: 'JSON scalar output',
      execute: () => '42',
      reason: 'malformed-output',
      detail: /malformed/i,
    },
    {
      label: 'JSON array output',
      execute: () => '[true, false]',
      reason: 'malformed-output',
      detail: /malformed/i,
    },
    {
      label: 'command failure',
      execute: () => {
        throw new Error('permission probe failed');
      },
      reason: 'command-failed',
      detail: /failed/i,
    },
    {
      label: 'timeout',
      execute: () => {
        throw Object.assign(new Error('permission probe timed out'), { code: 'ETIMEDOUT' });
      },
      reason: 'timed-out',
      detail: /timed out/i,
    },
  ])(
    'keeps $label out of screenshot and control consent paths',
    async ({ execute, reason, detail }) => {
      const permissions = unknownStatus(execute);
      expect(permissions).toMatchObject({
        accessibility: 'unknown',
        screenRecording: 'unknown',
        unknownReason: reason,
      });

      for (const toolName of ['computer_use_desktop_screenshot', 'cua_click']) {
        const adapted = adaptToolPermissionSurface({
          toolName,
          input: {},
          facts: { desktop: { runtimeAvailable: true, tccRequired: true, ...permissions } },
        });
        const engine = new NewCcPermissionEngine({
          capabilityResolver: createSurfaceCapabilityResolver(),
        });
        engine.setProfile({ runMode: 'free' });

        await expect(engine.evaluate(permissionRequest(adapted))).resolves.toMatchObject({
          decision: 'unavailable',
          decisionSource: 'capability',
          recoveryAction: 'open-system-settings',
          reason: detail,
        });
      }
    }
  );

  it.each([
    ['computer_use_desktop_screenshot', { screenRecording: 'denied', accessibility: 'granted' }],
    ['cua_click', { screenRecording: 'granted', accessibility: 'denied' }],
  ] as const)(
    'treats denied TCC as unavailable for %s without prompting',
    async (toolName, permissions) => {
      const adapted = adaptToolPermissionSurface({
        toolName,
        input: {},
        facts: { desktop: { runtimeAvailable: true, tccRequired: true, ...permissions } },
      });
      const engine = new NewCcPermissionEngine({
        capabilityResolver: createSurfaceCapabilityResolver(),
      });
      engine.setProfile({ runMode: 'strict' });

      await expect(engine.evaluate(permissionRequest(adapted))).resolves.toMatchObject({
        decision: 'unavailable',
        decisionSource: 'capability',
        recoveryAction: 'open-system-settings',
        reason: expect.stringMatching(/denied/i),
      });
    }
  );

  it.runIf(process.platform !== 'win32')(
    'requires a real executable file instead of mere filesystem existence on POSIX',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'newcc-executable-'));
      temporaryPaths.push(root);
      const nonExecutable = join(root, 'non-executable');
      const directory = join(root, 'directory-command');
      const executable = join(root, 'executable');
      await writeFile(nonExecutable, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
      await mkdir(directory);
      await writeFile(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      await chmod(nonExecutable, 0o644);
      await chmod(executable, 0o755);
      const resolver = createSurfaceCapabilityResolver();

      const resolve = async (command: string) => {
        const adapted = adaptToolPermissionSurface({
          toolName: 'run_commands',
          input: { commands: [{ command, args: [] }] },
          workspaceRoot: root,
        });
        return resolver(permissionRequest(adapted));
      };

      await expect(resolve(nonExecutable)).resolves.toMatchObject({
        available: false,
        recoveryAction: 'install-tool',
      });
      await expect(resolve(directory)).resolves.toMatchObject({
        available: false,
        recoveryAction: 'install-tool',
      });
      await expect(resolve(executable)).resolves.toMatchObject({ available: true });
    }
  );

  it('uses PATHEXT and regular-file semantics for Windows executable lookup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-windows-executable-'));
    temporaryPaths.push(root);
    await writeFile(join(root, 'tool.EXE'), 'windows executable placeholder', { mode: 0o644 });
    await mkdir(join(root, 'folder.EXE'));
    const resolver = createSurfaceCapabilityResolver({
      platform: 'win32',
      environment: { PATH: root, PATHEXT: '.EXE;.CMD' },
    });
    const resolve = async (command: string) => {
      const adapted = adaptToolPermissionSurface({
        toolName: 'run_commands',
        input: { commands: [{ command, args: [] }] },
      });
      return resolver(permissionRequest(adapted));
    };

    await expect(resolve('tool')).resolves.toMatchObject({ available: true });
    await expect(resolve('folder')).resolves.toMatchObject({
      available: false,
      recoveryAction: 'install-tool',
    });
  });

  it('revokes a previously valid child boundary when its exact root run terminates', async () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    manager.setActiveRun({
      runId: 'root-run',
      sessionId: 'root-session',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });
    const boundary = issueTrustedSubagentBoundary({
      rootSessionId: 'root-session',
      rootRunId: 'root-run',
      childSessionId: 'child-session',
      childRunId: 'child-run',
      active: true,
      allowedSurfaces: ['file'],
    });
    expect(readTrustedSubagentBoundary(boundary)).toBeDefined();
    expect(manager.clearActiveRun('root-run')).toBe(true);
    expect(readTrustedSubagentBoundary(boundary)).toBeUndefined();

    const engine = new NewCcPermissionEngine({
      capabilityResolver: createSurfaceCapabilityResolver(),
    });
    engine.setProfile({ runMode: 'strict' });
    const approval = new ApprovalManager({ permissionEngine: engine });
    const decision = await approval.requestApprovalDetailed(
      'root-session',
      'read_files',
      { files: [{ path: 'README.md' }] },
      undefined,
      undefined,
      {
        runId: 'root-run',
        source: 'subagent',
        workspaceRoot: process.cwd(),
        surfaceFacts: { subagent: boundary },
      }
    );

    expect(decision).toMatchObject({ approved: false, outcome: 'unavailable' });
    expect(approval.getPendingCalls()).toEqual([]);
    approval.clearAll();
  });

  it('revokes child permission handles immediately after root cancellation succeeds', async () => {
    const manager = new KernelManager({
      sendRunEvent: vi.fn(),
      sendToRenderer: vi.fn(),
      sendMessage: vi.fn(),
    });
    vi.spyOn(manager.nativeKernel, 'cancel').mockResolvedValue(undefined);
    manager.setActiveRun({
      runId: 'cancelled-root-run',
      sessionId: 'cancelled-root-session',
      kernelId: 'newcc-native',
      startedAt: new Date().toISOString(),
      cancelable: true,
      status: 'running',
    });
    const boundary = issueTrustedSubagentBoundary({
      rootSessionId: 'cancelled-root-session',
      rootRunId: 'cancelled-root-run',
      childSessionId: 'child-session',
      childRunId: 'child-run',
      active: true,
      allowedSurfaces: ['file'],
    });

    await expect(
      manager.cancelActiveRun('cancelled-root-session', 'cancelled-root-run')
    ).resolves.toMatchObject({ ok: true, cancelled: true });
    expect(readTrustedSubagentBoundary(boundary)).toBeUndefined();
  });

  it('rechecks root liveness before resolving a prompt and persists no stale grant', async () => {
    const store = new InMemoryPermissionGrantStore();
    subagentPermissionBoundaryAuthority.activateRoot('prompt-root-session', 'prompt-root-run');
    const boundary = issueTrustedSubagentBoundary({
      rootSessionId: 'prompt-root-session',
      rootRunId: 'prompt-root-run',
      childSessionId: 'prompt-child-session',
      childRunId: 'prompt-child-run',
      active: true,
      allowedSurfaces: ['file'],
    });
    const adapted = adaptToolPermissionSurface({
      toolName: 'read_files',
      input: { files: [{ path: 'README.md' }] },
      workspaceRoot: process.cwd(),
      facts: { subagent: boundary },
    });
    const request = {
      ...permissionRequest(adapted),
      requestId: 'prompt-request',
      sessionId: 'prompt-root-session',
      runId: 'prompt-root-run',
      toolCallId: 'prompt-call',
      source: 'subagent' as const,
    };
    const ancestry = adapted.targets.find(
      (target) => target.metadata?.capabilityRuleId === 'capability.subagent-boundary'
    );
    expect(
      subagentPermissionBoundaryAuthority.isCapabilityActive({
        handleId: String(ancestry?.metadata?.boundaryHandleId),
        rootSessionId: 'prompt-root-session',
        rootRunId: 'prompt-root-run',
        childRunId: 'prompt-child-run',
        surface: 'file',
      })
    ).toBe(true);
    const engine = new NewCcPermissionEngine({
      capabilityResolver: createSurfaceCapabilityResolver(),
      grantStore: store,
    });
    engine.setProfile({ runMode: 'strict' });

    await expect(engine.evaluate(request)).resolves.toMatchObject({
      decision: 'prompt',
      ruleId: 'mode.strict',
    });
    subagentPermissionBoundaryAuthority.revokeRoot('prompt-root-session', 'prompt-root-run');
    await expect(engine.resolvePrompt(request, 'allow-session')).resolves.toMatchObject({
      decision: 'unavailable',
      ruleId: 'capability.subagent-boundary',
    });
    await expect(store.listGrants()).resolves.toEqual([]);
  });

  it.each(['allow-session', 'allow-always'] as const)(
    'rolls back %s when the root is revoked during async grant persistence',
    async (action) => {
      const store = new DeferredGrantStore();
      subagentPermissionBoundaryAuthority.activateRoot('race-root-session', 'race-root-run');
      const boundary = issueTrustedSubagentBoundary({
        rootSessionId: 'race-root-session',
        rootRunId: 'race-root-run',
        childSessionId: 'race-child-session',
        childRunId: 'race-child-run',
        active: true,
        allowedSurfaces: ['file'],
      });
      const engine = new NewCcPermissionEngine({
        capabilityResolver: createSurfaceCapabilityResolver(),
        grantStore: store,
      });
      engine.setProfile({ runMode: 'strict' });
      const approval = new ApprovalManager({ permissionEngine: engine });
      const decision = approval.requestApprovalDetailed(
        'race-root-session',
        'read_files',
        { files: [{ path: 'README.md' }] },
        undefined,
        undefined,
        {
          runId: 'race-root-run',
          source: 'subagent',
          workspaceRoot: process.cwd(),
          surfaceFacts: { subagent: boundary },
        }
      );
      await vi.waitFor(() => expect(approval.getPendingCalls()).toHaveLength(1));
      const pending = approval.getPendingCalls()[0]!;

      const resolution = approval.resolveApproval(pending.toolCallId, action);
      await store.persistenceStarted;
      expect((await store.listGrants()).filter((grant) => isActiveGrant(grant))).toHaveLength(1);
      subagentPermissionBoundaryAuthority.revokeRoot('race-root-session', 'race-root-run');
      store.release();

      await resolution;
      await expect(decision).resolves.toMatchObject({
        approved: false,
        decision: {
          decision: 'unavailable',
          ruleId: 'capability.subagent-boundary',
        },
      });
      const settled = await decision;
      expect(settled).not.toHaveProperty('authorizedExecution');
      expect(settled).not.toHaveProperty('authorizationClaims');
      expect((await store.listGrants()).filter((grant) => isActiveGrant(grant))).toEqual([]);
      await expect(approval.resolveApproval(pending.toolCallId, action)).resolves.toMatchObject({
        outcome: 'already-resolved',
      });
      approval.clearAll();
    }
  );

  it.each(['null', 'throw'] as const)(
    'denies authorization when stale grant rollback returns %s',
    async (revokeFailure) => {
      const store = new DeferredGrantStore(revokeFailure);
      const operationalError = vi.fn();
      subagentPermissionBoundaryAuthority.activateRoot('rollback-root', 'rollback-run');
      const boundary = issueTrustedSubagentBoundary({
        rootSessionId: 'rollback-root',
        rootRunId: 'rollback-run',
        childSessionId: 'rollback-child',
        childRunId: 'rollback-child-run',
        active: true,
        allowedSurfaces: ['file'],
      });
      const engine = new NewCcPermissionEngine({
        capabilityResolver: createSurfaceCapabilityResolver(),
        grantStore: store,
        onOperationalError: operationalError,
      });
      engine.setProfile({ runMode: 'strict' });
      const approval = new ApprovalManager({ permissionEngine: engine });
      const decision = approval.requestApprovalDetailed(
        'rollback-root',
        'read_files',
        { files: [{ path: 'README.md' }] },
        undefined,
        undefined,
        {
          runId: 'rollback-run',
          source: 'subagent',
          workspaceRoot: process.cwd(),
          surfaceFacts: { subagent: boundary },
        }
      );
      await vi.waitFor(() => expect(approval.getPendingCalls()).toHaveLength(1));
      const pending = approval.getPendingCalls()[0]!;

      const resolution = approval.resolveApproval(pending.toolCallId, 'allow-session');
      await store.persistenceStarted;
      subagentPermissionBoundaryAuthority.revokeRoot('rollback-root', 'rollback-run');
      store.release();

      await resolution;
      const settled = await decision;
      expect(settled).toMatchObject({
        approved: false,
        decision: { decision: 'unavailable', ruleId: 'grant.rollback-failed' },
      });
      expect(settled).not.toHaveProperty('authorizedExecution');
      expect(settled).not.toHaveProperty('authorizationClaims');
      expect(operationalError).toHaveBeenCalledOnce();
      approval.clearAll();
    }
  );
});
