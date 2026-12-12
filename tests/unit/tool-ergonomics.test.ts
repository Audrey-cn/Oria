import { describe, it, expect } from 'vitest';
import {
  formatToolOutput,
  verifyEditedContent,
  applyToolErgonomics,
  EMPTY_OUTPUT_MESSAGE,
  DEFAULT_ERGONOMICS,
} from '@electron/modules/tool-registry/tool-ergonomics';

describe('formatToolOutput', () => {
  it('replaces empty/whitespace output with an explicit success message', () => {
    expect(formatToolOutput('')).toBe(EMPTY_OUTPUT_MESSAGE);
    expect(formatToolOutput('   \n\t ')).toBe(EMPTY_OUTPUT_MESSAGE);
    expect(formatToolOutput(undefined as unknown as string)).toBe(EMPTY_OUTPUT_MESSAGE);
  });

  it('passes through normal-sized output unchanged', () => {
    expect(formatToolOutput('hello world')).toBe('hello world');
  });

  it('truncates oversized output keeping head and tail with an omission marker', () => {
    const opts = { maxChars: 1000, headChars: 300, tailChars: 200 };
    const raw = 'H'.repeat(1000) + 'T'.repeat(1000); // 2000 chars > 1000
    const out = formatToolOutput(raw, opts);
    expect(out.startsWith('H'.repeat(300))).toBe(true);
    expect(out.endsWith('T'.repeat(200))).toBe(true);
    expect(out).toContain('characters omitted');
    expect(out).toContain(`${2000 - 300 - 200} characters omitted`);
    expect(out.length).toBeLessThan(raw.length);
  });

  it('does not truncate when head+tail would not actually shrink it', () => {
    const opts = { maxChars: 5, headChars: 10, tailChars: 10 };
    const raw = 'abcdefgh'; // > maxChars but omitted <= 0
    expect(formatToolOutput(raw, opts)).toBe(raw);
  });

  it('uses generous defaults that leave typical outputs intact', () => {
    const raw = 'x'.repeat(DEFAULT_ERGONOMICS.maxChars);
    expect(formatToolOutput(raw)).toBe(raw);
  });

  it('formats structured file-read results without object stringification leaks', () => {
    const out = formatToolOutput([
      { path: '/tmp/package.json', content: '{"name":"demo"}' },
      { filePath: '/tmp/README.md', text: '# Demo' },
    ]);

    expect(out).toContain('/tmp/package.json');
    expect(out).toContain('{"name":"demo"}');
    expect(out).toContain('/tmp/README.md');
    expect(out).toContain('# Demo');
    expect(out).not.toContain('[object Object]');
  });

  it('formats structured command results for model-readable terminal output', () => {
    const out = formatToolOutput([
      { command: 'echo hello world', stdout: 'hello world\n', stderr: '', exitCode: 0 },
    ]);

    expect(out).toContain('$ echo hello world');
    expect(out).toContain('hello world');
    expect(out).toContain('exit code: 0');
    expect(out).not.toContain('[object Object]');
  });

  it('formats nested search results instead of collapsing matches to object strings', () => {
    const out = formatToolOutput([
      {
        query: 'applyToolErgonomics',
        matches: [{ path: 'tool-builder.ts', line: 130, text: 'return applyToolErgonomics(...)' }],
      },
    ]);

    expect(out).toContain('applyToolErgonomics');
    expect(out).toContain('tool-builder.ts');
    expect(out).toContain('line: 130');
    expect(out).not.toContain('[object Object]');
  });
});

describe('verifyEditedContent', () => {
  it('returns null for valid JSON', () => {
    expect(verifyEditedContent('config.json', '{"a":1,"b":[2,3]}')).toBeNull();
  });

  it('flags invalid JSON with the path and a reason', () => {
    const note = verifyEditedContent('pkg.json', '{"a":1,}');
    expect(note).toContain('pkg.json');
    expect(note).toContain('not valid JSON');
  });

  it('ignores non-JSON files (no false positives on code with regex/templates)', () => {
    expect(verifyEditedContent('a.ts', 'const re = /^\\}/; const t = `${ {x:1} }`;')).toBeNull();
    expect(verifyEditedContent('a.js', 'function f(){ return [ }')).toBeNull();
    expect(verifyEditedContent('README.md', '# title {')).toBeNull();
  });

  it('skips empty/placeholder JSON files', () => {
    expect(verifyEditedContent('empty.json', '')).toBeNull();
    expect(verifyEditedContent('empty.json', '   ')).toBeNull();
  });

  it('matches extensions case-insensitively', () => {
    expect(verifyEditedContent('Data.JSON', 'not json')).not.toBeNull();
  });
});

describe('applyToolErgonomics', () => {
  it('appends a verification note for a bad-JSON edit', () => {
    const out = applyToolErgonomics(
      'editor',
      { path: 'tsconfig.json', new_text: '{bad}' },
      'File updated.'
    );
    expect(out).toContain('File updated.');
    expect(out).toContain('not valid JSON');
  });

  it('does not append a note for a valid-JSON edit', () => {
    const out = applyToolErgonomics(
      'editor',
      { path: 'tsconfig.json', new_text: '{"ok":true}' },
      'File updated.'
    );
    expect(out).toBe('File updated.');
  });

  it('reads the content from alternate keys (content/file_text)', () => {
    expect(applyToolErgonomics('write', { file_path: 'a.json', content: '{x}' }, 'ok')).toContain(
      'not valid JSON'
    );
  });

  it('skips verification when the tool output already reports a failure', () => {
    const out = applyToolErgonomics(
      'editor',
      { path: 'a.json', new_text: '{bad}' },
      'Error: file not found'
    );
    expect(out).toBe('Error: file not found');
  });

  it('still formats empty output even for edit tools', () => {
    expect(applyToolErgonomics('editor', { path: 'a.ts', new_text: 'x' }, '')).toBe(
      EMPTY_OUTPUT_MESSAGE
    );
  });

  it('handles non-edit tools and non-object input gracefully', () => {
    expect(applyToolErgonomics('read_files', { path: 'a.json' }, 'contents')).toBe('contents');
    expect(applyToolErgonomics('run_commands', null, 'output')).toBe('output');
  });
});
