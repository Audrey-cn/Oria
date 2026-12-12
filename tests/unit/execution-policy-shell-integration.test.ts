import { describe, expect, it } from 'vitest';

import { NewCcPermissionEngine, parseCommandInput } from '@electron/modules/execution-policy';
import { sandboxService } from '@electron/modules/sandbox/service';
import { validateSafeCommand } from '@electron/shared/safe-command';

function shellRequest(commandText: string, runMode: 'standard' | 'free' = 'free') {
  const parsed = parseCommandInput(commandText);
  if (!parsed.ok) throw new Error(parsed.reason);
  return {
    requestId: `request:${commandText}`,
    sessionId: 'session-shell',
    runId: 'run-shell',
    toolCallId: `call:${commandText}`,
    surface: 'shell' as const,
    action: 'execute',
    targets: [],
    source: 'interactive' as const,
    environment: 'local' as const,
    runMode,
    workspaceRoot: process.cwd(),
    command: parsed.command,
    toolName: 'run_commands',
  };
}

describe('unified shell permission integration', () => {
  it.each([
    'ps aux',
    'launchctl list',
    'neutral-agent-cli --version',
    'curl -I https://github.com',
  ])(
    'Full access authorizes recoverable command %s without a downstream consent denial',
    async (command) => {
      const engine = new NewCcPermissionEngine();
      engine.setProfile({ runMode: 'free' });

      await expect(engine.evaluate(shellRequest(command))).resolves.toMatchObject({
        decision: 'allow',
      });
      expect(sandboxService.validateCommand(command).allowed).toBe(true);
      expect(validateSafeCommand(command).valid).toBe(true);
    }
  );

  it('denies a hardline suffix even when the first compound segment is benign', async () => {
    const engine = new NewCcPermissionEngine();
    engine.setProfile({ runMode: 'free' });

    await expect(
      engine.evaluate(shellRequest('which node; shutdown -h now'))
    ).resolves.toMatchObject({
      decision: 'deny',
      risk: 'hardline',
    });
  });

  it('does not let safe-command reject compound syntax already parsed by the engine', () => {
    expect(validateSafeCommand('printf ok | sed s/ok/done/').valid).toBe(true);
  });

  it('turns an outside-workspace path into a unified-policy fact instead of a wrapper denial', async () => {
    const engine = new NewCcPermissionEngine();
    engine.setProfile({ runMode: 'standard' });

    await expect(
      engine.evaluate(shellRequest('cat /etc/passwd', 'standard'))
    ).resolves.toMatchObject({
      decision: 'prompt',
      risk: 'cautious',
      normalizedRuleKey: 'risk.workspace-expansion',
    });
  });

  it('allows the same workspace-expansion fact in Full access', async () => {
    const engine = new NewCcPermissionEngine();
    engine.setProfile({ runMode: 'free' });

    await expect(engine.evaluate(shellRequest('cat /etc/passwd', 'free'))).resolves.toMatchObject({
      decision: 'allow',
      risk: 'cautious',
      normalizedRuleKey: 'risk.workspace-expansion',
    });
  });
});
