import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const electronMock = vi.hoisted(() => ({
  userDataPath: `/tmp/newcc-plugin-audit-db-${Date.now()}-${Math.random().toString(36).slice(2)}`,
}));

vi.mock('electron', () => ({
  app: {
    whenReady: () => Promise.resolve(),
    getPath: (name: string) => (name === 'userData' ? electronMock.userDataPath : tmpdir()),
  },
}));

afterAll(() => {
  rmSync(electronMock.userDataPath, { recursive: true, force: true });
});
import {
  buildPluginScriptCommand,
  executePluginTool as executePluginToolEffect,
} from '@electron/modules/tool-registry/plugin-execution';
import { CommandExecutorService } from '@electron/modules/command-executor';
import {
  createAuthorizedExecutionAuthority,
  permissionRequestFingerprint,
  withAuthorizedExecution,
} from '@electron/modules/execution-policy';
import { toolRegistryService } from '@electron/modules/tool-registry';
import { unavailableToolBuilderPorts } from '@electron/modules/tool-registry/tool-builder';
import { ToolRegistryHost } from '../../electron/core/adapters/tool-registry-host';

describe('buildPluginScriptCommand', () => {
  it('uses node for JavaScript plugin scripts', () => {
    expect(buildPluginScriptCommand('/plugin/scripts/tool.js', { ok: true })).toEqual({
      command: 'node',
      args: ['/plugin/scripts/tool.js', '{"ok":true}'],
    });
  });

  it('uses python for Python plugin scripts', () => {
    expect(buildPluginScriptCommand('/plugin/scripts/tool.py', { ok: true })).toEqual({
      command: process.platform === 'win32' ? 'python' : 'python3',
      args: ['/plugin/scripts/tool.py', '{"ok":true}'],
    });
  });

  it('uses powershell for PowerShell plugin scripts', () => {
    expect(buildPluginScriptCommand('/plugin/scripts/tool.ps1', { ok: true })).toEqual({
      command: process.platform === 'win32' ? 'powershell.exe' : 'pwsh',
      args: [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        '/plugin/scripts/tool.ps1',
        '{"ok":true}',
      ],
    });
  });

  it('audits successful plugin script execution', async () => {
    const pluginDir = makePluginDir({
      'run.js': 'const input = JSON.parse(process.argv[2]); console.log(`hello ${input.name}`);',
    });
    try {
      await preparePluginTool(pluginDir);

      const result = await executePluginTool(pluginDir, {
        name: 'world',
        sessionId: 'session-audit',
      });

      expect(result).toBe('hello world');
      expect(toolRegistryService.getPluginExecutionAudit(10)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            pluginId: 'audit-plugin',
            toolName: 'run',
            status: 'attempt',
          }),
          expect.objectContaining({
            pluginId: 'audit-plugin',
            toolName: 'run',
            status: 'approved',
            runner: 'script',
          }),
          expect.objectContaining({
            pluginId: 'audit-plugin',
            toolName: 'run',
            status: 'completed',
            runner: 'script',
            exitCode: 0,
            message: 'hello world',
          }),
        ])
      );
      await expectPersistentAudit({
        pluginId: 'audit-plugin',
        toolName: 'run',
        status: 'completed',
      });
    } finally {
      rmSync(pluginDir, { recursive: true, force: true });
    }
  });

  it('returns clear errors and audits non-zero plugin script exits', async () => {
    const pluginDir = makePluginDir({
      'run.js': 'console.error("bad script"); process.exit(7);',
    });
    try {
      await preparePluginTool(pluginDir);

      const result = await executePluginTool(pluginDir, {
        sessionId: 'session-audit',
      });

      expect(result).toContain('Plugin tool error:');
      expect(result).toContain('bad script');
      expect(toolRegistryService.getPluginExecutionAudit(5)[0]).toEqual(
        expect.objectContaining({
          pluginId: 'audit-plugin',
          toolName: 'run',
          status: 'error',
          runner: 'script',
          exitCode: 7,
        })
      );
    } finally {
      rmSync(pluginDir, { recursive: true, force: true });
    }
  });

  it('reports missing scripts without falling through to an empty command', async () => {
    const pluginDir = makePluginDir({});
    try {
      await preparePluginTool(pluginDir);

      const result = await executePluginTool(pluginDir, {
        sessionId: 'session-audit',
      });

      expect(result).toContain('no matching script found');
      expect(toolRegistryService.getPluginExecutionAudit(5)[0]).toEqual(
        expect.objectContaining({
          pluginId: 'audit-plugin',
          toolName: 'run',
          status: 'error',
          runner: 'script',
        })
      );
    } finally {
      rmSync(pluginDir, { recursive: true, force: true });
    }
  });

  it('rejects substituted plugin input and receipt replay before command spawn', async () => {
    const authority = createAuthorizedExecutionAuthority();
    const cwd = process.cwd();
    const approvedInput = { command: 'printf approved' };
    const claims = {
      requestId: 'request-plugin',
      toolCallId: 'call-plugin',
      runId: 'run-plugin',
      normalizedRuleKey: 'plugin.execute',
      policyFingerprint: 'policy-v1',
      requestFingerprint: permissionRequestFingerprint(
        'plugin_probe_run',
        approvedInput,
        cwd
      ),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(claims), claims)!;
    const context = withAuthorizedExecution(
      { agentId: 'plugin-test', iteration: 0, cwd },
      receipt,
      claims
    );
    const deps = {
      authorizationVerifier: authority.verifier,
      commandExecutor: new CommandExecutorService(authority.verifier),
      pluginCapabilities: new Map([
        ['probe:run', { pluginId: 'probe', name: 'run', kind: 'tool' } as never],
      ]),
      pluginPaths: new Map<string, string>(),
    };

    const tamperedContext = withAuthorizedExecution(
      { agentId: 'plugin-test', iteration: 0, cwd },
      receipt,
      { ...claims, policyFingerprint: 'caller-tampered' }
    );
    await expect(
      executePluginToolEffect(deps, 'probe', 'run', approvedInput, tamperedContext)
    ).resolves.toContain('authorized execution is required');
    await expect(
      executePluginToolEffect(deps, 'probe', 'run', { command: 'printf substituted' }, context)
    ).resolves.toContain('authorized execution is required');
    await expect(
      executePluginToolEffect(deps, 'probe', 'run', approvedInput, context)
    ).resolves.toBe('approved');
    await expect(
      executePluginToolEffect(deps, 'probe', 'run', approvedInput, context)
    ).resolves.toContain('authorized execution is required');
  });
});

