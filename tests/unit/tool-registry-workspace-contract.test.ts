import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    whenReady: () => Promise.resolve(),
    getPath: () => '/tmp',
  },
  BrowserWindow: class {},
}));
import { toolRegistryService } from '@electron/modules/tool-registry';
import {
  buildWorkspaceContract,
  enforceWorkspaceContract,
} from '@electron/modules/agent-bridge/kernel';
import { withToolErgonomics } from '@electron/modules/tool-registry/tool-builder';
import { classifyRisk } from '@electron/modules/tool-registry/risk-classification';

describe('ToolRegistry workspace contract enforcement', () => {
  const tempRoots: string[] = [];
  let authorizationSequence = 0;
  let activeWorkspaceRoot = process.cwd();

  function activateWorkspace(root: string): void {
    activeWorkspaceRoot = root;
    toolRegistryService.setActiveWorkspaceContract(buildWorkspaceContract(root));
  }

  async function executeAuthorizedToolCall(
    toolName: string,
    input: Record<string, unknown>,
    callbacks?: Parameters<typeof toolRegistryService.executeToolCallWithCallbacks>[2]
  ): Promise<string> {
    toolRegistryService.setRunModeWorkspaceCompatibilityPort(async (workspaceMode) => ({
      workspaceMode,
    }));
    await toolRegistryService.setRunMode('free');
    authorizationSequence += 1;
    const toolCallId = `workspace-test-call:${authorizationSequence}`;
    const approval = await toolRegistryService.requestApprovalForExecution(
      'workspace-test-session',
      toolName,
      input,
      {
        runId: 'workspace-test-run',
        requestId: `workspace-test-request:${authorizationSequence}`,
        toolCallId,
        workspaceRoot: activeWorkspaceRoot,
      }
    );
    if (!approval.authorizedExecution || !approval.authorizationClaims) {
      throw new Error('Test approval did not produce an authorization token.');
    }
    return toolRegistryService.executeToolCallWithCallbacks(
      toolName,
      input,
      callbacks,
      approval.authorizedExecution,
      approval.authorizationClaims
    );
  }

  afterEach(() => {
    toolRegistryService.setActiveWorkspaceContract(null);
    activeWorkspaceRoot = process.cwd();
    toolRegistryService.setActiveSessionId(null);
    toolRegistryService.setProposalLedgerRootPath(undefined);
    for (const root of tempRoots.splice(0)) {
      if (existsSync(root)) rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not apply a second workspace wrapper after unified authorization', async () => {
    activateWorkspace('/workspace/new-cc');
    toolRegistryService.registerToolsForExecution([
      {
        name: 'write_file',
        execute: async () => 'wrote',
      },
    ]);

    await expect(
      executeAuthorizedToolCall('write_file', {
        path: '/workspace/new-cc/.git/config',
      })
    ).resolves.toBe('wrote');
  });

  it('rejects registered-tool input substitution, caller-claim tampering, and receipt replay', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-proof-'));
    tempRoots.push(root);
    activateWorkspace(root);
    const effect = vi.fn(async () => 'effect-ran');
    toolRegistryService.registerToolsForExecution([{ name: 'proof_tool', execute: effect }]);
    await toolRegistryService.setRunMode('free');
    const approve = () =>
      toolRegistryService.requestApprovalForExecution(
        'proof-session',
        'proof_tool',
        { value: 'approved' },
        {
          runId: 'proof-run',
          requestId: `proof-request:${Math.random()}`,
          toolCallId: `proof-call:${Math.random()}`,
          workspaceRoot: root,
        }
      );

    const substituted = await approve();
    await expect(
      toolRegistryService.executeToolCall(
        'proof_tool',
        { value: 'substituted' },
        substituted.authorizedExecution,
        substituted.authorizationClaims
      )
    ).resolves.toContain('did not match the actual tool input');

    const tampered = await approve();
    await expect(
      toolRegistryService.executeToolCall(
        'proof_tool',
        { value: 'approved' },
        tampered.authorizedExecution,
        { ...tampered.authorizationClaims!, requestFingerprint: 'caller-tampered' }
      )
    ).resolves.toContain('Authorized execution is required');

    const replay = await approve();
    const receipt = toolRegistryService.consumeAuthorizedExecution(
      replay.authorizedExecution!,
      replay.authorizationClaims!
    );
    await expect(
      toolRegistryService.executeToolCall(
        'proof_tool',
        { value: 'approved' },
        receipt,
        replay.authorizationClaims
      )
    ).resolves.toBe('effect-ran');
    await expect(
      toolRegistryService.executeToolCall(
        'proof_tool',
        { value: 'approved' },
        receipt,
        replay.authorizationClaims
      )
    ).resolves.toContain('Authorized execution is required');
    expect(effect).toHaveBeenCalledTimes(1);
  });

  it('rejects placeholder tool names before execution', async () => {
    toolRegistryService.registerToolsForExecution([
      {
        name: 'real_tool',
        execute: async () => 'ran',
      },
    ]);

    await expect(executeAuthorizedToolCall('$TOOL_NAME', {})).rejects.toThrow(
      'Invalid placeholder tool name'
    );
  });

  it('returns a corrective message for placeholder tool inputs', async () => {
    let called = false;
    toolRegistryService.registerToolsForExecution([
      {
        name: 'read_files',
        execute: async () => {
          called = true;
          return 'ran';
        },
      },
    ]);

    await expect(
      executeAuthorizedToolCall('read_files', {
        files: [{ path: '/some/path' }],
      })
    ).resolves.toContain('Invalid placeholder tool input');
    expect(called).toBe(false);
  });

  it('normalizes structured registered tool output before returning it to the agent', async () => {
    toolRegistryService.registerToolsForExecution([
      {
        name: 'structured_tool',
        execute: async () => [
          { path: '/workspace/new-cc/package.json', content: '{"name":"new-cc"}' },
          { command: 'echo ok', stdout: 'ok\n', exitCode: 0 },
        ],
      },
    ]);

    const output = await executeAuthorizedToolCall('structured_tool', {});

    expect(output).toContain('/workspace/new-cc/package.json');
    expect(output).toContain('{"name":"new-cc"}');
    expect(output).toContain('$ echo ok');
    expect(output).toContain('exit code: 0');
    expect(output).not.toContain('[object Object]');
  });

  it('passes a default AbortSignal context to manually registered tools', async () => {
    toolRegistryService.registerToolsForExecution([
      {
        name: 'needs_signal',
        execute: async (_input, context) => {
          return context.signal instanceof AbortSignal ? 'signal-ok' : 'missing-signal';
        },
      },
    ]);

    await expect(executeAuthorizedToolCall('needs_signal', {})).resolves.toBe('signal-ok');
  });

  it('executes a registered native core tool inside the active workspace contract', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    activateWorkspace(root);
    toolRegistryService.registerToolsForExecution([
      {
        name: 'run_commands',
        execute: async () => 'native-command-ok',
      },
    ]);

    await expect(
      executeAuthorizedToolCall('run_commands', {
        commands: ['printf native-command-ok'],
      })
    ).resolves.toBe('native-command-ok');
  });

  it('allows New CC apply_patch through the default workspace contract', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    const contract = buildWorkspaceContract(root);

    expect(
      enforceWorkspaceContract(contract, 'apply_patch', {
        input: '*** Begin Patch\n*** Add File: notes.md\n+content\n*** End Patch',
      })
    ).toEqual({ allowed: true });
    expect(contract.allowedTools).toContain('editor');
  });

  it('allows connected MCP tools through the workspace contract but requires approval', () => {
    const contract = buildWorkspaceContract('/workspace/new-cc');

    expect(enforceWorkspaceContract(contract, 'mcp_public_echo', { text: 'public' })).toEqual({
      allowed: true,
    });
    expect(classifyRisk('mcp_public_send_message', { text: 'public' })).toMatchObject({
      risk: 'cautious',
      category: 'write',
    });
  });

  it.each([
    ['screenshot_out_file', 'capture.png'],
    ['output_dir', 'recording'],
    ['destination_root', 'downloads'],
    ['files', 'upload.txt'],
    ['dir', 'trajectory'],
    ['debug_image_out', 'debug.png'],
    ['image_path', 'cursor.png'],
  ])('rejects CUA %s paths outside the active workspace', (pathKey, leafName) => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    const outsideRoot = mkdtempSync(join(tmpdir(), 'newcc-cua-outside-'));
    tempRoots.push(root, outsideRoot);
    const contract = buildWorkspaceContract(root);
    const outsidePath = join(outsideRoot, leafName);
    const toolInput = pathKey === 'files' ? { files: [outsidePath] } : { [pathKey]: outsidePath };

    expect(
      enforceWorkspaceContract(contract, 'mcp_cua-driver_path_probe', toolInput)
    ).toMatchObject({ allowed: false });
  });

  it('rejects a missing CUA output below a workspace symlink that resolves outside', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    const outsideRoot = mkdtempSync(join(tmpdir(), 'newcc-cua-outside-'));
    tempRoots.push(root, outsideRoot);
    symlinkSync(outsideRoot, join(root, 'escape'), 'dir');
    const contract = buildWorkspaceContract(root);

    expect(
      enforceWorkspaceContract(contract, 'mcp_cua-driver_get_window_state', {
        screenshot_out_file: join(root, 'escape', 'not-created', 'capture.png'),
      })
    ).toMatchObject({ allowed: false });
  });

  it('passes the owned Agent Core tool context through ergonomics wrappers', async () => {
    const wrapped = withToolErgonomics([
      {
        name: 'run_commands',
        description: 'Run commands',
        inputSchema: { type: 'object', properties: {} },
        execute: async (_input, context) =>
          context.signal instanceof AbortSignal ? 'context-ok' : 'missing-context',
      },
    ]);
    const executable = wrapped[0] as {
      execute: (
        input: Record<string, unknown>,
        context: { agentId: string; iteration: number; signal: AbortSignal }
      ) => Promise<unknown>;
    };

    const output = await executable.execute(
      { commands: ['printf context-ok'] },
      { agentId: 'test-agent', iteration: 0, signal: new AbortController().signal }
    );

    expect(output).toBe('context-ok');
  });

  it('preserves explicit image parts through ergonomics wrappers', async () => {
    const wrapped = withToolErgonomics([
      {
        name: 'browser_screenshot',
        description: 'Capture page',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => ({
          output: 'Screenshot captured.',
          images: [{ image: 'data:image/png;base64,iVBORw0KGgo=', mediaType: 'image/png' }],
        }),
      },
    ]);

    const output = await wrapped[0].execute({}, { agentId: 'test-agent', iteration: 1 });

    expect(output).toEqual({
      output: 'Screenshot captured.',
      images: [{ image: 'data:image/png;base64,iVBORw0KGgo=', mediaType: 'image/png' }],
    });
  });

  it('executes New CC filesystem.read inside the active workspace', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    writeFileSync(join(root, 'AGENTS.md'), 'Project rules', 'utf-8');
    activateWorkspace(root);

    await expect(
      executeAuthorizedToolCall('filesystem.read', {
        path: 'AGENTS.md',
      })
    ).resolves.toContain('Project rules');
  });

  it('does not apply a second path deny after unified authorization', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    activateWorkspace(root);

    await expect(
      executeAuthorizedToolCall('filesystem.read', {
        path: join(root, '.git', 'config'),
      })
    ).resolves.toContain('ENOENT');
  });

  it('executes New CC filesystem.write inside writable workspace paths', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    activateWorkspace(root);

    const output = await executeAuthorizedToolCall('filesystem.write', {
      path: 'notes.md',
      content: 'External gateway write bridge',
    });
    const parsed = JSON.parse(output);

    expect(parsed).toMatchObject({
      status: 'written',
      path: 'notes.md',
      created: true,
      message: 'Wrote notes.md',
      diffSummary: {
        hasChanges: true,
        reviewRequired: true,
        reviewStatus: 'pending',
        fileCount: 1,
        additions: 1,
        deletions: 1,
        files: [{ path: 'notes.md', kind: 'added', reviewStatus: 'pending' }],
      },
    });
    expect(readFileSync(join(root, 'notes.md'), 'utf-8')).toBe('External gateway write bridge');
  });

  it('returns a diff summary when New CC filesystem.write modifies an existing file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    writeFileSync(join(root, 'notes.md'), 'before\nline', 'utf-8');
    activateWorkspace(root);

    const output = await executeAuthorizedToolCall('filesystem.write', {
      path: 'notes.md',
      content: 'after\nline',
    });
    const parsed = JSON.parse(output);

    expect(parsed).toMatchObject({
      status: 'written',
      path: 'notes.md',
      created: false,
      diffSummary: {
        hasChanges: true,
        reviewRequired: true,
        reviewStatus: 'pending',
        fileCount: 1,
        additions: 1,
        deletions: 1,
        files: [{ path: 'notes.md', kind: 'modified', reviewStatus: 'pending' }],
      },
    });
  });

  it('lets the unified Full access decision reach filesystem.write without a wrapper denial', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    activateWorkspace(root);

    await expect(
      executeAuthorizedToolCall('filesystem.write', {
        path: join(root, '.git', 'config'),
        content: 'blocked',
      })
    ).resolves.toContain('"status":"written"');
  });

  it('executes New CC shell.run through the command executor', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    activateWorkspace(root);

    await expect(
      executeAuthorizedToolCall('shell.run', {
        command: 'printf newcc-shell',
        cwd: root,
      })
    ).resolves.toContain('newcc-shell');
  });

  it('streams New CC shell.run stdout through execution callbacks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    const chunks: string[] = [];
    activateWorkspace(root);

    const output = await executeAuthorizedToolCall(
      'shell.run',
      {
        command: 'printf live-output',
        cwd: root,
      },
      {
        onOutput: ({ stream, data }) => {
          chunks.push(`${stream}:${data}`);
        },
      }
    );

    expect(output).toContain('live-output');
    expect(chunks.join('')).toContain('stdout:live-output');
  });

  it('records New CC memory.propose as a pending project memory proposal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    activateWorkspace(root);
    toolRegistryService.setActiveSessionId('session-tool-registry');
    toolRegistryService.setProposalLedgerRootPath(root);

    await expect(
      executeAuthorizedToolCall('memory.propose', {
        scope: 'project',
        content: 'Prefer newcc-jsonl tool gateway tests.',
        reason: 'Hermes observed this during integration.',
      })
    ).resolves.toContain('"status":"pending"');
  });

  it('passes the requested name through skill.propose', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-tool-registry-'));
    tempRoots.push(root);
    activateWorkspace(root);
    toolRegistryService.setActiveSessionId('session-learning-tools');
    toolRegistryService.setProposalLedgerRootPath(root);

    await executeAuthorizedToolCall('skill.propose', {
      name: 'Named Learning Skill',
      content: 'A reviewed skill body.',
      reason: 'Agent found a repeatable workflow.',
    });

    const { createProposalLedgerService } =
      await import('../../electron/modules/proposal-ledger/service');
    await expect(createProposalLedgerService({ rootPath: root }).listProposals()).resolves.toEqual([
      expect.objectContaining({
        kind: 'skill',
        name: 'Named Learning Skill',
        status: 'pending',
      }),
    ]);
  });
});
