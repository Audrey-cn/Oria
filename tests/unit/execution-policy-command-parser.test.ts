import { describe, expect, it } from 'vitest';
import { parseCommandInput } from '@electron/modules/execution-policy/command-parser';

function expectAmbiguity(source: string, ruleId: string): void {
  const parsed = parseCommandInput(source);
  expect(parsed).toMatchObject({ ok: false, ruleId });
  expect(parsed).not.toHaveProperty('command');
}

describe('execution policy command parser', () => {
  it.each([
    ['which node; launchctl list', ['which', 'launchctl']],
    ['printf ok && ps aux', ['printf', 'ps']],
    ['echo "$(uname -a)"', ['echo', 'uname']],
    ['env FOO=1 sh -c "git status && curl https://example.com"', ['env', 'sh', 'git', 'curl']],
  ])('finds every executable in %s', (source, executables) => {
    const parsed = parseCommandInput(source);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.command.executables.map((item) => item.name)).toEqual(executables);
    }
  });

  it('returns a stable hardline parse result when nesting exceeds the limit', () => {
    const parsed = parseCommandInput('$($($($($($($($($($(id))))))))))', { maxDepth: 4 });
    expect(parsed).toMatchObject({ ok: false, ruleId: 'parser.limit.depth' });
  });

  it('preserves argument boundaries for structured commands', () => {
    const parsed = parseCommandInput({
      command: '/usr/bin/printf',
      args: ['%s', 'one argument', '$(not-executed)'],
      cwd: '/tmp',
    });

    expect(parsed).toMatchObject({
      ok: true,
      command: {
        sourceKind: 'structured',
        cwd: '/tmp',
        argv: ['/usr/bin/printf', '%s', 'one argument', '$(not-executed)'],
        executables: [
          { name: 'printf', argv: ['/usr/bin/printf', '%s', 'one argument', '$(not-executed)'] },
        ],
        substitutions: [],
      },
    });
  });

  it('records pipelines, grouping, substitutions, and redirect targets', () => {
    const parsed = parseCommandInput('(printf ok | sed s/o/a/) > output.txt; cat < input.txt');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.command.executables.map((item) => item.name)).toEqual(['printf', 'sed', 'cat']);
    expect(parsed.command.redirects).toEqual([
      { operator: '>', target: 'output.txt' },
      { operator: '<', target: 'input.txt' },
    ]);
    expect(parsed.command.segments.map((segment) => segment.operator)).toEqual(['start', '|', ';']);
  });

  it('parses deterministic file-descriptor redirects without treating them as background commands', () => {
    const parsed = parseCommandInput('printf ok 2>&1 > output.txt');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.command.executables.map((item) => item.name)).toEqual(['printf']);
    expect(parsed.command.redirects).toEqual([
      { operator: '>&', target: '1', fileDescriptor: 2 },
      { operator: '>', target: 'output.txt' },
    ]);
  });

  it.each([
    ["echo 'unterminated", 'parser.ambiguity.unclosed-single-quote'],
    ['echo "unterminated', 'parser.ambiguity.unclosed-double-quote'],
    ['echo `date', 'parser.ambiguity.unclosed-backtick'],
    ['echo $(date', 'parser.ambiguity.unclosed-substitution'],
    ['(echo ok', 'parser.ambiguity.unbalanced-grouping'],
    ['echo ok >', 'parser.ambiguity.missing-redirect-target'],
    ['$COMMAND --version', 'parser.ambiguity.dynamic-executable'],
    ['echo ok > "$OUTPUT"', 'parser.ambiguity.dynamic-redirect-target'],
    ['cat <<EOF\nhello\nEOF', 'parser.ambiguity.unsupported-heredoc'],
  ])('fails closed without a partial command for %s', (source, ruleId) => {
    expectAmbiguity(source, ruleId);
  });

  it.each([
    ['if true; then rm -rf /tmp/example; fi', 'parser.ambiguity.unsupported-control-flow'],
    ['f(){ rm -rf /tmp/example; }; f', 'parser.ambiguity.unsupported-function'],
    ['eval "rm -rf /tmp/example"', 'parser.ambiguity.unsupported-eval'],
    ['bash script.sh', 'parser.ambiguity.unsupported-shell-dialect'],
    ['python -c "import os; os.system(\'id\')"', 'parser.ambiguity.unsupported-indirect-execution'],
  ])('rejects unsupported indirect execution in %s', (source, ruleId) => {
    expectAmbiguity(source, ruleId);
  });

  it('recursively unwraps option-taking wrapper chains', () => {
    const parsed = parseCommandInput(
      'sudo -u root env FOO=1 sh -c "git status && curl https://example.com"'
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.command.executables.map((item) => item.name)).toEqual([
      'sudo',
      'env',
      'sh',
      'git',
      'curl',
    ]);
  });

  it('recursively unwraps nice before a shell payload', () => {
    const parsed = parseCommandInput('nice -n 5 sh -c "rm -rf /"');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.command.executables.map((item) => item.name)).toEqual(['nice', 'sh', 'rm']);
  });

  it('recursively unwraps timeout after its duration operand', () => {
    const parsed = parseCommandInput('timeout 5 sh -c "rm -rf /"');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.command.executables.map((item) => item.name)).toEqual(['timeout', 'sh', 'rm']);
  });

  it('treats shell negation as a prefix and still finds the executed command', () => {
    const parsed = parseCommandInput('! rm -rf /');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.command.executables.map((item) => item.name)).toEqual(['rm']);
  });

  it.each(['rm -rf /v?r', 'rm -rf /[ev]tc', 'rm -rf /*'])(
    'fails closed for unresolved destructive glob target %s',
    (source) => {
      expectAmbiguity(source, 'parser.ambiguity.unsupported-expansion');
    }
  );

  it.each(['rm -rf /{etc,var}/', 'rm -rf /{etc,var}/lib'])(
    'fails closed for absolute brace expansion with a suffix in %s',
    (source) => {
      expectAmbiguity(source, 'parser.ambiguity.unsupported-expansion');
    }
  );

  it.each([
    ['sh', ['-c', 'git status && curl https://example.com'], ['sh', 'git', 'curl']],
    ['bash', ['-c', 'printf ok; ps aux'], ['bash', 'printf', 'ps']],
    ['zsh', ['-c', 'printf ok | sed s/o/a/'], ['zsh', 'printf', 'sed']],
    ['fish', ['-c', 'echo ok; uname -a'], ['fish', 'echo', 'uname']],
    ['cmd.exe', ['/s', '/c', 'echo ok & shutdown /s /t 0'], ['cmd', 'echo', 'shutdown']],
    [
      'powershell.exe',
      ['-NoProfile', '-Command', 'Get-Process; shutdown /s /t 0'],
      ['powershell', 'get-process', 'shutdown'],
    ],
  ])('parses the exact structured wrapper payload for %s', (command, args, executables) => {
    const parsed = parseCommandInput({ command, args });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.command.argv).toEqual([command, ...args]);
    expect(parsed.command.executables.map((item) => item.name)).toEqual(executables);
  });

  it.each([
    [
      { command: 'powershell', args: ['-EncodedCommand', 'UwBoAHUAdABkAG8AdwBuAA=='] },
      'parser.ambiguity.unsupported-encoded-command',
    ],
    [
      { command: 'cmd', args: ['/k', 'shutdown /s /t 0'] },
      'parser.ambiguity.unsupported-shell-dialect',
    ],
    [{ command: 'bash', args: ['script.sh'] }, 'parser.ambiguity.unsupported-shell-dialect'],
  ])('rejects unsupported structured wrapper dialects without joining argv', (input, ruleId) => {
    const parsed = parseCommandInput(input);
    expect(parsed).toMatchObject({ ok: false, ruleId });
    expect(parsed).not.toHaveProperty('command');
  });

  it.each([
    ['parser.limit.length', 'echo 12345', { maxLength: 5 }],
    ['parser.limit.tokens', 'echo one two', { maxTokens: 2 }],
    ['parser.limit.segments', 'a;b;c', { maxSegments: 2 }],
  ])('returns %s without a partial command', (ruleId, source, limits) => {
    const parsed = parseCommandInput(source, limits);
    expect(parsed).toMatchObject({ ok: false, ruleId });
    expect(parsed).not.toHaveProperty('command');
  });
});
