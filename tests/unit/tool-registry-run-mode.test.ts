import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type {
  PermissionGrant,
  PermissionGrantStore,
  PolicyAcknowledgement,
  PolicyProfileInput,
} from '@electron/modules/execution-policy';

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  BrowserWindow: class BrowserWindow {},
}));

import { buildAgentWorkspaceCompatHandler } from '@electron/modules/oria-engine/agentCompatBridge';
import { ToolRegistryService } from '@electron/modules/tool-registry/service';

const POLICY_VERSION = 'newcc-permission-v1';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((onResolve) => {
    resolve = onResolve;
  });
  return { promise, resolve };
}

function acknowledgement(runMode: PolicyProfileInput['runMode']): PolicyAcknowledgement {
  return {
    runMode,
    policyVersion: POLICY_VERSION,
    profile: {
      version: POLICY_VERSION,
      runMode,
      source: 'interactive',
      environment: 'local',
      allowRecoverableWithoutPrompt: runMode === 'free',
      requireApprovalForEffects: runMode === 'strict',
      smartReviewEnabled: runMode === 'standard',
      requireDurableGrantForUnattended: false,
    },
  };
}

function durableGrant(overrides: Partial<PermissionGrant> = {}): PermissionGrant {
  return {
    id: 'grant-1',
    scope: 'always',
    surfaces: ['shell'],
    ruleKey: 'risk.effectful-action',
    targetKeys: ['tool:run_commands'],
    networkOrigins: [],
    createdBy: 'user',
    grantedAt: '2026-08-04T00:00:00.000Z',
    expiresAt: '2099-08-04T00:00:00.000Z',
    policyVersion: POLICY_VERSION,
    policyFingerprint: 'fixture-policy',
    ...overrides,
  };
}

function harness(grants: PermissionGrant[] = []) {
  let activeProfile = acknowledgement('standard').profile;
  const engine = {
    evaluate: vi.fn(),
    resolvePrompt: vi.fn(),
    setProfile: vi.fn((profile: PolicyProfileInput) => {
      const ack = acknowledgement(profile.runMode);
      activeProfile = ack.profile;
      return ack;
    }),
    getProfile: vi.fn(() => activeProfile),
  };
  const grantStore: PermissionGrantStore = {
    createGrant: vi.fn(async (grant) => grant),
    listGrants: vi.fn(async () => grants),
    revokeGrant: vi.fn(async (id, revokedAt) => {
      const grant = grants.find((candidate) => candidate.id === id);
      return grant ? { ...grant, revokedAt } : null;
    }),
    match: vi.fn(async () => null),
  };
  const service = new ToolRegistryService(
    { buildBrowserTools: () => [], buildComputerUseTools: () => [] },
    undefined,
    { permissionEngine: engine, permissionGrantStore: grantStore }
  );
  return { engine, grantStore, service };
}

