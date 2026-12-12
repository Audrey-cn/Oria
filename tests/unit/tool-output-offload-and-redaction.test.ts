import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EMPTY_OUTPUT_MESSAGE,
  formatOrOffloadToolOutput,
  formatToolOutput,
} from '@electron/modules/tool-registry/tool-ergonomics';

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'oria-offload-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function oversized(): string {
  return `HEAD-${'x'.repeat(20000)}-TAIL`;
}

describe('formatOrOffloadToolOutput', () => {
  it('keeps normal-sized output inline and writes nothing', () => {
    const dir = makeDir();
    expect(formatOrOffloadToolOutput('hello world', { stepId: 'small', offloadDir: dir })).toBe(
      'hello world'
    );
    expect(existsSync(join(dir, 'small.txt'))).toBe(false);
  });

  it('keeps output at exactly maxChars inline', () => {
    const dir = makeDir();
    const raw = 'y'.repeat(16000);
    expect(formatOrOffloadToolOutput(raw, { stepId: 'edge', offloadDir: dir })).toBe(raw);
    expect(existsSync(join(dir, 'edge.txt'))).toBe(false);
  });

  it('replaces empty output with the explicit success message', () => {
    const dir = makeDir();
    expect(formatOrOffloadToolOutput('  \n\t ', { stepId: 'empty', offloadDir: dir })).toBe(
      EMPTY_OUTPUT_MESSAGE
    );
    expect(existsSync(join(dir, 'empty.txt'))).toBe(false);
  });

  it('offloads oversized output with 0600 permissions and a bounded head+tail preview', () => {
    const dir = makeDir();
    const raw = oversized();
    const filePath = join(dir, 'step-42.txt');

    const out = formatOrOffloadToolOutput(raw, { stepId: 'step-42', offloadDir: dir });

    expect(out).toContain(`Full output (${raw.length} chars) saved to: ${filePath}`);
    expect(out).toContain('HEAD-');
    expect(out.endsWith('-TAIL')).toBe(true);
    expect(out).toContain('characters omitted');
    expect(out.length).toBeLessThan(raw.length);

    expect(readFileSync(filePath, 'utf8')).toBe(raw);
    expect(statSync(filePath).mode & 0o777).toBe(0o600);
  });

  it('honours a custom maxChars threshold for both offload and preview size', () => {
    const dir = makeDir();
    const raw = `A${'z'.repeat(500)}B`;
    const out = formatOrOffloadToolOutput(raw, {
      maxChars: 100,
      stepId: 'custom',
      offloadDir: dir,
    });

    expect(out).toContain(`saved to: ${join(dir, 'custom.txt')}`);
    expect(out.length).toBeLessThan(raw.length);
    expect(readFileSync(join(dir, 'custom.txt'), 'utf8')).toBe(raw);
  });

  it('sanitizes step ids so they cannot escape the offload directory', () => {
    const dir = makeDir();
    const out = formatOrOffloadToolOutput(oversized(), {
      stepId: '../../etc/passwd',
      offloadDir: dir,
    });

    const expected = join(dir, '.._.._etc_passwd.txt');
    expect(out).toContain(`saved to: ${expected}`);
    expect(existsSync(expected)).toBe(true);
  });

  it('degrades to pure truncation when the disk write fails', () => {
    const dir = makeDir();
    const blocker = join(dir, 'not-a-directory');
    writeFileSync(blocker, 'occupied');
    const raw = oversized();

    const out = formatOrOffloadToolOutput(raw, { stepId: 'blocked', offloadDir: blocker });

    expect(out).toBe(formatToolOutput(raw));
    expect(out).toContain('characters omitted');
  });

  it('falls back to os.tmpdir()/oria-step-outputs when no directory is given', () => {
    const stepId = `oria-default-${process.pid}-${Date.now()}`;
    const out = formatOrOffloadToolOutput(oversized(), { stepId });
    const expected = join(tmpdir(), 'oria-step-outputs', `${stepId}.txt`);

    expect(out).toContain(`saved to: ${expected}`);
    try {
      expect(readFileSync(expected, 'utf8')).toContain('HEAD-');
    } finally {
      rmSync(expected, { force: true });
    }
  });
});
