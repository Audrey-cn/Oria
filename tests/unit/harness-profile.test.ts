import { describe, expect, it } from 'vitest';
import {
  checkReadBeforeEditGuard,
  extractCompactionAnchors,
  microcompactStaleToolOutputs,
  resolveHarnessProfile,
  truncateToolOutputWithOverflow,
} from '../../electron/modules/agent-bridge/harness-profile';

describe('harness profiles', () => {
  const engineering = {
    mode: 'engineering',
    readBeforeEdit: true,
    postToolMaxChars: 4000,
    microcompactStaleTurns: 6,
    statefulCompactionAnchors: true,
  };

  it('selects engineering for Workbench and opt-in Bots', () => {
    expect(resolveHarnessProfile('workbench', { engineeringStrictMode: false })).toEqual(
      engineering
    );
    expect(resolveHarnessProfile('bot', { engineeringStrictMode: true })).toEqual(engineering);
  });

  it('defaults Bots to the companion profile', () => {
    const expected = {
      mode: 'companion',
      readBeforeEdit: false,
      postToolMaxChars: 6000,
      microcompactStaleTurns: 10,
      statefulCompactionAnchors: true,
    };
    expect(resolveHarnessProfile('bot')).toEqual(expected);
    expect(resolveHarnessProfile('bot', { engineeringStrictMode: false })).toEqual(expected);
  });

  it('requires a read of the target path only in engineering mode', () => {
    const paths = new Set(['src/read.ts']);
    const profile = resolveHarnessProfile('workbench');
    expect(checkReadBeforeEditGuard(paths, 'src/read.ts', profile)).toEqual({ allowed: true });
    expect(checkReadBeforeEditGuard(paths, 'src/new.ts', profile)).toEqual({
      allowed: false,
      reason: expect.stringContaining('src/new.ts'),
    });
    expect(checkReadBeforeEditGuard(paths, 'src/new.ts', resolveHarnessProfile('bot'))).toEqual({
      allowed: true,
    });
  });

  it('keeps exact-fit output and budgets the overflow notice within the cap', () => {
    expect(truncateToolOutputWithOverflow('exact', { maxChars: 5 })).toEqual({
      text: 'exact',
      truncated: false,
      omittedChars: 0,
    });
    const result = truncateToolOutputWithOverflow('x'.repeat(200), {
      maxChars: 100,
      overflowRef: 'run-42/tool-7',
    });
    expect(result.text.length).toBeLessThanOrEqual(100);
    expect(result.text).toContain('run-42/tool-7');
    const retainedChars = result.text.match(/^x*/)?.[0].length ?? 0;
    expect(result.omittedChars).toBe(200 - retainedChars);
    expect(result.truncated).toBe(true);
  });

  it('honors small output caps and preserves complete Unicode characters', () => {
    expect(truncateToolOutputWithOverflow('abc', { maxChars: 0 })).toEqual({
      text: '',
      truncated: true,
      omittedChars: 3,
    });
    expect(truncateToolOutputWithOverflow('a🌙b', { maxChars: 3 })).toEqual({
      text: 'a…',
      truncated: true,
      omittedChars: 3,
    });
  });

  it('summarizes only bulky tool output outside the kept user turns', () => {
    const largeOutput = `${'a'.repeat(850)}\nsecond line\n`;
    const messages = Object.freeze([
      { id: 1, role: 'user', content: 'First turn' },
      Object.freeze({ id: 2, role: 'tool', toolName: 'readFile', content: largeOutput }),
      { id: 3, role: 'tool', toolName: 'status', content: 'Done' },
      { id: 4, role: 'user', content: 'Second turn' },
      { id: 5, role: 'assistant', content: largeOutput },
      { id: 6, role: 'tool', toolName: 'search', content: largeOutput },
      { id: 7, role: 'tool', toolName: 'readFile', content: largeOutput },
    ]);
    const compacted = microcompactStaleToolOutputs(messages, 1);
    expect(compacted[1]).toMatchObject({ id: 2, toolName: 'readFile' });
    expect(compacted[1].content).toMatch(/^[^\n]*readFile[^\n]*2 lines[^\n]*$/);
    expect(compacted[2]).toBe(messages[2]);
    expect(compacted.slice(3)).toEqual(messages.slice(3));
    expect(messages[1].content).toBe(largeOutput);
    expect(microcompactStaleToolOutputs(messages, 2)).toEqual(messages);
    expect(microcompactStaleToolOutputs(messages, 0)[6].content).toContain('2 lines');
  });

  it('preserves distinct user goals and explicit constraints in both languages', () => {
    expect(
      extractCompactionAnchors([
        { role: 'user', content: 'Hi. Implement the idle scheduler. Do NOT touch Git.' },
        { role: 'assistant', content: 'Never verify the result.' },
        { role: 'user', content: '目标：修复 WSL 启动。不要修改 Bot 数据；禁止提交。' },
        { role: 'tool', content: 'must not run tests' },
        {
          role: 'user',
          content: '- You must not edit src/companion/*.\n- Never commit.\nDo NOT touch Git.',
        },
      ])
    ).toEqual({
      goals: ['Implement the idle scheduler.', '目标：修复 WSL 启动。'],
      constraints: [
        'Do NOT touch Git.',
        '不要修改 Bot 数据；',
        '禁止提交。',
        'You must not edit src/companion/*.',
        'Never commit.',
      ],
    });
  });
});
