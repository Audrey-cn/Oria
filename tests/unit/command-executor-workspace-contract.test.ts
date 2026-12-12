import { spawn as spawnProcess } from 'child_process';
import * as trustedStdin from '@electron/modules/command-executor/trusted-stdin';
import { once } from 'events';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CommandExecutorService,
  RESTRICTED_NODE_STDIN_COMMAND,
  issueTrustedCommandStdin,
  restrictedNodeStdinAvailable,
} from '@electron/modules/command-executor';
import {
  commandExecutionFingerprint,
  createAuthorizedExecutionAuthority,
} from '@electron/modules/execution-policy';

const claims = {
  requestId: 'request-command',
  toolCallId: 'call-command',
  runId: 'run-command',
  normalizedRuleKey: 'shell.execute',
  policyFingerprint: 'policy-v1',
  requestFingerprint: 'request-v1',
};

describe('CommandExecutor authorization enforcement', () => {
  const tempRoots: string[] = [];
  const restrictedIt = restrictedNodeStdinAvailable() ? it : it.skip;

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed without an authorization token', async () => {
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);

    const result = await service.executeCommand('echo ok', '/workspace/other');

    expect(result.status).toBe('failed');
    expect(result.stderr).toBe('Authorized execution is required.');
  });

  restrictedIt(
    'executes opaque stdin once through restricted Node without exposing a source pathname',
    async () => {
      expect(restrictedNodeStdinAvailable()).toBe(true);
      const authority = createAuthorizedExecutionAuthority();
      const service = new CommandExecutorService(authority.verifier);
      const root = mkdtempSync(join(tmpdir(), 'newcc-restricted-stdin-'));
      tempRoots.push(root);
      const exactClaims = {
        ...claims,
        requestFingerprint: commandExecutionFingerprint(
          'run_commands',
          RESTRICTED_NODE_STDIN_COMMAND,
          root,
          undefined,
          root
        ),
      };
      const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);
      const handle = issueTrustedCommandStdin(
        RESTRICTED_NODE_STDIN_COMMAND,
        Buffer.from("console.log('OPAQUE-STDIN')\n")
      );

      const first = await service.executeCommand(
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        undefined,
        undefined,
        receipt,
        exactClaims,
        { toolName: 'run_commands', workspaceRoot: root },
        handle
      );
      const replay = await service.executeCommand(
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        undefined,
        undefined,
        receipt,
        exactClaims,
        { toolName: 'run_commands', workspaceRoot: root },
        handle
      );

      expect(first).toMatchObject({
        command: RESTRICTED_NODE_STDIN_COMMAND,
        status: 'completed',
        stdout: 'OPAQUE-STDIN\n',
      });
      expect(replay).toMatchObject({
        status: 'failed',
        stderr: 'Authorized execution is required.',
      });
    }
  );

  restrictedIt('does not pass caller environment into restricted stdin execution', async () => {
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-restricted-env-'));
    tempRoots.push(root);
    const requestEnv = { NEW_CC_RESTRICTED_SECRET: 'MUST-NOT-LEAK' };
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'run_commands',
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        requestEnv,
        root
      ),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);

    const result = await service.executeCommand(
      RESTRICTED_NODE_STDIN_COMMAND,
      root,
      requestEnv,
      undefined,
      receipt,
      exactClaims,
      { toolName: 'run_commands', workspaceRoot: root },
      issueTrustedCommandStdin(
        RESTRICTED_NODE_STDIN_COMMAND,
        Buffer.from("console.log(process.env.NEW_CC_RESTRICTED_SECRET || 'ABSENT')\n")
      )
    );

    expect(result).toMatchObject({ status: 'completed', stdout: 'ABSENT\n' });
  });

  restrictedIt('validates the receipt before consuming the one-use stdin handle', async () => {
    const authority = createAuthorizedExecutionAuthority();
    const other = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-receipt-before-stdin-'));
    tempRoots.push(root);
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'run_commands',
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        undefined,
        root
      ),
    };
    const handle = issueTrustedCommandStdin(
      RESTRICTED_NODE_STDIN_COMMAND,
      Buffer.from('console.log("RECEIPT-FIRST")\n')
    );
    const invalidReceipt = other.verifier.consume(other.issuer.issue(exactClaims), exactClaims);
    const denied = await service.executeCommand(
      RESTRICTED_NODE_STDIN_COMMAND,
      root,
      undefined,
      undefined,
      invalidReceipt,
      exactClaims,
      { toolName: 'run_commands', workspaceRoot: root },
      handle
    );
    const validReceipt = authority.verifier.consume(
      authority.issuer.issue(exactClaims),
      exactClaims
    );
    const executed = await service.executeCommand(
      RESTRICTED_NODE_STDIN_COMMAND,
      root,
      undefined,
      undefined,
      validReceipt,
      exactClaims,
      { toolName: 'run_commands', workspaceRoot: root },
      handle
    );

    expect(denied.stderr).toBe('Authorized execution is required.');
    expect(executed).toMatchObject({ status: 'completed', stdout: 'RECEIPT-FIRST\n' });
  });

  restrictedIt.each([
    [
      'filesystem',
      "console.log(process.getBuiltinModule('fs').readFileSync('payload', 'utf8'))\n",
      /PermissionDenied/,
    ],
    [
      'child process',
      "process.getBuiltinModule('child_process').execFileSync('/usr/bin/true')\n",
      /PermissionDenied/,
    ],
    [
      'worker',
      "new (process.getBuiltinModule('worker_threads').Worker)('0', { eval: true })\n",
      /PermissionDenied/,
    ],
    [
      'network',
      "fetch('http://127.0.0.1:65534').catch((error) => { console.error(error.cause?.code || error.message); process.exit(23) })\n",
      /PermissionDenied/,
    ],
  ])('denies dynamic %s effects from restricted stdin', async (_effect, source, denial) => {
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-restricted-deny-'));
    tempRoots.push(root);
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'run_commands',
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        undefined,
        root
      ),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);

    const result = await service.executeCommand(
      RESTRICTED_NODE_STDIN_COMMAND,
      root,
      undefined,
      undefined,
      receipt,
      exactClaims,
      { toolName: 'run_commands', workspaceRoot: root },
      issueTrustedCommandStdin(RESTRICTED_NODE_STDIN_COMMAND, Buffer.from(source))
    );

    expect(result.status).toBe('failed');
    expect(result.stdout).not.toContain('WORKSPACE-SECRET');
    expect(result.stderr).toMatch(denial);
  });

  restrictedIt('cannot signal a process outside the restricted child', async () => {
    const target = spawnProcess('/bin/sleep', ['30'], { stdio: 'ignore' });
    await once(target, 'spawn');
    const targetPid = target.pid;
    expect(targetPid).toBeTruthy();
    try {
      const authority = createAuthorizedExecutionAuthority();
      const service = new CommandExecutorService(authority.verifier);
      const root = mkdtempSync(join(tmpdir(), 'newcc-restricted-signal-'));
      tempRoots.push(root);
      const exactClaims = {
        ...claims,
        requestFingerprint: commandExecutionFingerprint(
          'run_commands',
          RESTRICTED_NODE_STDIN_COMMAND,
          root,
          undefined,
          root
        ),
      };
      const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);

      const result = await service.executeCommand(
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        undefined,
        undefined,
        receipt,
        exactClaims,
        { toolName: 'run_commands', workspaceRoot: root },
        issueTrustedCommandStdin(
          RESTRICTED_NODE_STDIN_COMMAND,
          Buffer.from(`process.kill(${targetPid}, 'SIGTERM'); console.log('SIGNALLED')\n`)
        )
      );

      expect(result.status).toBe('failed');
      expect(result.stderr).toMatch(/PermissionDenied/);
      expect(result.stdout).not.toContain('SIGNALLED');
      expect(() => process.kill(targetPid!, 0)).not.toThrow();
    } finally {
      target.kill('SIGKILL');
    }
  });

  restrictedIt('never exposes malformed trusted source through any stderr channel', async () => {
    const marker = 'RESTRICTED_SOURCE_MARKER_9c13';
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-restricted-syntax-'));
    tempRoots.push(root);
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'run_commands',
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        undefined,
        root
      ),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);
    const callbackEvents: unknown[] = [];
    const rendererSend = vi.fn();
    service.addStreamingWindow({
      isDestroyed: () => false,
      webContents: { send: rendererSend },
    } as never);

    const result = await service.executeCommand(
      RESTRICTED_NODE_STDIN_COMMAND,
      root,
      undefined,
      { onOutput: (event) => callbackEvents.push(event) },
      receipt,
      exactClaims,
      { toolName: 'run_commands', workspaceRoot: root },
      issueTrustedCommandStdin(RESTRICTED_NODE_STDIN_COMMAND, Buffer.from(`const ${marker} = ;\n`))
    );
    const completed = service.getCommandStatus(result.id);

    expect(result).toMatchObject({ status: 'failed', exitCode: expect.any(Number) });
    const safeSummary =
      'Restricted Node execution failed: SyntaxError at line 1, column 39 (exit code 1).';
    expect(result.stderr).toBe(safeSummary);
    expect(result.stderr).not.toContain(marker);
    expect(callbackEvents).toEqual([
      { stream: 'stderr', data: safeSummary, executionId: result.id },
    ]);
    expect(rendererSend).toHaveBeenCalledWith('command-executor:on-output', {
      id: result.id,
      stream: 'stderr',
      data: safeSummary,
    });
    expect(rendererSend).toHaveBeenCalledWith('command-executor:on-complete', {
      execution: expect.objectContaining({ id: result.id, stderr: safeSummary }),
    });
    expect(completed?.stderr).toBe(safeSummary);
    expect(JSON.stringify(rendererSend.mock.calls)).not.toContain(marker);
  });

  restrictedIt('bounds restricted stderr before producing its safe summary', async () => {
    const marker = 'PRIVATE_DIAGNOSTIC_MARKER';
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-restricted-stderr-bound-'));
    tempRoots.push(root);
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'run_commands',
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        undefined,
        root
      ),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);
    const callbackEvents: unknown[] = [];

    const result = await service.executeCommand(
      RESTRICTED_NODE_STDIN_COMMAND,
      root,
      undefined,
      { onOutput: (event) => callbackEvents.push(event) },
      receipt,
      exactClaims,
      { toolName: 'run_commands', workspaceRoot: root },
      issueTrustedCommandStdin(
        RESTRICTED_NODE_STDIN_COMMAND,
        Buffer.from(`process.stderr.write('${marker}'.repeat(10_000), () => process.exit(17))\n`)
      )
    );

    expect(result).toMatchObject({ status: 'failed', exitCode: 17 });
    expect(result.stderr.length).toBeLessThan(256);
    expect(result.stderr).toContain('Diagnostic capture reached its limit.');
    expect(result.stderr).not.toContain(marker);
    expect(JSON.stringify(callbackEvents)).not.toContain(marker);
  });

  restrictedIt.each([
    [
      'private error token',
      "process.stderr.write('ERR_PRIVATE_DIAGNOSTIC_MARKER'); process.exit(19)\n",
      'ERR_PRIVATE_DIAGNOSTIC_MARKER',
    ],
    [
      'oversized stdin location',
      "process.stderr.write('[stdin]:' + '9'.repeat(60_000)); process.exit(20)\n",
      '9'.repeat(1_000),
    ],
  ])('bounds and redacts a forged %s in all diagnostic exits', async (_name, source, marker) => {
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-restricted-forged-diagnostic-'));
    tempRoots.push(root);
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'run_commands',
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        undefined,
        root
      ),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);
    const callbackEvents: unknown[] = [];
    const rendererSend = vi.fn();
    service.addStreamingWindow({
      isDestroyed: () => false,
      webContents: { send: rendererSend },
    } as never);

    const result = await service.executeCommand(
      RESTRICTED_NODE_STDIN_COMMAND,
      root,
      undefined,
      { onOutput: (event) => callbackEvents.push(event) },
      receipt,
      exactClaims,
      { toolName: 'run_commands', workspaceRoot: root },
      issueTrustedCommandStdin(RESTRICTED_NODE_STDIN_COMMAND, Buffer.from(source))
    );
    const completed = service.getCommandStatus(result.id);
    const rendererOutput = rendererSend.mock.calls.find(
      ([channel]) => channel === 'command-executor:on-output'
    )?.[1];
    const rendererComplete = rendererSend.mock.calls.find(
      ([channel]) => channel === 'command-executor:on-complete'
    )?.[1];
    const exits = [
      result.stderr,
      (callbackEvents[0] as { data?: string } | undefined)?.data ?? '',
      (rendererOutput as { data?: string } | undefined)?.data ?? '',
      (rendererComplete as { execution?: { stderr?: string } } | undefined)?.execution?.stderr ??
        '',
      completed?.stderr ?? '',
    ];

    expect(result.status).toBe('failed');
    expect(exits).toHaveLength(5);
    for (const value of exits) {
      expect(value).toBe(result.stderr);
      expect(value).not.toContain(marker);
      expect(value.length).toBeLessThanOrEqual(256);
    }
  });

  it('preserves raw stderr streaming for ordinary approved commands', async () => {
    const marker = 'MANUAL_STDERR_MARKER';
    const command = `printf '${marker}' >&2; exit 7`;
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-ordinary-stderr-'));
    tempRoots.push(root);
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint('shell.run', command, root, undefined, root),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);
    const callbackEvents: unknown[] = [];
    const rendererSend = vi.fn();
    service.addStreamingWindow({
      isDestroyed: () => false,
      webContents: { send: rendererSend },
    } as never);

    const result = await service.executeCommand(
      command,
      root,
      undefined,
      { onOutput: (event) => callbackEvents.push(event) },
      receipt,
      exactClaims,
      { toolName: 'shell.run', workspaceRoot: root }
    );

    expect(result).toMatchObject({ status: 'failed', exitCode: 7, stderr: marker });
    expect(JSON.stringify(callbackEvents)).toContain(marker);
    expect(JSON.stringify(rendererSend.mock.calls)).toContain(marker);
    expect(service.getCommandStatus(result.id)?.stderr).toBe(marker);
  });

  it('fails closed when the restricted runtime is unavailable', async ({ onTestFinished }) => {
    // Exercise the fallback even on macOS hosts with working sandbox-exec.
    const probe = vi.spyOn(trustedStdin, 'restrictedNodeStdinAvailable').mockReturnValue(false);
    onTestFinished(() => {
      probe.mockRestore();
    });
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-restricted-unavailable-'));
    tempRoots.push(root);
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'run_commands',
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        undefined,
        root
      ),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);

    await expect(
      service.executeCommand(
        RESTRICTED_NODE_STDIN_COMMAND,
        root,
        undefined,
        undefined,
        receipt,
        exactClaims,
        { toolName: 'run_commands', workspaceRoot: root },
        issueTrustedCommandStdin(
          RESTRICTED_NODE_STDIN_COMMAND,
          Buffer.from("console.log('MUST-NOT-RUN')\n")
        )
      )
    ).resolves.toMatchObject({
      status: 'failed',
      stderr: 'Restricted Node stdin execution is unavailable on this runtime.',
    });
  });

  it('rejects a token issued by another authority', async () => {
    const production = createAuthorizedExecutionAuthority();
    const other = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(production.verifier);

    const result = await service.executeCommand(
      'echo ok',
      '/workspace/other',
      undefined,
      undefined,
      other.verifier.consume(other.issuer.issue(claims), claims),
      claims
    );

    expect(result.status).toBe('failed');
    expect(result.stderr).toBe('Authorized execution is required.');
  });

  it('rejects replay and command substitution before spawning', async () => {
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-command-replay-'));
    tempRoots.push(root);
    const approvedClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'shell.run',
        'printf approved',
        root,
        undefined,
        root
      ),
    };
    const receipt = authority.verifier.consume(
      authority.issuer.issue(approvedClaims),
      approvedClaims
    );

    const first = await service.executeCommand(
      'printf approved',
      root,
      undefined,
      undefined,
      receipt,
      approvedClaims
    );
    const substituted = await service.executeCommand(
      'printf substituted',
      root,
      undefined,
      undefined,
      receipt,
      approvedClaims
    );

    expect(first).toMatchObject({ status: 'completed', stdout: 'approved' });
    expect(substituted).toMatchObject({
      status: 'failed',
      stderr: 'Authorized execution is required.',
    });
  });

  it('rejects cwd and workspace substitution before spawning', async () => {
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const approvedRoot = mkdtempSync(join(tmpdir(), 'newcc-command-approved-root-'));
    const substitutedRoot = mkdtempSync(join(tmpdir(), 'newcc-command-substituted-root-'));
    tempRoots.push(approvedRoot, substitutedRoot);
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'shell.run',
        'printf approved',
        approvedRoot,
        undefined,
        approvedRoot
      ),
    };
    const receiptFor = () =>
      authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);

    await expect(
      service.executeCommand(
        'printf approved',
        substitutedRoot,
        undefined,
        undefined,
        receiptFor(),
        { ...exactClaims, requestFingerprint: 'caller-tampered' },
        { toolName: 'shell.run', workspaceRoot: approvedRoot }
      )
    ).resolves.toMatchObject({ status: 'failed', stderr: 'Authorized execution is required.' });
    await expect(
      service.executeCommand(
        'printf approved',
        approvedRoot,
        undefined,
        undefined,
        receiptFor(),
        exactClaims,
        { toolName: 'shell.run', workspaceRoot: substitutedRoot }
      )
    ).resolves.toMatchObject({ status: 'failed', stderr: 'Authorized execution is required.' });
  });

  it.each([
    ['requestId', 'tampered-request'],
    ['toolCallId', 'tampered-call'],
    ['runId', 'tampered-run'],
    ['normalizedRuleKey', 'tampered-rule'],
    ['policyFingerprint', 'tampered-policy'],
    ['requestFingerprint', 'tampered-request-fingerprint'],
  ] as const)('rejects caller tampering of %s before spawning', async (key, value) => {
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-command-claims-tamper-'));
    tempRoots.push(root);
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint(
        'shell.run',
        'printf approved',
        root,
        undefined,
        root
      ),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);

    await expect(
      service.executeCommand(
        'printf approved',
        root,
        undefined,
        undefined,
        receipt,
        { ...exactClaims, [key]: value },
        { toolName: 'shell.run', workspaceRoot: root }
      )
    ).resolves.toMatchObject({ status: 'failed', stderr: 'Authorized execution is required.' });
  });

  it('reports the execution id when a command starts so callers can cancel it', async () => {
    const authority = createAuthorizedExecutionAuthority();
    const service = new CommandExecutorService(authority.verifier);
    const root = mkdtempSync(join(tmpdir(), 'newcc-command-executor-'));
    tempRoots.push(root);
    const command = `"${process.execPath}" -e "setTimeout(() => {}, 5000)"`;
    const exactClaims = {
      ...claims,
      requestFingerprint: commandExecutionFingerprint('shell.run', command, root, undefined, root),
    };
    const receipt = authority.verifier.consume(authority.issuer.issue(exactClaims), exactClaims);

    let executionId = '';
    let completion: ReturnType<CommandExecutorService['executeCommand']> | undefined;
    const started = new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Command start callback was not called.')),
        500
      );
      completion = service.executeCommand(
        command,
        root,
        undefined,
        {
          onStart: ({ executionId: id }) => {
            executionId = id;
            clearTimeout(timeout);
            resolve(id);
          },
        },
        receipt,
        exactClaims
      );
      void completion.catch(reject);
    });

    await expect(started).resolves.toMatch(/\S/);
    expect(service.cancelCommand(executionId)).toBe(true);
    expect(service.listActiveCommands()).toEqual([
      expect.objectContaining({ id: executionId, status: 'cancelled', completedAt: null }),
    ]);
    await expect(completion).resolves.toMatchObject({
      id: executionId,
      status: 'cancelled',
      completedAt: expect.any(Number),
    });
    expect(service.listActiveCommands()).toEqual([]);
    await expect(waitForCommandStatus(service, executionId, 'cancelled')).resolves.toBe(true);
  });
});

async function waitForCommandStatus(
  service: CommandExecutorService,
  executionId: string,
  status: 'cancelled'
): Promise<boolean> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 1_500) {
    if (service.getCommandStatus(executionId)?.status === status) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}
