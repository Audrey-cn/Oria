import { describe, expect, it, vi } from 'vitest';
import {
  InMemoryPermissionGrantStore,
  NewCcPermissionEngine,
  parseCommandInput,
  type CapabilityResolution,
  type PermissionTarget,
} from '@electron/modules/execution-policy';

function shell(source: string, overrides: Record<string, unknown> = {}) {
  const parsed = parseCommandInput(source);
  if (!parsed.ok) throw new Error(parsed.reason);
  return request({
    surface: 'shell',
    action: 'execute',
    targets: [{ kind: 'command', value: source, normalizedValue: source }],
    command: parsed.command,
    ruleKey: `shell:${source}`,
    ...overrides,
  });
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    requestId: 'request-1',
    sessionId: 'session-1',
    runId: 'run-1',
    toolCallId: 'tool-1',
    surface: 'file',
    action: 'read',
    targets: [
      {
        kind: 'path',
        value: '/workspace/project/README.md',
        normalizedValue: '/workspace/project/README.md',
        access: 'read',
      },
    ] as PermissionTarget[],
    source: 'interactive',
    environment: 'local',
    runMode: 'standard',
    workspaceRoot: '/workspace/project',
    ...overrides,
  };
}

describe('execution policy order and mode matrix', () => {
  it.each([
    ['free', shell('ps aux'), 'allow', 'mode'],
    ['standard', request(), 'allow', 'mode'],
    ['strict', request(), 'allow', 'mode'],
    ['strict', shell('ps aux'), 'prompt', 'mode'],
    ['free', shell('rm -rf /'), 'deny', 'hardline'],
    ['free', shell('curl https://blocked.example'), 'deny', 'user-deny'],
  ] as const)('%s resolves the request as %s from %s', async (mode, input, decision, source) => {
    const engine = new NewCcPermissionEngine({
      userDenyRules: [{ id: 'blocked-origin', pattern: 'blocked.example' }],
    });
    engine.setProfile({ runMode: mode });
    expect(await engine.evaluate({ ...input, runMode: mode })).toMatchObject({
      decision,
      decisionSource: source,
    });
  });

  it('returns capability failure before hardline, user deny, grant, and Full access', async () => {
    const capabilityResolver = vi.fn(async (): Promise<CapabilityResolution> => ({
      available: false,
      ruleId: 'capability.missing-executable',
      reason: 'Executable is not installed.',
      recoveryAction: 'install-tool',
    }));
    const engine = new NewCcPermissionEngine({
      capabilityResolver,
      userDenyRules: [{ id: 'root-delete', pattern: 'rm -rf /' }],
      smartReviewEvaluator: vi.fn(async () => ({
        verdict: 'approve',
        confidence: 'high',
        reason: 'approve',
      })),
    });
    engine.setProfile({ runMode: 'free' });

    await expect(engine.evaluate(shell('rm -rf /', { runMode: 'free' }))).resolves.toMatchObject({
      decision: 'unavailable',
      decisionSource: 'capability',
      ruleId: 'capability.missing-executable',
      recoveryAction: 'install-tool',
    });
  });

  it('checks hardline and user deny before grants and modes', async () => {
    const grants = new InMemoryPermissionGrantStore();
    await grants.createGrant({
      id: 'grant-hardline',
      scope: 'always',
      surfaces: ['shell'],
      ruleKey: 'shell:rm -rf /',
      targetKeys: ['command:rm -rf /'],
      networkOrigins: [],
      createdBy: 'user-1',
      grantedAt: '2026-08-04T00:00:00.000Z',
      policyVersion: 'newcc-permission-v1',
      policyFingerprint: 'test',
    });
    const engine = new NewCcPermissionEngine({ grantStore: grants });
    engine.setProfile({ runMode: 'free' });

    await expect(engine.evaluate(shell('rm -rf /', { runMode: 'free' }))).resolves.toMatchObject({
      decision: 'deny',
      decisionSource: 'hardline',
    });
  });

  it('requires fresh strict approval even when an exact cached grant matches', async () => {
    const grants = new InMemoryPermissionGrantStore();
    await grants.createGrant({
      id: 'grant-session',
      scope: 'session',
      sessionId: 'session-1',
      runId: 'run-1',
      surfaces: ['shell'],
      ruleKey: 'risk.safe',
      targetKeys: ['command:ps aux'],
      networkOrigins: [],
      createdBy: 'user-1',
      grantedAt: '2026-08-04T00:00:00.000Z',
      policyVersion: 'newcc-permission-v1',
      policyFingerprint: 'test',
    });
    const engine = new NewCcPermissionEngine({ grantStore: grants });
    engine.setProfile({ runMode: 'strict' });

    await expect(engine.evaluate(shell('ps aux', { runMode: 'strict' }))).resolves.toMatchObject({
      decision: 'prompt',
      decisionSource: 'mode',
    });
    await expect(
      engine.evaluate(shell('ps aux', { runId: 'different-root-run', runMode: 'strict' }))
    ).resolves.toMatchObject({ decision: 'prompt', decisionSource: 'mode' });
  });

  it.each([
    [{ verdict: 'approve', confidence: 'high', reason: 'bounded' }, 'allow'],
    [{ verdict: 'approve', confidence: 'medium', reason: 'uncertain' }, 'prompt'],
    [{ verdict: 'escalate', confidence: 'high', reason: 'needs user' }, 'prompt'],
    [{ verdict: 'approve', confidence: 'bogus', reason: 'malformed' }, 'prompt'],
  ] as const)('maps Smart Approval verdict %# to %s', async (verdict, decision) => {
    const engine = new NewCcPermissionEngine({ smartReviewEvaluator: async () => verdict });
    await expect(engine.evaluate(shell('chmod u+x script.sh'))).resolves.toMatchObject({
      decision,
      decisionSource: 'smart-review',
    });
  });

  it('prompts when Smart Approval is unavailable or the provider fails', async () => {
    const unavailable = new NewCcPermissionEngine();
    await expect(unavailable.evaluate(shell('chmod u+x script.sh'))).resolves.toMatchObject({
      decision: 'prompt',
      decisionSource: 'smart-review',
    });

    const failed = new NewCcPermissionEngine({
      smartReviewEvaluator: async () => {
        throw new Error('provider unavailable');
      },
    });
    await expect(failed.evaluate(shell('chmod u+x script.sh'))).resolves.toMatchObject({
      decision: 'prompt',
      decisionSource: 'smart-review',
    });
  });

  it('does not invoke Smart Approval outside Standard recoverable effects', async () => {
    const evaluator = vi.fn(async () => ({
      verdict: 'approve',
      confidence: 'high',
      reason: 'approve',
    }));
    const engine = new NewCcPermissionEngine({ smartReviewEvaluator: evaluator });

    engine.setProfile({ runMode: 'free' });
    await engine.evaluate(shell('npm install example', { runMode: 'free' }));
    engine.setProfile({ runMode: 'strict' });
    await engine.evaluate(shell('npm install example', { runMode: 'strict' }));
    engine.setProfile({ runMode: 'standard' });
    await engine.evaluate(request({ runMode: 'standard' }));
    expect(evaluator).not.toHaveBeenCalled();
  });

  it('keeps trusted request source separate from the shared mode profile', async () => {
    const engine = new NewCcPermissionEngine();
    engine.setProfile({ runMode: 'free', source: 'automation', environment: 'local' });

    await expect(
      engine.evaluate(shell('ps aux', { source: 'interactive', runMode: 'free' }))
    ).resolves.toMatchObject({
      decision: 'allow',
      ruleId: 'mode.free',
      decisionSource: 'mode',
    });
  });
});