function makePluginDir(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'newcc-plugin-runner-'));
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  for (const [filename, content] of Object.entries(files)) {
    writeFileSync(join(scriptsDir, filename), content, 'utf-8');
  }
  return root;
}

async function expectPersistentAudit(expected: {
  pluginId: string;
  toolName: string;
  status: string;
}): Promise<void> {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    const history = await toolRegistryService.getPluginExecutionAuditHistory(20);
    if (
      history.some(
        (record) =>
          record.pluginId === expected.pluginId &&
          record.toolName === expected.toolName &&
          record.status === expected.status
      )
    ) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(await toolRegistryService.getPluginExecutionAuditHistory(20)).toEqual(
    expect.arrayContaining([expect.objectContaining(expected)])
  );
}

async function preparePluginTool(pluginDir: string): Promise<void> {
  await toolRegistryService.clearPluginExecutionAudit();
  toolRegistryService.setRunModeWorkspaceCompatibilityPort(async (workspaceMode) => ({
    workspaceMode,
  }));
  await toolRegistryService.setRunMode('free');
  toolRegistryService.setPluginPath('audit-plugin', pluginDir);
  toolRegistryService.setToolBuilderPorts({
    ...unavailableToolBuilderPorts,
    executePluginTool: (pluginId, toolName, input, context) =>
      toolRegistryService.executePluginTool(pluginId, toolName, input, context),
  });
  toolRegistryService.setPluginCapabilities([
    {
      pluginId: 'audit-plugin',
      pluginName: 'Audit Plugin',
      enabled: true,
      manifestVersion: '1.0.0',
      permissions: ['filesystem.write'],
      tools: ['run'],
      skills: [],
      commands: [],
    },
  ]);
}

async function executePluginTool(
  pluginDir: string,
  input: Record<string, unknown>
): Promise<string> {
  const host = new ToolRegistryHost();
  const sessionId = String(input.sessionId ?? 'session-audit');
  await host.listTools({ cwd: pluginDir, sessionId, runId: `run:${sessionId}` });
  const result = await host.execute(
    {
      toolCallId: `call:${Date.now()}:${Math.random()}`,
      toolName: 'plugin_audit-plugin_run',
      input,
    },
    {
      cwd: pluginDir,
      sessionId,
      runId: `run:${sessionId}`,
      agentId: 'plugin-runner-test',
      iteration: 0,
    }
  );
  return result.output;
}
