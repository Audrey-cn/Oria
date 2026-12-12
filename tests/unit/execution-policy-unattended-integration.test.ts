import { describe, expect, it } from 'vitest';
import {
  createAuthorizedExecutionAuthority,
  InMemoryPermissionGrantStore,
  NewCcPermissionEngine,
  normalizeRequest,
  parseCommandInput,
  permissionPolicyFingerprint,
  commandExecutionFingerprint,
} from '../../electron/modules/execution-policy';
import { ApprovalManager } from '../../electron/modules/tool-registry/approval-manager';
import { CommandExecutorService } from '../../electron/modules/command-executor/service';

function parsedCommand(source = 'curl https://example.com/api') {
  const parsed = parseCommandInput(source);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.command;
}

function unattendedRequest(overrides: Record<string, unknown> = {}) {
  return {
    requestId: 'automation-request-1',
    sessionId: 'session-1',
    runId: 'automation-run-1',
    toolCallId: 'automation-tool-1',
    surface: 'shell',
    action: 'execute',
    targets: [
      { kind: 'tool', value: 'run_commands', normalizedValue: 'run_commands', access: 'execute' },
      {
        kind: 'command',
        value: 'curl https://example.com/api',
        normalizedValue: 'curl https://example.com/api',
        access: 'execute',
      },
      {
        kind: 'resource',
        value: 'automation:automation-1',
        normalizedValue: 'automation:automation-1',
        access: 'execute',
      },
    ],
    source: 'automation',
    environment: 'local',
    runMode: 'free',
    workspaceRoot: '/canonical/project',
    command: parsedCommand(),
    toolName: 'run_commands',
    projectId: 'project-1',
    automationId: 'automation-1',
    policyVersion: 'newcc-permission-v1',
    policyFingerprint:
      '{"version":"newcc-permission-v1","runMode":"free","source":"interactive","environment":"local"}',
    networkOrigins: ['https://example.com'],
    ...overrides,
  };
}

