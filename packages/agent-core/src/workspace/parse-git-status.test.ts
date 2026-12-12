import { describe, it, expect } from 'vitest';
import { parseGitStatus } from './parse-git-status';

describe('parse-git-status', () => {
  it('parses a clean repo tracking an upstream', () => {
    const out = [
      '# branch.oid abc123',
      '# branch.head main',
      '# branch.upstream origin/main',
      '# branch.ab +0 -0',
    ].join('\n');
    const s = parseGitStatus(out);
    expect(s.branch).toBe('main');
    expect(s.upstream).toBe('origin/main');
    expect(s.ahead).toBe(0);
    expect(s.behind).toBe(0);
    expect(s.isDirty).toBe(false);
  });

  it('counts changed and untracked entries as dirty', () => {
    const out = [
      '# branch.head feature',
      '# branch.ab +2 -1',
      '1 M. N... 100644 100644 100644 aaa bbb src/a.ts',
      '2 R. N... 100644 100644 100644 ccc ddd R100 src/new.ts\tsrc/old.ts',
      'u UU N... 100644 100644 100644 100644 eee fff ggg src/conflict.ts',
      '? src/untracked.ts',
      '? notes.md',
    ].join('\n');
    const s = parseGitStatus(out);
    expect(s.branch).toBe('feature');
    expect(s.ahead).toBe(2);
    expect(s.behind).toBe(1);
    expect(s.changed).toBe(3); // 1 + 2 + u
    expect(s.untracked).toBe(2);
    expect(s.isDirty).toBe(true);
  });

  it('treats a detached HEAD as no branch', () => {
    const s = parseGitStatus('# branch.head (detached)\n# branch.oid deadbeef');
    expect(s.branch).toBeUndefined();
    expect(s.isDirty).toBe(false);
  });

  it('handles no upstream (no branch.ab line)', () => {
    const s = parseGitStatus('# branch.head solo');
    expect(s.branch).toBe('solo');
    expect(s.upstream).toBeUndefined();
    expect(s.ahead).toBe(0);
    expect(s.behind).toBe(0);
  });

  it('is robust to CRLF line endings and blank lines', () => {
    const out = '# branch.head main\r\n\r\n? a.txt\r\n';
    const s = parseGitStatus(out);
    expect(s.branch).toBe('main');
    expect(s.untracked).toBe(1);
    expect(s.isDirty).toBe(true);
  });

  it('returns a safe empty result for empty output', () => {
    const s = parseGitStatus('');
    expect(s.branch).toBeUndefined();
    expect(s.changed).toBe(0);
    expect(s.untracked).toBe(0);
    expect(s.isDirty).toBe(false);
  });
});
