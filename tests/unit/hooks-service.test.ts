import { describe, it, expect } from 'vitest';
import {
  buildHookEnv,
  buildPayload,
  runHooksWith,
  type HookCommandRunner,
} from '@electron/modules/hooks/service';
import type { HookContext, HookDefinition } from '@electron/modules/hooks/types';

describe('buildHookEnv', () => {
  it('exposes event + tool + payload', () => {
    const env = buildHookEnv({
      event: 'PreToolUse',
      toolName: 'editor',
      payload: '{"x":1}',
      cwd: '/w',
    });
    expect(env).toEqual({
      NEWCC_HOOK_EVENT: 'PreToolUse',
      NEWCC_TOOL_NAME: 'editor',
      NEWCC_PAYLOAD: '{"x":1}',
    });
  });

  it('truncates a huge payload', () => {
    const env = buildHookEnv({ event: 'PostToolUse', payload: 'a'.repeat(9000), cwd: '/w' });
    expect(env.NEWCC_PAYLOAD!.length).toBeLessThanOrEqual(4000);
  });
});

describe('buildPayload', () => {
  it('stringifies input and extracts a file path', () => {
    const { payload, filePath } = buildPayload({ path: 'src/a.ts', new_text: 'x' });
    expect(payload).toContain('src/a.ts');
    expect(filePath).toBe('src/a.ts');
  });

  it('reads file_path/filePath aliases and handles strings', () => {
    expect(buildPayload({ file_path: 'b.ts' }).filePath).toBe('b.ts');
    expect(buildPayload('just text').payload).toBe('just text');
    expect(buildPayload({ no: 'path' }).filePath).toBeUndefined();
  });
});

describe('runHooksWith', () => {
  const ctx = (event: HookContext['event']): HookContext => ({
    event,
    toolName: 'editor',
    cwd: '/w',
    filePath: 'a.ts',
  });
  const okRunner: HookCommandRunner = async (command) => ({
    exitCode: 0,
    stdout: `ran ${command}`,
    stderr: '',
  });

  it('runs all matched hooks and passes NEWCC_TOOL_FILE', async () => {
    const seen: Record<string, string>[] = [];
    const runner: HookCommandRunner = async (_c, _cwd, env) => {
      seen.push(env);
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const hooks: HookDefinition[] = [{ command: 'a' }, { command: 'b' }];
    const outcomes = await runHooksWith(hooks, ctx('PostToolUse'), runner);
    expect(outcomes.map((o) => o.command)).toEqual(['a', 'b']);
    expect(seen[0].NEWCC_TOOL_FILE).toBe('a.ts');
  });

  it('PreToolUse: a non-zero exit blocks and short-circuits the rest', async () => {
    const calls: string[] = [];
    const runner: HookCommandRunner = async (command) => {
      calls.push(command);
      return command === 'deny'
        ? { exitCode: 2, stdout: '', stderr: 'not allowed' }
        : { exitCode: 0, stdout: '', stderr: '' };
    };
    const outcomes = await runHooksWith(
      [{ command: 'deny' }, { command: 'should-not-run' }],
      ctx('PreToolUse'),
      runner
    );
    expect(calls).toEqual(['deny']); // short-circuited
    expect(outcomes[0].blocked).toBe(true);
    expect(outcomes[0].output).toBe('not allowed');
  });

  it('PostToolUse never marks blocked even on non-zero exit', async () => {
    const runner: HookCommandRunner = async () => ({ exitCode: 1, stdout: '', stderr: 'warn' });
    const outcomes = await runHooksWith([{ command: 'x' }], ctx('PostToolUse'), runner);
    expect(outcomes[0].blocked).toBe(false);
  });

  it('a thrown runner is captured as a failed outcome', async () => {
    const runner: HookCommandRunner = async () => {
      throw new Error('spawn failed');
    };
    const outcomes = await runHooksWith([{ command: 'x' }], ctx('PreToolUse'), runner);
    expect(outcomes[0].blocked).toBe(true);
    expect(outcomes[0].output).toContain('spawn failed');
  });

  it('uses okRunner output for non-blocking outcomes', async () => {
    const outcomes = await runHooksWith([{ command: 'fmt' }], ctx('PostToolUse'), okRunner);
    expect(outcomes[0].output).toBe('ran fmt');
    expect(outcomes[0].exitCode).toBe(0);
  });
});
