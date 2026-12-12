import { describe, expect, it, vi } from 'vitest';
import {
  AutomationAuthorizationMutationError,
  createElectronAutomationAuthorizationPort,
  type AutomationAuthorizationCapability,
} from '../../src/features/automation-management/model/unattended-authorization';

const capabilities: AutomationAuthorizationCapability[] = [
  {
    id: 'auto-shell:shell',
    label: 'Shell cleanup',
    description: 'Shell command capability',
    automationId: 'auto-shell',
    capability: 'shell',
  },
  {
    id: 'auto-agent:agent-prompt',
    label: 'Agent review',
    description: 'Agent prompt capability',
    automationId: 'auto-agent',
    capability: 'agent-prompt',
  },
];

const project = {
  projectId: 'project-1',
  projectName: 'New CC',
  workspaceRoot: '/workspace/new-cc',
};

describe('Electron unattended authorization adapter', () => {
  it('fails closed unless all three real preload methods and a session are present', () => {
    expect(
      createElectronAutomationAuthorizationPort(undefined, {
        sessionId: 'session-1',
        project,
        capabilities,
      })
    ).toBeNull();
    expect(
      createElectronAutomationAuthorizationPort(
        {
          listUnattendedGrants: vi.fn(),
          previewUnattended: vi.fn(),
          grantUnattended: vi.fn(),
        },
        { sessionId: 'session-1', project, capabilities }
      )
    ).toBeNull();
    expect(
      createElectronAutomationAuthorizationPort(
        {
          listUnattendedGrants: vi.fn(),
          previewUnattended: vi.fn(),
          grantUnattended: vi.fn(),
          revokeUnattended: vi.fn(),
        },
        { sessionId: '', project, capabilities }
      )
    ).toBeNull();
  });

  it('maps real grant records into an aggregate backend snapshot', async () => {
    const api = {
      listUnattendedGrants: vi.fn(async () => [
        {
          id: 'grant-shell',
          automationId: 'auto-shell',
          sessionId: 'session-1',
          projectId: 'project-1',
          workspaceRoot: '/workspace/new-cc',
          capability: 'shell' as const,
          grantedAt: '2026-08-02T01:00:00.000Z',
          expiresAt: '2026-08-03T01:00:00.000Z',
          surfaces: ['shell'],
          targetKeys: ['tool:run_commands', 'command:printf cleanup'],
          networkOrigins: [],
          createdBy: 'user:session-1',
          policyVersion: 'newcc-permission-v1',
          policyFingerprint: 'fingerprint-shell',
          active: true,
        },
        {
          id: 'grant-revoked',
          automationId: 'auto-agent',
          sessionId: 'session-1',
          projectId: 'project-1',
          workspaceRoot: '/workspace/new-cc',
          capability: 'agent-prompt' as const,
          grantedAt: '2026-08-01T01:00:00.000Z',
          expiresAt: '2026-08-03T01:00:00.000Z',
          revokedAt: '2026-08-02T00:00:00.000Z',
          active: false,
          inactiveReason: 'grant.revoked',
        },
      ]),
      previewUnattended: vi.fn(),
      grantUnattended: vi.fn(),
      revokeUnattended: vi.fn(),
    };
    const port = createElectronAutomationAuthorizationPort(api, {
      sessionId: 'session-1',
      project,
      capabilities,
      now: () => Date.parse('2026-08-02T02:00:00.000Z'),
    });

    const result = await port?.read(project);

    expect(api.listUnattendedGrants).toHaveBeenCalledWith('session-1');
    expect(result?.state).toBe('active');
    expect(result?.grants).toHaveLength(2);
    expect(result?.grants[0]).toMatchObject({
      grantId: 'grant-shell',
      surfaces: ['shell'],
      targets: ['tool:run_commands', 'command:printf cleanup'],
      origins: [],
      createdBy: 'user:session-1',
      policyVersion: 'newcc-permission-v1',
      policyFingerprint: 'fingerprint-shell',
    });
    expect(result?.grants[1]).toMatchObject({
      grantId: 'grant-revoked',
      revokedAt: '2026-08-02T00:00:00.000Z',
    });
    expect(result?.revocationTargets).toEqual([
      { id: 'grant-shell', label: 'Shell cleanup', grantIds: ['grant-shell'] },
    ]);
  });

  it('trusts backend active classification and keeps stale unrevoked grants revocable', async () => {
    const api = {
      listUnattendedGrants: vi.fn(async () => [
        {
          id: 'grant-stale',
          automationId: 'auto-shell',
          sessionId: 'session-1',
          projectId: 'project-1',
          workspaceRoot: '/workspace/new-cc',
          capability: 'shell' as const,
          grantedAt: '2026-08-02T01:00:00.000Z',
          expiresAt: '2030-08-03T01:00:00.000Z',
          active: false,
          inactiveReason: 'grant.target',
        },
      ]),
      previewUnattended: vi.fn(),
      grantUnattended: vi.fn(),
      revokeUnattended: vi.fn(),
    };
    const port = createElectronAutomationAuthorizationPort(api, {
      sessionId: 'session-1',
      project,
      capabilities,
      now: () => Date.parse('2026-08-02T02:00:00.000Z'),
    });

    const result = await port?.read(project);

    expect(result?.state).toBe('expired');
    expect(result?.grantedCapabilityIds).toEqual([]);
    expect(result?.grants[0]).toMatchObject({ inactiveReason: 'grant.target' });
    expect(result?.revocationTargets).toEqual([
      { id: 'grant-stale', label: 'Shell cleanup', grantIds: ['grant-stale'] },
    ]);
  });

  it('grants actual automation capabilities without sending renderer-owned project authority', async () => {
    const expiresAt = '2026-08-09T02:00:00.000Z';
    const api = {
      listUnattendedGrants: vi.fn(async () => []),
      previewUnattended: vi.fn(async () => ({
        previewId: 'preview-agent',
        automationId: 'auto-agent',
        sessionId: 'session-1',
        projectId: 'project-1',
        workspaceRoot: '/workspace/new-cc',
        capability: 'agent-prompt' as const,
        surfaces: ['subagent'],
        ruleKey: 'risk.effectful-action',
        targetKeys: ['tool:automation_subagent_prompt'],
        networkOrigins: [],
        policyVersion: 'newcc-permission-v1',
        policyFingerprint: 'policy-fingerprint',
        definitionFingerprint: 'definition-fingerprint',
        previewFingerprint: 'preview-fingerprint',
        expiresAt,
        previewExpiresAt: '2026-08-02T02:05:00.000Z',
      })),
      grantUnattended: vi.fn(async (request: Record<string, unknown>) => request),
      revokeUnattended: vi.fn(),
    };
    const port = createElectronAutomationAuthorizationPort(api, {
      sessionId: 'session-1',
      project,
      capabilities,
    });

    const previews = await port?.preview({
      capabilityIds: ['auto-agent:agent-prompt'],
      expiresAt,
    });
    await port?.grant({
      previewIds: previews?.map((preview) => preview.previewId) ?? [],
      expiresAt,
    });

    expect(api.previewUnattended).toHaveBeenCalledWith({
      automationId: 'auto-agent',
      sessionId: 'session-1',
      capability: 'agent-prompt',
      expiresAt,
    });
    expect(api.grantUnattended).toHaveBeenCalledWith({
      previewId: 'preview-agent',
      expiresAt,
    });
    expect(api.grantUnattended.mock.calls[0]?.[0]).not.toHaveProperty('projectId');
    expect(api.grantUnattended.mock.calls[0]?.[0]).not.toHaveProperty('workspaceRoot');
  });

  it('re-reads after a backend revoke instead of deleting a local record', async () => {
    const api = {
      listUnattendedGrants: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]),
      previewUnattended: vi.fn(),
      grantUnattended: vi.fn(),
      revokeUnattended: vi.fn(async () => ({ id: 'grant-shell', revokedAt: 'now' })),
    };
    const port = createElectronAutomationAuthorizationPort(api, {
      sessionId: 'session-1',
      project,
      capabilities,
    });

    const result = await port?.revoke('grant-shell');

    expect(api.revokeUnattended).toHaveBeenCalledWith('grant-shell', 'session-1');
    expect(api.listUnattendedGrants).toHaveBeenCalledTimes(1);
    expect(result?.state).toBe('disabled');
  });

  it('returns refreshed backend truth with a partial multi-grant failure', async () => {
    const shellGrant = {
      id: 'grant-shell',
      automationId: 'auto-shell',
      sessionId: 'session-1',
      projectId: 'project-1',
      workspaceRoot: '/workspace/new-cc',
      capability: 'shell' as const,
      grantedAt: '2026-08-02T01:00:00.000Z',
      expiresAt: '2026-08-03T01:00:00.000Z',
    };
    const api = {
      listUnattendedGrants: vi.fn(async () => [shellGrant]),
      previewUnattended: vi.fn(async (request: { automationId: string }) => ({
        previewId: `preview-${request.automationId}`,
        automationId: request.automationId,
        sessionId: 'session-1',
        projectId: 'project-1',
        workspaceRoot: '/workspace/new-cc',
        capability:
          request.automationId === 'auto-shell' ? ('shell' as const) : ('agent-prompt' as const),
        surfaces: request.automationId === 'auto-shell' ? ['shell'] : ['subagent'],
        ruleKey: 'risk.safe',
        targetKeys: ['tool:test'],
        networkOrigins: [],
        policyVersion: 'newcc-permission-v1',
        policyFingerprint: 'policy',
        definitionFingerprint: 'definition',
        previewFingerprint: 'preview',
        expiresAt: '2026-08-03T01:00:00.000Z',
        previewExpiresAt: '2026-08-02T02:05:00.000Z',
      })),
      grantUnattended: vi
        .fn()
        .mockResolvedValueOnce(shellGrant)
        .mockRejectedValueOnce(new Error('Agent grant rejected.')),
      revokeUnattended: vi.fn(),
    };
    const port = createElectronAutomationAuthorizationPort(api, {
      sessionId: 'session-1',
      project,
      capabilities,
      now: () => Date.parse('2026-08-02T02:00:00.000Z'),
    });

    const previews = await port?.preview({
      capabilityIds: ['auto-shell:shell', 'auto-agent:agent-prompt'],
      expiresAt: '2026-08-03T01:00:00.000Z',
    });
    const error = await port
      ?.grant({
        previewIds: previews?.map((preview) => preview.previewId) ?? [],
        expiresAt: '2026-08-03T01:00:00.000Z',
      })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(AutomationAuthorizationMutationError);
    expect((error as AutomationAuthorizationMutationError).message).toBe('Agent grant rejected.');
    expect((error as AutomationAuthorizationMutationError).snapshot.grants).toHaveLength(1);
    expect(api.listUnattendedGrants).toHaveBeenCalledWith('session-1');
  });
});
