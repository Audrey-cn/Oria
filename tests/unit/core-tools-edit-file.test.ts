import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import type { AgentToolContext } from '@oria/agent-core';
import { buildEditFileTool } from '../../electron/modules/tool-registry/core-tools/edit-file';

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oria-edit-file-'));
  tempDirs.push(dir);
  return dir;
}

function toolContext(cwd: string): AgentToolContext {
  return {
    cwd,
    sessionId: 'test-session',
    conversationId: 'test-conv',
    runId: 'test-run',
    agentId: 'test-agent',
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('edit_file atomic anchor-match core tool', () => {
  it('applies a single exact replacement and reports changeTracker diff', async () => {
    const cwd = await makeWorkspace();
    const file = path.join(cwd, 'hello.ts');
    await writeFile(file, 'export const greeting = "hello";\nexport const count = 1;\n', 'utf8');

    const capture = vi.fn(async () => ({ rootPath: cwd, files: new Map() }) as never);
    const diff = vi.fn(async () => ({ added: [], modified: ['hello.ts'], deleted: [] }) as never);
    const tool = buildEditFileTool(cwd, { changeTracker: { capture, diff } });

    const res = (await tool.execute(
      {
        path: 'hello.ts',
        target: 'export const greeting = "hello";',
        replacement: 'export const greeting = "oria";',
      },
      toolContext(cwd)
    )) as Record<string, unknown>;

    expect(res.success).toBe(true);
    expect(res.appliedEdits).toBe(1);
    expect(res.replacements).toBe(1);
    expect(res.linesChanged).toBe(1);
    expect(capture).toHaveBeenCalledWith(cwd);
    expect(diff).toHaveBeenCalledTimes(1);
    expect(await readFile(file, 'utf8')).toBe(
      'export const greeting = "oria";\nexport const count = 1;\n'
    );
  });

  it('applies multiple non-overlapping edits atomically in one call', async () => {
    const cwd = await makeWorkspace();
    const file = path.join(cwd, 'multi.ts');
    await writeFile(file, 'const a = 1;\nconst b = 2;\nconst c = 3;\n', 'utf8');

    const tool = buildEditFileTool(cwd);
    const res = (await tool.execute(
      {
        path: 'multi.ts',
        edits: [
          { target: 'const a = 1;', replacement: 'const a = 10;' },
          { target: 'const c = 3;', replacement: 'const c = 30;' },
        ],
      },
      toolContext(cwd)
    )) as Record<string, unknown>;

    expect(res.success).toBe(true);
    expect(res.appliedEdits).toBe(2);
    expect(res.replacements).toBe(2);
    expect(await readFile(file, 'utf8')).toBe('const a = 10;\nconst b = 2;\nconst c = 30;\n');
  });

  it('rolls back completely (writes nothing) when one edit in a batch fails or overlaps', async () => {
    const cwd = await makeWorkspace();
    const file = path.join(cwd, 'atomic.ts');
    const original = 'function run() {\n  const alpha = 1;\n  const beta = 2;\n}\n';
    await writeFile(file, original, 'utf8');

    const tool = buildEditFileTool(cwd);

    // Case 1: second edit does not match -> first edit must NOT be written
    const missingRes = (await tool.execute(
      {
        path: 'atomic.ts',
        edits: [
          { target: 'const alpha = 1;', replacement: 'const alpha = 99;' },
          { target: 'const gamma = 3;', replacement: 'const gamma = 4;' },
        ],
      },
      toolContext(cwd)
    )) as Record<string, unknown>;
    expect(missingRes.success).toBe(false);
    expect(await readFile(file, 'utf8')).toBe(original);

    // Case 2: overlapping edits -> nothing written
    const overlapRes = (await tool.execute(
      {
        path: 'atomic.ts',
        edits: [
          { target: 'const alpha = 1;\n  const beta', replacement: 'const x = 1;' },
          { target: 'const beta = 2;', replacement: 'const y = 2;' },
        ],
      },
      toolContext(cwd)
    )) as Record<string, unknown>;
    expect(overlapRes.success).toBe(false);
    expect(String(overlapRes.error)).toContain('overlap');
    expect(await readFile(file, 'utf8')).toBe(original);
  });

  it('guards against ambiguous multi-matches by default and supports replaceAll: true', async () => {
    const cwd = await makeWorkspace();
    const file = path.join(cwd, 'dup.ts');
    await writeFile(file, 'const x = "old";\nconst y = "keep";\nconst z = "old";\n', 'utf8');

    const tool = buildEditFileTool(cwd);

    const ambiguous = (await tool.execute(
      { path: 'dup.ts', target: '"old"', replacement: '"new"' },
      toolContext(cwd)
    )) as Record<string, unknown>;
    expect(ambiguous.success).toBe(false);
    expect(String(ambiguous.error)).toContain('matched 2 times (lines 1, 3)');

    const replacedAll = (await tool.execute(
      { path: 'dup.ts', target: '"old"', replacement: '"new"', replaceAll: true },
      toolContext(cwd)
    )) as Record<string, unknown>;
    expect(replacedAll.success).toBe(true);
    expect(replacedAll.replacements).toBe(2);
    expect(await readFile(file, 'utf8')).toBe(
      'const x = "new";\nconst y = "keep";\nconst z = "new";\n'
    );
  });

  it('preserves CRLF line endings and supports deletion via empty replacement', async () => {
    const cwd = await makeWorkspace();
    const file = path.join(cwd, 'crlf.txt');
    await writeFile(file, 'line1\r\nDEBUG_LINE\r\nline3\r\n', 'utf8');

    const tool = buildEditFileTool(cwd);
    const res = (await tool.execute(
      { path: 'crlf.txt', target: 'DEBUG_LINE\n', replacement: '' },
      toolContext(cwd)
    )) as Record<string, unknown>;

    expect(res.success).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('line1\r\nline3\r\n');
  });

  it('auto-heals unique trimmed-line indentation mismatch and returns a diagnostic hint when ambiguous', async () => {
    const cwd = await makeWorkspace();
    const file = path.join(cwd, 'indent.ts');
    await writeFile(file, 'function f() {\n    return 42;\n}\n', 'utf8');

    const tool = buildEditFileTool(cwd);
    const healed = (await tool.execute(
      {
        path: 'indent.ts',
        target: 'function f() {\n  return 42;\n}',
        replacement: 'function f() {\n  return 99;\n}',
      },
      toolContext(cwd)
    )) as Record<string, unknown>;

    expect(healed.success).toBe(true);
    expect(String(healed.note)).toContain('healed whitespace mismatch');
    expect(await readFile(file, 'utf8')).toContain('return 99;');

    await writeFile(
      file,
      'function f() {\n    return 42;\n}\n\nfunction f() {\n    return 42;\n}\n',
      'utf8'
    );
    const ambiguous = (await tool.execute(
      {
        path: 'indent.ts',
        target: 'function f() {\n  return 42;\n}',
        replacement: 'function f() {\n  return 99;\n}',
      },
      toolContext(cwd)
    )) as Record<string, unknown>;

    expect(ambiguous.success).toBe(false);
    expect(String(ambiguous.error)).toContain('Hint: trimmed lines match around line 1');
  });

  it('rejects path traversal outside the workspace', async () => {
    const cwd = await makeWorkspace();
    const tool = buildEditFileTool(cwd);

    const res = (await tool.execute(
      { path: '../../etc/passwd', target: 'root', replacement: 'nope' },
      toolContext(cwd)
    )) as Record<string, unknown>;

    expect(res.success).toBe(false);
    expect(String(res.error)).toMatch(/outside|workspace|escapes/i);
  });
});
