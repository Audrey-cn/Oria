import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CommandExecutorService,
  type CommandExecutionCallbacks,
} from '@electron/modules/command-executor';
import { configureCommandOutputRedaction } from '@electron/modules/command-executor/service';
import { createSecretVaultService } from '@electron/modules/secret-vault';
import {
  commandExecutionFingerprint,
  createAuthorizedExecutionAuthority,
} from '@electron/modules/execution-policy';

let cwd: string;
let authority: ReturnType<typeof createAuthorizedExecutionAuthority>;
let service: CommandExecutorService;

function execute(command: string, callbacks?: CommandExecutionCallbacks) {
  const claims = {
    requestId: 'hygiene',
    toolCallId: 'call',
    runId: 'run',
    normalizedRuleKey: 'shell.execute',
    policyFingerprint: 'policy',
    requestFingerprint: commandExecutionFingerprint('shell.run', command, cwd, undefined, cwd),
  };
  const receipt = authority.verifier.consume(authority.issuer.issue(claims), claims);
  return service.executeCommand(command, cwd, undefined, callbacks, receipt, claims);
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'oria-command-'));
  authority = createAuthorizedExecutionAuthority();
  service = new CommandExecutorService(authority.verifier);
});
afterEach(async () => {
  await service.shutdown();
  rmSync(cwd, { recursive: true, force: true });
});

describe('command executor process and output cleanup', () => {
  it('streams all output while bounding the live and completed history per stream in UTF-8 bytes', async () => {
    const limit = 256 * 1024;
    const characters = 1024 * 1024;
    writeFileSync(
      join(cwd, 'output.cjs'),
      `
      process.stdout.write('€'.repeat(${characters}));
      process.stderr.write('x'.repeat(${3 * characters}));
    `
    );
    const streamed = { stdout: 0, stderr: 0 };
    const liveMax = { stdout: 0, stderr: 0 };
    const result = await execute(`"${process.execPath}" output.cjs`, {
      onOutput: ({ stream, data, executionId }) => {
        streamed[stream] += Buffer.byteLength(data);
        liveMax[stream] = Math.max(
          liveMax[stream],
          Buffer.byteLength(service.getCommandStatus(executionId)![stream])
        );
      },
    });
    expect(result).toMatchObject({ status: 'completed', exitCode: 0, truncated: true });
    expect(streamed).toEqual({ stdout: characters * 3, stderr: characters * 3 });
    expect(liveMax).toEqual({ stdout: limit - (limit % 3), stderr: limit });
    expect(result.stdout).toBe('€'.repeat(Math.floor(limit / 3)));
    expect(result.stderr).toBe('x'.repeat(limit));
    expect(service.getCommandStatus(result.id)).toEqual(result);

    for (let i = 0; i < 100; i++) await service.executeCommand('denied', cwd);
    expect(service.getCommandStatus(result.id)).toBeNull();
  });

  it('scrubs split writes independently on stdout and stderr before streaming and history', async () => {
    const vault = createSecretVaultService({
      path: join(cwd, 'vault.json'),
      crypto: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (text) => Buffer.from(text).reverse(),
        decryptString: (bytes) => Buffer.from(bytes).reverse().toString(),
      },
    });
    vault.storeSecret({ envVar: 'TEST_KEY', scope: 'session', value: 'split-fixture-token' });
    configureCommandOutputRedaction(() => vault.createStreamRedactor());
    try {
      writeFileSync(
        join(cwd, 'streams.cjs'),
        [
          "process.stdout.write('out=split-fixture');",
          "process.stderr.write('err=split-');",
          "setTimeout(() => { process.stdout.end('-token'); process.stderr.end('fixture-token'); }, 50);",
        ].join('\n')
      );
      const streamed = { stdout: '', stderr: '' };
      const result = await execute(`"${process.execPath}" streams.cjs`, {
        onOutput: ({ stream, data }) => {
          streamed[stream] += data;
        },
      });
      expect(streamed).toEqual({
        stdout: 'out=[REDACTED:TEST_KEY]',
        stderr: 'err=[REDACTED:TEST_KEY]',
      });
      expect(service.getCommandStatus(result.id)).toMatchObject({ ...streamed, exitCode: 0 });
    } finally {
      configureCommandOutputRedaction(undefined);
    }
  });

  it.skipIf(process.platform === 'win32')(
    'waits for detached groups, including a descendant that outlives its leader and ignores TERM',
    async () => {
      writeFileSync(
        join(cwd, 'descendant.cjs'),
        `
      const fs = require('node:fs');
      process.on('SIGTERM', () => fs.writeFileSync('received-term', 'yes'));
      fs.writeFileSync('descendant-pid', String(process.pid));
      setTimeout(() => process.exit(), 30_000);
    `
      );
      writeFileSync(
        join(cwd, 'leader.cjs'),
        `
      require('node:child_process').spawn(process.execPath, ['descendant.cjs'], { stdio: 'ignore' });
    `
      );
      const leader = execute(`exec "${process.execPath}" leader.cjs`);
      const other = execute('exec /bin/sleep 30');
      const active = service.listActiveCommands();
      try {
        expect(active).toHaveLength(2);
        const descendant = await vi.waitFor(() =>
          Number(readFileSync(join(cwd, 'descendant-pid'), 'utf8'))
        );
        expect(process.kill(descendant, 0)).toBe(true);

        const shutdown = service.shutdown();
        await expect(execute('echo late')).resolves.toMatchObject({ status: 'failed', pid: null });
        await Promise.all([shutdown, service.shutdown()]);
        expect(service.listActiveCommands()).toEqual([]);
        expect((await Promise.all([leader, other])).map(({ status }) => status)).toEqual([
          'cancelled',
          'cancelled',
        ]);
        expect(readFileSync(join(cwd, 'received-term'), 'utf8')).toBe('yes');
        for (const pid of [descendant, ...active.map(({ pid }) => -pid!)]) {
          await vi.waitFor(() =>
            expect(() => process.kill(pid, 0)).toThrowError(
              expect.objectContaining({ code: 'ESRCH' })
            )
          );
        }
      } catch (testError) {
        // Even a failing implementation must not leave test-owned children behind.
        for (const { pid } of active) {
          if (pid) {
            try {
              process.kill(-pid, 'SIGKILL');
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
            }
          }
        }
        await Promise.all([leader, other]);
        throw testError;
      }
    }
  );
});