describe('ToolRegistryService canonical Run Mode controller', () => {
  it('applies workspace compatibility before compiling the same long-lived engine', async () => {
    const { engine, service } = harness();
    const setWorkspaceMode = vi.fn(async (mode) => ({ workspaceMode: mode }));
    service.setRunModeWorkspaceCompatibilityPort(setWorkspaceMode);

    await expect(service.setRunMode('free')).resolves.toEqual(acknowledgement('free'));

    expect(setWorkspaceMode).toHaveBeenCalledWith('autonomous-sandbox');
    expect(engine.setProfile).toHaveBeenCalledWith({ runMode: 'free' });
    expect(service.getRunMode()).toEqual(acknowledgement('free'));
  });

  it('updates the compatibility workspace and policy engine without a legacy orchestrator', async () => {
    const { service } = harness();
    const workspace = buildAgentWorkspaceCompatHandler();
    service.setRunModeWorkspaceCompatibilityPort(async (mode) => ({
      workspaceMode: (await workspace.set(mode)).mode,
    }));
    for (const [runMode, workspaceMode] of [
      ['strict', 'strict'],
      ['standard', 'guided'],
      ['free', 'autonomous-sandbox'],
    ] as const) {
      await expect(service.setRunMode(runMode)).resolves.toMatchObject({ runMode });
      await expect(workspace.get()).resolves.toBe(workspaceMode);
    }
  });

  it('does not expose the legacy policy-object mutation authority', () => {
    const { service } = harness();

    expect(service).not.toHaveProperty('setPermissionPolicy');
  });

  it('fails closed before changing the engine when workspace compatibility rejects the mode', async () => {
    const { engine, service } = harness();
    service.setRunModeWorkspaceCompatibilityPort(async () => ({ workspaceMode: 'guided' }));

    await expect(service.setRunMode('free')).rejects.toThrow(/workspace mode acknowledgement/i);

    expect(engine.setProfile).not.toHaveBeenCalled();
    expect(service.getRunMode()).toEqual(acknowledgement('standard'));
  });

  it('serializes concurrent main-process transitions', async () => {
    const { engine, service } = harness();
    const first = deferred<{ workspaceMode: 'autonomous-sandbox' }>();
    const setWorkspaceMode = vi.fn((mode) =>
      mode === 'autonomous-sandbox'
        ? first.promise
        : Promise.resolve({ workspaceMode: mode as 'strict' })
    );
    service.setRunModeWorkspaceCompatibilityPort(setWorkspaceMode);

    const free = service.setRunMode('free');
    const strict = service.setRunMode('strict');
    await Promise.resolve();
    expect(setWorkspaceMode).toHaveBeenCalledTimes(1);
    first.resolve({ workspaceMode: 'autonomous-sandbox' });

    await expect(free).resolves.toMatchObject({ runMode: 'free' });
    await expect(strict).resolves.toMatchObject({ runMode: 'strict' });
    expect(engine.setProfile.mock.calls.map(([profile]) => profile.runMode)).toEqual([
      'free',
      'strict',
    ]);
  });

  it.each([
    ['engine rollback throws', 'engine-throw'],
    ['engine rollback acknowledgement mismatches', 'engine-mismatch'],
    ['workspace rollback rejects', 'workspace-reject'],
    ['workspace rollback acknowledgement mismatches', 'workspace-mismatch'],
  ] as const)(
    'fails closed when %s and still attempts both rollback sides',
    async (_name, failure) => {
      const { engine, service } = harness();
      engine.setProfile
        .mockImplementationOnce(() => acknowledgement('strict'))
        .mockImplementationOnce(() => {
          if (failure === 'engine-throw') throw new Error('engine rollback failed');
          if (failure === 'engine-mismatch') return acknowledgement('free');
          return acknowledgement('standard');
        });

      type WorkspaceMode = 'guided' | 'strict' | 'autonomous-sandbox';
      let workspaceCall = 0;
      const setWorkspaceMode = vi.fn(
        async (mode: WorkspaceMode): Promise<{ workspaceMode: WorkspaceMode }> => {
          workspaceCall += 1;
          if (workspaceCall === 1) return { workspaceMode: mode };
          if (failure === 'workspace-reject') throw new Error('workspace rollback failed');
          if (failure === 'workspace-mismatch') return { workspaceMode: 'strict' };
          return { workspaceMode: mode };
        }
      );
      service.setRunModeWorkspaceCompatibilityPort(setWorkspaceMode);

      await expect(service.setRunMode('free')).rejects.toThrow(/controller is inconsistent/i);
      expect(engine.setProfile).toHaveBeenCalledTimes(2);
      expect(setWorkspaceMode.mock.calls.map(([mode]) => mode)).toEqual([
        'autonomous-sandbox',
        'guided',
      ]);
    }
  );

  it('lists only active durable grants and revokes only a listed durable grant', async () => {
    const active = durableGrant();
    const grants = [
      active,
      durableGrant({ id: 'session-grant', scope: 'session', sessionId: 'session-1' }),
      durableGrant({ id: 'expired-grant', expiresAt: '2020-01-01T00:00:00.000Z' }),
      durableGrant({ id: 'revoked-grant', revokedAt: '2026-08-04T01:00:00.000Z' }),
    ];
    const { grantStore, service } = harness(grants);

    await expect(service.listPermissionGrants()).resolves.toEqual([active]);
    await expect(service.revokePermissionGrant('session-grant')).resolves.toBeNull();
    await expect(service.revokePermissionGrant('missing')).resolves.toBeNull();
    await expect(service.revokePermissionGrant('grant-1')).resolves.toMatchObject({
      id: 'grant-1',
      revokedAt: expect.any(String),
    });
    expect(grantStore.revokeGrant).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'a mismatched id',
      { ...durableGrant(), id: 'other-grant', revokedAt: '2026-08-04T01:00:00.000Z' },
    ],
    ['a missing revokedAt', durableGrant()],
    ['an invalid revokedAt', { ...durableGrant(), revokedAt: 'not-a-date' }],
  ])('rejects %s from the durable grant store acknowledgement', async (_case, acknowledgement) => {
    const { grantStore, service } = harness([durableGrant()]);
    vi.mocked(grantStore.revokeGrant).mockResolvedValueOnce(acknowledgement);

    await expect(service.revokePermissionGrant('grant-1')).rejects.toThrow(/acknowledgement/i);
  });
});
