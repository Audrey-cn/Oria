import { describe, expect, it, vi } from 'vitest';

import {
  NewCcPermissionEngine,
  adaptToolPermissionSurface,
  createSurfaceCapabilityResolver,
  issueTrustedSubagentBoundary,
  mcpDeclaredEffect,
  subagentPermissionBoundaryAuthority,
} from '../../electron/modules/execution-policy';
import { ApprovalManager } from '../../electron/modules/tool-registry/approval-manager';
import { buildBrowserAgentTools } from '../../electron/modules/browser/browser-tools';
import { browserRuntimeService } from '../../electron/modules/browser/service';
import { ToolRegistryHost } from '../../electron/core/adapters/tool-registry-host';

function permissionRequest(
  adapted: ReturnType<typeof adaptToolPermissionSurface>,
  overrides: Record<string, unknown> = {}
) {
  return {
    requestId: 'request-surface',
    sessionId: 'session-surface',
    runId: 'run-surface',
    toolCallId: 'call-surface',
    source: 'interactive' as const,
    environment: 'local' as const,
    runMode: 'free' as const,
    toolName: 'surface-tool',
    ...adapted,
    ...overrides,
  };
}

describe('canonical permission surface adapters', () => {
  it('projects MCP host annotations into effects without consulting legacy auto-approval', () => {
    expect(mcpDeclaredEffect({ readOnlyHint: true, destructiveHint: false })).toBe('read');
    expect(mcpDeclaredEffect({ readOnlyHint: false, destructiveHint: true })).toBe('destructive');
    expect(mcpDeclaredEffect(undefined)).toBe('write');
  });

  it('extracts every read_files path and apply_patch action against the workspace', () => {
    const reads = adaptToolPermissionSurface({
      toolName: 'read_files',
      input: { files: [{ path: 'src/a.ts' }, { file_path: './src/b.ts' }] },
      workspaceRoot: '/workspace',
    });
    const patch = adaptToolPermissionSurface({
      toolName: 'apply_patch',
      input: {
        input: [
          '*** Begin Patch',
          '*** Add File: src/new.ts',
          '+export {};',
          '*** Delete File: src/old.ts',
          '*** End Patch',
        ].join('\n'),
      },
      workspaceRoot: '/workspace',
    });

    expect(reads).toMatchObject({ surface: 'file', action: 'read' });
    expect(reads.targets.filter((target) => target.kind === 'path')).toEqual([
      expect.objectContaining({ normalizedValue: '/workspace/src/a.ts', access: 'read' }),
      expect.objectContaining({ normalizedValue: '/workspace/src/b.ts', access: 'read' }),
    ]);
    expect(patch).toMatchObject({ surface: 'file', action: 'write' });
    expect(patch.targets.filter((target) => target.kind === 'path')).toEqual([
      expect.objectContaining({ normalizedValue: '/workspace/src/new.ts', access: 'write' }),
      expect.objectContaining({ normalizedValue: '/workspace/src/old.ts', access: 'write' }),
    ]);
  });

  it('normalizes requested and current origins for network and browser actions', () => {
    const network = adaptToolPermissionSurface({
      toolName: 'fetch_web_content',
      input: { url: 'https://GitHub.com/org/repo?token=secret#readme' },
    });
    const browser = adaptToolPermissionSurface({
      toolName: 'browser_click',
      input: { selector: '#save' },
      facts: { browser: { currentUrl: 'https://Example.com/account?private=1' } },
    });

    expect(network).toMatchObject({ surface: 'network', action: 'read' });
    expect(network.networkOrigins).toEqual(['https://github.com']);
    expect(browser).toMatchObject({ surface: 'browser', action: 'click' });
    expect(browser.networkOrigins).toEqual(['https://example.com']);
    expect(browser.targets).toContainEqual(
      expect.objectContaining({ kind: 'url', normalizedValue: 'https://example.com/account' })
    );
  });

  it('does not let legacy browser PermissionRule or localhost lists act as a second consent engine', async () => {
    const ensureReady = vi.spyOn(browserRuntimeService, 'ensureReady').mockResolvedValue(true);
    const navigate = vi.spyOn(browserRuntimeService, 'navigate').mockResolvedValue(undefined);
    const rule = browserRuntimeService.addPermissionRule({
      action: 'navigate',
      pattern: '*',
      level: 'blocked',
      description: 'Legacy display-only rule',
    });
    const tool = buildBrowserAgentTools().find(({ name }) => name === 'browser_navigate');

    const result = await tool?.execute(
      { url: 'http://127.0.0.1:4173/health' },
      { agentId: 'surface-test', iteration: 0 }
    );

    expect(result).toContain('Navigated to http://127.0.0.1:4173/health');
    expect(navigate).toHaveBeenCalledWith('http://127.0.0.1:4173/health', 'load');
    browserRuntimeService.removePermissionRule(rule.id);
    ensureReady.mockRestore();
    navigate.mockRestore();
  });

  it('returns objective desktop recovery before mode evaluation when macOS TCC is absent', async () => {
    const adapted = adaptToolPermissionSurface({
      toolName: 'computer_use_desktop_screenshot',
      input: {},
      facts: {
        desktop: {
          tccRequired: true,
          screenRecording: 'denied',
          accessibility: 'granted',
          runtimeAvailable: true,
        },
      },
    });
    const engine = new NewCcPermissionEngine({
      capabilityResolver: createSurfaceCapabilityResolver(),
    });
    engine.setProfile({ runMode: 'free' });

    await expect(engine.evaluate(permissionRequest(adapted))).resolves.toMatchObject({
      decision: 'unavailable',
      decisionSource: 'capability',
      recoveryAction: 'open-system-settings',
    });
  });

  it('uses host-declared MCP effects and reports a missing connection as recoverable', async () => {
    const adapted = adaptToolPermissionSurface({
      toolName: 'mcp_calendar_create',
      input: { title: 'Review' },
      facts: {
        mcp: {
          serverId: 'calendar-service',
          toolName: 'create_event',
          effect: 'write',
          connectionState: 'disconnected',
        },
      },
    });
    const engine = new NewCcPermissionEngine({
      capabilityResolver: createSurfaceCapabilityResolver(),
    });
    engine.setProfile({ runMode: 'free' });

    expect(adapted).toMatchObject({ surface: 'mcp', action: 'write' });
    expect(adapted.targets).toContainEqual(
      expect.objectContaining({
        kind: 'service',
        normalizedValue: 'calendar-service',
        access: 'connect',
      })
    );
    await expect(engine.evaluate(permissionRequest(adapted))).resolves.toMatchObject({
      decision: 'unavailable',
      recoveryAction: 'connect-service',
    });
  });

  it('reports a missing executable as installable without an executable allowlist', async () => {
    const adapted = adaptToolPermissionSurface({
      toolName: 'run_commands',
      input: { commands: [{ command: 'custom-cli', args: ['inspect'] }] },
      workspaceRoot: '/workspace',
    });
    const isExecutableAvailable = vi.fn(async () => false);
    const engine = new NewCcPermissionEngine({
      capabilityResolver: createSurfaceCapabilityResolver({ isExecutableAvailable }),
    });
    engine.setProfile({ runMode: 'free' });

    await expect(engine.evaluate(permissionRequest(adapted))).resolves.toMatchObject({
      decision: 'unavailable',
      recoveryAction: 'install-tool',
    });
    expect(isExecutableAvailable).toHaveBeenCalledWith('custom-cli', expect.anything());
  });

  it('rejects stale or wider child effects against the immutable root boundary', async () => {
    subagentPermissionBoundaryAuthority.activateRoot('root-session', 'root-run');
    const boundary = issueTrustedSubagentBoundary({
      rootSessionId: 'root-session',
      rootRunId: 'root-run',
      childSessionId: 'child-session',
      childRunId: 'child-run',
      active: true,
      allowedSurfaces: ['file'],
    });
    const adapted = adaptToolPermissionSurface({
      toolName: 'browser_navigate',
      input: { url: 'https://example.com' },
      facts: {
        subagent: boundary,
      },
    });
    const engine = new NewCcPermissionEngine({
      capabilityResolver: createSurfaceCapabilityResolver(),
    });
    engine.setProfile({ runMode: 'free' });

    await expect(
      engine.evaluate(
        permissionRequest(adapted, {
          sessionId: 'root-session',
          runId: 'root-run',
          source: 'subagent',
        })
      )
    ).resolves.toMatchObject({
      decision: 'unavailable',
      ruleId: 'capability.subagent-boundary',
      recoverable: false,
    });
    subagentPermissionBoundaryAuthority.revokeRoot('root-session', 'root-run');
  });

  it('binds prompt resolution to the exact trusted surface metadata', async () => {
    subagentPermissionBoundaryAuthority.activateRoot('root-session', 'root-run-a');
    const boundary = issueTrustedSubagentBoundary({
      rootSessionId: 'root-session',
      rootRunId: 'root-run-a',
      childSessionId: 'child-session',
      childRunId: 'child-run',
      active: true,
      allowedSurfaces: ['browser'],
    });
    const adapted = adaptToolPermissionSurface({
      toolName: 'browser_navigate',
      input: { url: 'https://example.com' },
      facts: {
        subagent: boundary,
      },
    });
    const engine = new NewCcPermissionEngine({
      capabilityResolver: createSurfaceCapabilityResolver(),
    });
    engine.setProfile({ runMode: 'strict' });
    const request = permissionRequest(adapted, {
      sessionId: 'root-session',
      runId: 'root-run-a',
      source: 'subagent',
    });
    const changed = structuredClone(request);
    const ancestry = changed.targets.find(
      (item: { normalizedValue: string }) => item.normalizedValue === 'subagent:child-run'
    );
    if (ancestry?.metadata) ancestry.metadata.rootRunId = 'root-run-b';

    await expect(engine.evaluate(request)).resolves.toMatchObject({ decision: 'prompt' });
    await expect(engine.resolvePrompt(changed, 'allow-once')).resolves.toMatchObject({
      decision: 'unavailable',
      ruleId: 'capability.subagent-boundary',
    });
    subagentPermissionBoundaryAuthority.revokeRoot('root-session', 'root-run-a');
  });

  it('routes native approval requests through the same canonical adapter', async () => {
    const evaluated: unknown[] = [];
    const manager = new ApprovalManager({
      permissionEngine: {
        getProfile: () => ({
          version: 'newcc-permission-v1',
          runMode: 'free',
          source: 'interactive',
          environment: 'local',
          allowRecoverableWithoutPrompt: true,
          requireApprovalForEffects: false,
          smartReviewEnabled: false,
          requireDurableGrantForUnattended: false,
        }),
        evaluate: async (request) => {
          evaluated.push(request);
          return {
            decision: 'allow',
            ruleId: 'mode.free',
            risk: 'safe',
            reason: 'Allowed for adapter integration test.',
            decisionSource: 'mode',
            recoverable: true,
            normalizedRuleKey: 'risk.safe-read',
            policyFingerprint: 'test-policy',
          };
        },
        resolvePrompt: vi.fn(),
      },
    });

    await manager.requestApprovalDetailed(
      'session-native',
      'read_files',
      { files: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] },
      undefined,
      undefined,
      { runId: 'run-native', workspaceRoot: '/workspace' }
    );

    expect(evaluated).toHaveLength(1);
    expect(evaluated[0]).toMatchObject({ surface: 'file', action: 'read' });
    expect((evaluated[0] as { targets: Array<{ normalizedValue: string }> }).targets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ normalizedValue: '/workspace/src/a.ts' }),
        expect.objectContaining({ normalizedValue: '/workspace/src/b.ts' }),
      ])
    );
    manager.clearAll();
  });

  it('keeps objective unavailable outcomes out of the approval queue', async () => {
    const engine = new NewCcPermissionEngine({
      capabilityResolver: createSurfaceCapabilityResolver(),
    });
    engine.setProfile({ runMode: 'free' });
    const manager = new ApprovalManager({ permissionEngine: engine });

    const decision = await manager.requestApprovalDetailed(
      'root-session',
      'mcp_calendar_create',
      { title: 'Review' },
      undefined,
      undefined,
      {
        runId: 'root-run',
        surfaceFacts: {
          mcp: {
            serverId: 'calendar-service',
            toolName: 'create_event',
            effect: 'write',
            connectionState: 'disconnected',
          },
        },
      }
    );

    expect(decision).toMatchObject({
      approved: false,
      outcome: 'unavailable',
      decision: { recoveryAction: 'connect-service' },
    });
    expect(manager.getPendingCalls()).toEqual([]);
    manager.clearAll();
  });

  it('preserves capability recovery at the native ToolHost boundary', async () => {
    const requestApprovalForExecution = vi.fn(async () => ({
      approved: false,
      reason: 'rejected' as const,
      outcome: 'unavailable' as const,
      detail: 'The MCP service is not connected.',
      decision: {
        decision: 'unavailable' as const,
        ruleId: 'capability.mcp-connection',
        risk: 'safe' as const,
        reason: 'The MCP service is not connected.',
        decisionSource: 'capability' as const,
        recoverable: true,
        recoveryAction: 'connect-service' as const,
      },
    }));
    const host = new ToolRegistryHost({
      permissionOwner: {
        source: 'subagent',
        presentationSessionId: 'root-session',
        runId: 'root-run',
        surfaceFacts: {
          subagent: {
            rootSessionId: 'root-session',
            rootRunId: 'root-run',
            childSessionId: 'child-session',
            childRunId: 'child-run',
            active: true,
            allowedSurfaces: ['mcp'],
          },
        },
      },
      dependencies: {
        classifyRisk: () => ({
          risk: 'cautious',
          category: 'write',
          reason: 'External effect.',
        }),
        getActiveSessionId: () => 'session-host',
        requestApprovalForExecution,
        requestApprovalDetailed: vi.fn(),
        consumeAuthorizedExecution: vi.fn(),
        consumeVerifiedExecution: vi.fn(),
        executeToolCall: vi.fn(),
      },
    });

    const result = await host.execute(
      { toolCallId: 'call-host', toolName: 'mcp_calendar_create', input: {} },
      { agentId: 'surface-test', sessionId: 'session-host', runId: 'run-host', iteration: 0 }
    );

    expect(result).toMatchObject({
      isError: true,
      metadata: {
        failure: { code: 'tool_unavailable', disposition: 'model_correctable' },
      },
    });
    expect(result.output).toMatch(/connect.*service/i);
    expect(requestApprovalForExecution).toHaveBeenCalledWith(
      'root-session',
      'mcp_calendar_create',
      {},
      expect.objectContaining({
        runId: 'root-run',
        toolCallId: 'call-host',
        source: 'subagent',
        surfaceFacts: expect.objectContaining({
          subagent: expect.objectContaining({ childRunId: 'child-run' }),
        }),
      }),
      undefined
    );
  });
});
