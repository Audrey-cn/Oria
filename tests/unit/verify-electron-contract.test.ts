import { describe, expect, it } from 'vitest';

// @ts-expect-error The Electron verification helper is executable JavaScript by design.
import {
  applyVerificationExitCode,
  extractTerminalCompletion,
  isExpectedProjectRecord,
  summarizeVerificationChecks,
  unwrapMcpConnections,
  waitForMainRenderer,
} from '../../tools/verify-electron-contract.mjs';

describe('verify-electron fail-closed contract', () => {
  it('waits for the main renderer even when companion is first and main is navigating', async () => {
    const companion = { url: () => 'file:///app/quick.html?mode=companion' };
    const thread = { url: () => 'file:///app/index.html?mode=thread' };
    const main = { url: () => 'file:///app/index.html?sessionId=42' };
    let loading = true;
    const app = {
      windows: () => [companion, thread, loading ? { url: () => 'about:blank' } : main],
    };
    const pending = waitForMainRenderer(app);
    loading = false;
    await expect(pending).resolves.toBe(main);
  });

  it('rejects missing and duplicate main renderers instead of probing another window', async () => {
    const main = { url: () => 'file:///app/index.html' };
    const other = { url: () => 'https://example.invalid/index.html' };
    await expect(waitForMainRenderer({ windows: () => [other] }, 0)).rejects.toThrow(/no main/i);
    await expect(waitForMainRenderer({ windows: () => [main, main] })).rejects.toThrow(
      /multiple main/i
    );
  });

  it('accepts only the expected project record returned by createProject', () => {
    const expected = { id: 'project-1', rootPath: '/tmp/project-1' };

    expect(
      isExpectedProjectRecord(
        { id: 'project-1', root_path: '/tmp/project-1', name: 'Verification' },
        expected
      )
    ).toBe(true);
    expect(isExpectedProjectRecord(true, expected)).toBe(false);
    expect(
      isExpectedProjectRecord({ id: 'project-2', root_path: '/tmp/project-1' }, expected)
    ).toBe(false);
    expect(isExpectedProjectRecord({ id: 'project-1', root_path: '/tmp/other' }, expected)).toBe(
      false
    );
  });

  it('unwraps the revisioned MCP connection snapshot through one strict helper', () => {
    const connections = [{ server: { name: 'cua-driver' } }];

    expect(unwrapMcpConnections({ revision: 7, connections })).toBe(connections);
    expect(unwrapMcpConnections(connections)).toBe(connections);
    expect(() => unwrapMcpConnections({ revision: 7 })).toThrow(/connections array/i);
  });

  it('extracts one exact terminal marker from raw ANSI/CR/prompt output', () => {
    const markerId = 'verify_safe_123';
    const rawOutput = [
      `printf '\\n__NEW_CC_TERMINAL_DONE__:${markerId}:%s\\n' "$_newcc_exit_code"\r\n`,
      'new-cc-terminal-verify\r\n',
      `__NEW_CC_TERMINAL_DONE__:${markerId}:`,
      '0\r\n\u001b[1m\u001b[7m%\u001b[27m\u001b[0m ',
    ].join('');

    expect(extractTerminalCompletion(rawOutput, markerId)).toEqual({
      markerLine: `__NEW_CC_TERMINAL_DONE__:${markerId}:0`,
      exitCode: 0,
    });
  });

  it('rejects marker-like text unless the id, code, and rendered line are exact', () => {
    const markerId = 'verify_safe_123';

    expect(
      extractTerminalCompletion(
        [
          `prompt __NEW_CC_TERMINAL_DONE__:${markerId}:0`,
          `__NEW_CC_TERMINAL_DONE__:different:0`,
          `__NEW_CC_TERMINAL_DONE__:${markerId}:0 trailing`,
          `__NEW_CC_TERMINAL_DONE__:${markerId}:undefined`,
        ].join('\r\n'),
        markerId
      )
    ).toBeNull();
  });

  it('maps any failed check to exit 1 and reports the exact counts', () => {
    const checks = [{ status: 'pass' }, { status: 'skip' }, { status: 'fail' }, { status: 'fail' }];
    const runtime = { exitCode: 0 };

    expect(summarizeVerificationChecks(checks)).toEqual({
      failedCount: 2,
      passedCount: 1,
      skippedCount: 1,
      exitCode: 1,
    });
    expect(applyVerificationExitCode(checks, runtime)).toBe(1);
    expect(runtime.exitCode).toBe(1);
  });

  it('treats successful and skipped checks as exit 0 without hiding an earlier failure', () => {
    const checks = [{ status: 'pass' }, { status: 'skip' }];
    const cleanRuntime = { exitCode: undefined as number | undefined };
    const failedRuntime = { exitCode: 2 };

    expect(summarizeVerificationChecks(checks).exitCode).toBe(0);
    expect(applyVerificationExitCode(checks, cleanRuntime)).toBe(0);
    expect(cleanRuntime.exitCode).toBe(0);
    expect(applyVerificationExitCode(checks, failedRuntime)).toBe(2);
    expect(failedRuntime.exitCode).toBe(2);
  });
});
