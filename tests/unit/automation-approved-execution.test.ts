import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  hostOptions: [] as unknown[],
  listTools: vi.fn(),
  execute: vi.fn(),
  workspaceContract: { rootPath: '/canonical/project' },
}));

vi.mock('../../electron/core/adapters/tool-registry-host', () => ({
  ToolRegistryHost: class {
    constructor(options: unknown) {
      mocks.hostOptions.push(options);
    }

    listTools(...args: unknown[]) {
      return mocks.listTools(...args);
    }

    execute(...args: unknown[]) {
      return mocks.execute(...args);
    }
  },
}));

vi.mock('../../electron/shared/contracts/workspace-contract-builder', () => ({
  buildWorkspaceContract: vi.fn(() => mocks.workspaceContract),
}));

import { executeApprovedAutomationCommand } from '../../electron/modules/automations/approved-execution';
import {
  RESTRICTED_NODE_STDIN_COMMAND,
  issueTrustedCommandStdin,
} from '../../electron/modules/command-executor';

describe('automation approved shell execution', () => {
  beforeEach(() => {
    mocks.hostOptions.length = 0;
    mocks.listTools.mockReset().mockResolvedValue([{ name: 'run_commands' }]);
    mocks.execute.mockReset().mockResolvedValue({
      isError: false,
      output: '$ npm test\nok\nexit code: 0',
    });
  });

  it('fails closed until unattended execution supplies a scoped authorization token', async () => {
    const result = await executeApprovedAutomationCommand(
      'npm test',
      { sessionId: 'session-1', workspaceRoot: '/canonical/project' },
      'schedule'
    );

    expect(mocks.hostOptions).toEqual([]);
    expect(mocks.listTools).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(result).toEqual({
      stdout: '',
      stderr: '',
      exitCode: null,
      error: 'Unattended execution requires a scoped authorization token.',
    });
  });

  it('keeps manual automation commands on the normal interactive approval path', async () => {
    await executeApprovedAutomationCommand(
      'npm test',
      { sessionId: 'session-1', workspaceRoot: '/canonical/project' },
      'manual'
    );

    expect(mocks.hostOptions).toEqual([
      { workspaceContract: mocks.workspaceContract, allowedTools: ['run_commands'] },
    ]);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: 'run_commands', input: { commands: ['npm test'] } }),
      expect.anything()
    );
  });

  it('refuses unattended commands that do not use restricted main-owned stdin', async () => {
    const result = await executeApprovedAutomationCommand(
      'curl https://example.com',
      {
        sessionId: 'session-1',
        workspaceRoot: '/canonical/project',
        projectId: 'project-1',
        automationId: 'automation-1',
        runId: 'run-1',
      },
      'schedule'
    );

    expect(result.error).toContain('restricted main-owned stdin');
    expect(mocks.hostOptions).toEqual([]);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('carries only an opaque stdin handle beside the fixed Tool Registry input', async () => {
    const trustedCommandStdin = issueTrustedCommandStdin(
      RESTRICTED_NODE_STDIN_COMMAND,
      Buffer.from('console.log("SECRET-SOURCE")\n')
    );
    await executeApprovedAutomationCommand(
      RESTRICTED_NODE_STDIN_COMMAND,
      {
        sessionId: 'session-1',
        workspaceRoot: '/canonical/project',
        projectId: 'project-1',
        automationId: 'automation-1',
        runId: 'run-1',
        trustedCommandStdin,
      },
      'schedule'
    );

    expect(mocks.hostOptions).toEqual([
      expect.objectContaining({
        trustedCommandStdin,
        permissionOwner: expect.objectContaining({ automationId: 'automation-1' }),
      }),
    ]);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.objectContaining({ input: { commands: [RESTRICTED_NODE_STDIN_COMMAND] } }),
      expect.anything()
    );
    expect(JSON.stringify(mocks.hostOptions)).not.toContain('SECRET-SOURCE');
  });

  it('fails closed when restricted command stdin is missing', async () => {
    const result = await executeApprovedAutomationCommand(
      RESTRICTED_NODE_STDIN_COMMAND,
      {
        sessionId: 'session-1',
        workspaceRoot: '/canonical/project',
        projectId: 'project-1',
        automationId: 'automation-1',
        runId: 'run-1',
      },
      'schedule'
    );

    expect(result.error).toContain('restricted main-owned stdin');
    expect(mocks.hostOptions).toEqual([]);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