describe('execution policy unattended integration', () => {
  it('canonicalizes trusted unattended scope fields before grant matching', () => {
    const normalized = normalizeRequest(
      unattendedRequest({
        projectId: ' project-1 ',
        automationId: ' automation-1 ',
        policyVersion: ' newcc-permission-v1 ',
        policyFingerprint: ' policy-fingerprint ',
        networkOrigins: ['HTTPS://EXAMPLE.COM:443/path?q=secret#fragment'],
      })
    );

    expect(normalized).toMatchObject({
      ok: true,
      request: {
        projectId: 'project-1',
        automationId: 'automation-1',
        policyVersion: 'newcc-permission-v1',
        policyFingerprint: 'policy-fingerprint',
        networkOrigins: ['https://example.com'],
      },
    });
  });

  it('does not inherit Full access when the exact unattended grant is absent', async () => {
    const engine = new NewCcPermissionEngine();
    engine.setProfile({ runMode: 'free' });

    await expect(engine.evaluate(unattendedRequest())).resolves.toMatchObject({
      decision: 'prompt',
      ruleId: 'mode.unattended-grant-required',
      decisionSource: 'mode',
    });
  });

  it('allows only the exact project, workspace, surface, targets, origin, version, and fingerprint', async () => {
    const store = new InMemoryPermissionGrantStore();
    await store.createGrant({
      id: 'unattended-grant-1',
      scope: 'unattended',
      projectId: 'project-1',
      workspaceRoot: '/canonical/project',
      surfaces: ['shell'],
      ruleKey: 'risk.network-access',
      targetKeys: [
        'tool:run_commands',
        'command:curl https://example.com/api',
        'resource:automation:automation-1',
      ],
      networkOrigins: ['https://example.com'],
      createdBy: 'user:session-1',
      grantedAt: '2026-08-04T00:00:00.000Z',
      expiresAt: '2030-08-04T00:00:00.000Z',
      policyVersion: 'newcc-permission-v1',
      policyFingerprint:
        '{"version":"newcc-permission-v1","runMode":"free","source":"interactive","environment":"local"}',
    });
    const engine = new NewCcPermissionEngine({ grantStore: store });
    engine.setProfile({ runMode: 'free' });

    await expect(engine.evaluate(unattendedRequest())).resolves.toMatchObject({
      decision: 'allow',
      decisionSource: 'grant',
      ruleId: 'grant.unattended',
    });
    await expect(
      engine.evaluate(unattendedRequest({ projectId: 'project-2' }))
    ).resolves.toMatchObject({ decision: 'prompt', ruleId: 'mode.unattended-grant-required' });
    await expect(
      engine.evaluate(unattendedRequest({ networkOrigins: ['https://other.example'] }))
    ).resolves.toMatchObject({ decision: 'prompt', ruleId: 'mode.unattended-grant-required' });
  });

  it('issues an exact token and consumes parent/child receipts at the terminal effect', async () => {
    const command = 'printf unattended-e2e';
    const input = { commands: [command] };
    const workspaceRoot = process.cwd();
    const store = new InMemoryPermissionGrantStore();
    const engine = new NewCcPermissionEngine({ grantStore: store });
    engine.setProfile({ runMode: 'free' });
    const profile = engine.getProfile();
    await store.createGrant({
      id: 'unattended-terminal-grant',
      scope: 'unattended',
      sessionId: 'session-1',
      projectId: 'project-1',
      workspaceRoot,
      surfaces: ['shell'],
      ruleKey: 'risk.safe',
      targetKeys: ['tool:run_commands', `command:${command}`, 'resource:automation:automation-1'],
      networkOrigins: [],
      createdBy: 'user:session-1',
      grantedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      policyVersion: profile.version,
      policyFingerprint: permissionPolicyFingerprint(profile),
    });
    const authority = createAuthorizedExecutionAuthority();
    const manager = new ApprovalManager({
      permissionEngine: engine,
      authorizationIssuer: authority.issuer,
    });

    const approval = await manager.requestApprovalDetailed(
      'session-1',
      'run_commands',
      input,
      undefined,
      undefined,
      {
        requestId: 'request-1',
        toolCallId: 'tool-call-1',
        runId: 'run-1',
        workspaceRoot,
        source: 'automation',
        projectId: 'project-1',
        automationId: 'automation-1',
        additionalTargets: [
          {
            kind: 'resource',
            value: 'automation:automation-1',
            normalizedValue: 'automation:automation-1',
            access: 'execute',
          },
        ],
      }
    );
    expect(approval).toMatchObject({
      approved: true,
      outcome: 'allowed',
      decision: { decisionSource: 'grant', ruleId: 'grant.unattended' },
    });
    const claims = approval.authorizationClaims!;
    expect(
      authority.verifier.consume(approval.authorizedExecution, {
        ...claims,
        runId: 'another-durable-attempt',
      })
    ).toBeUndefined();
    const parentReceipt = authority.verifier.consume(approval.authorizedExecution, claims);
    expect(parentReceipt).toBeDefined();
    const executor = new CommandExecutorService(authority.verifier);
    const childReceipts = executor.deriveCommandReceipts(
      parentReceipt,
      input,
      [command],
      workspaceRoot,
      'run_commands',
      claims
    );
    const childClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'run_commands',
        command,
        workspaceRoot,
        undefined,
        workspaceRoot
      ),
    };
    const execution = await executor.executeCommand(
      command,
      workspaceRoot,
      undefined,
      undefined,
      childReceipts?.[0],
      childClaims,
      { toolName: 'run_commands', workspaceRoot }
    );

    expect(execution).toMatchObject({
      status: 'completed',
      exitCode: 0,
      stdout: 'unattended-e2e',
    });
    expect(authority.verifier.consumeReceipt(childReceipts?.[0], childClaims)).toBe(false);
    manager.clearAll();
  });
});
