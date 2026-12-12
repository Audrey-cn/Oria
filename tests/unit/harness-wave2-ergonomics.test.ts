import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import type { AgentToolContext, CoreModelMessage, ModelClient } from '@oria/agent-core';
import { ModelSummarizer } from '../../electron/core/adapters/model-summarizer';
import { buildEditFileTool } from '../../electron/modules/tool-registry/core-tools/edit-file';
import { buildReadFilesTool } from '../../electron/modules/tool-registry/core-tools/read-files';

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oria-harness-wave2-'));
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

function fakeModel(chunks: string[]): ModelClient {
  return {
    async *stream() {
      for (const text of chunks) yield { type: 'text_delta' as const, text };
      yield { type: 'completed' as const, stopReason: 'stop' as const };
    },
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('read_files byteOffset continuation', () => {
  it('continues a >48KB file at nextByteOffset without losing the middle', async () => {
    const cwd = await makeWorkspace();
    const content = Array.from({ length: 1_200 }, (_, i) => `line ${i}: ${'x'.repeat(49)}`).join(
      '\n'
    );
    expect(Buffer.byteLength(content, 'utf8')).toBeGreaterThan(50_000);
    await writeFile(path.join(cwd, 'big.txt'), content, 'utf8');

    const tool = buildReadFilesTool(cwd);
    const first = (await tool.execute({ files: [{ path: 'big.txt' }] }, toolContext(cwd))) as Array<
      Record<string, unknown>
    >;

    expect(first[0].success).toBe(true);
    const firstText = String(first[0].result);
    const footerMatch = /nextByteOffset=(\d+)\]/.exec(firstText);
    expect(footerMatch).not.toBeNull();
    const nextByteOffset = Number(footerMatch![1]);
    const visible = firstText.slice(0, firstText.lastIndexOf('\n[read_files output truncated'));
    expect(visible).toBe(content.slice(0, nextByteOffset));

    const second = (await tool.execute(
      { files: [{ path: 'big.txt', byteOffset: nextByteOffset }] },
      toolContext(cwd)
    )) as Array<Record<string, unknown>>;

    expect(second[0].success).toBe(true);
    expect(String(second[0].result)).toBe(content.slice(nextByteOffset));
    expect(visible + String(second[0].result)).toBe(content);
  });

  it('keeps start_line/end_line behavior when byteOffset is omitted', async () => {
    const cwd = await makeWorkspace();
    await writeFile(path.join(cwd, 'lines.txt'), 'one\ntwo\nthree\nfour\n', 'utf8');
    const tool = buildReadFilesTool(cwd);
    const res = (await tool.execute(
      { files: [{ path: 'lines.txt', start_line: 2, end_line: 3 }] },
      toolContext(cwd)
    )) as Array<Record<string, unknown>>;
    expect(res[0]).toMatchObject({ success: true, result: 'two\nthree' });
  });
});

describe('edit_file safe whitespace auto-heal', () => {
  it('heals a unique indentation-only mismatch and preserves CRLF endings', async () => {
    const cwd = await makeWorkspace();
    const file = path.join(cwd, 'heal.ts');
    await writeFile(
      file,
      'function run() {\r\n    const alpha = 1;\r\n    const beta = 2;\r\n}\r\n',
      'utf8'
    );

    const tool = buildEditFileTool(cwd);
    const res = (await tool.execute(
      {
        path: 'heal.ts',
        target: 'const alpha = 1;\nconst beta = 2;',
        replacement: '    const alpha = 10;\n    const beta = 20;',
      },
      toolContext(cwd)
    )) as Record<string, unknown>;

    expect(res.success).toBe(true);
    expect(String(res.note)).toContain('healed whitespace mismatch');
    expect(await readFile(file, 'utf8')).toBe(
      'function run() {\r\n    const alpha = 10;\r\n    const beta = 20;\r\n}\r\n'
    );
  });

  it('refuses to heal when the trimmed target matches multiple blocks', async () => {
    const cwd = await makeWorkspace();
    const file = path.join(cwd, 'ambiguous.ts');
    const original = [
      'function a() {',
      '    const alpha = 1;',
      '    const beta = 2;',
      '}',
      'function b() {',
      '        const alpha = 1;',
      '        const beta = 2;',
      '}',
      '',
    ].join('\n');
    await writeFile(file, original, 'utf8');

    const tool = buildEditFileTool(cwd);
    const res = (await tool.execute(
      {
        path: 'ambiguous.ts',
        target: 'const alpha = 1;\nconst beta = 2;',
        replacement: 'const alpha = 99;\nconst beta = 99;',
      },
      toolContext(cwd)
    )) as Record<string, unknown>;

    expect(res.success).toBe(false);
    expect(String(res.error)).toContain('target text not found');
    expect(await readFile(file, 'utf8')).toBe(original);
  });

  it('keeps strict error behavior for trivial single-token targets', async () => {
    const cwd = await makeWorkspace();
    const file = path.join(cwd, 'trivial.ts');
    await writeFile(file, '    const x = 1;\n', 'utf8');
    const tool = buildEditFileTool(cwd);
    const res = (await tool.execute(
      { path: 'trivial.ts', target: '\tconst x = 1;', replacement: 'const x = 2;' },
      toolContext(cwd)
    )) as Record<string, unknown>;
    expect(res.success).toBe(false);
  });
});

describe('model-summarizer structured 4-slot compaction summary', () => {
  const headings = [
    '## Active Tasks',
    '## Modified Files',
    '## Unresolved Errors',
    '## Constraints & Decisions',
  ];

  it('appends missing structured sections to model output', async () => {
    const summarizer = new ModelSummarizer(fakeModel(['We discussed the parser and fixed it.']));
    const summary = await summarizer.summarize([{ role: 'user', text: 'fix the parser' }]);
    for (const heading of headings) expect(summary).toContain(heading);
  });

  it('deterministically formats all four slots when the model returns nothing', async () => {
    const messages: CoreModelMessage[] = [
      { role: 'user', text: 'refactor the parser' },
      {
        role: 'assistant',
        toolCalls: [{ toolCallId: '1', toolName: 'edit_file', input: { path: 'src/parser.ts' } }],
      },
      {
        role: 'tool',
        toolResults: [{ toolCallId: '1', toolName: 'edit_file', output: 'failed', isError: true }],
      },
    ];
    const summary = await new ModelSummarizer(fakeModel([])).summarize(messages);
    for (const heading of headings) expect(summary).toContain(heading);
    expect(summary).toContain('src/parser.ts');
    expect(summary).toContain('edit_file');
    expect(summary).toContain('refactor the parser');
  });

  it.each(['max_tokens', 'aborted', 'error', 'tool_calls', undefined] as const)(
    'uses the source fallback if the summary did not finish normally (%s)',
    async (stopReason) => {
      const model: ModelClient = {
        async *stream() {
          yield { type: 'text_delta', text: 'Unfinished draft' };
          if (stopReason) yield { type: 'completed', stopReason };
        },
      };
      const summary = await new ModelSummarizer(model).summarize([
        { role: 'user', text: 'keep the source' },
      ]);
      expect(summary).toContain('keep the source');
      expect(summary).not.toContain('Unfinished draft');
    }
  );
  it('keeps already-structured model output unchanged', async () => {
    const structured = [
      '## Active Tasks',
      '- ship it',
      '## Modified Files',
      '- src/a.ts',
      '## Unresolved Errors',
      '- (none captured)',
      '## Constraints & Decisions',
      '- stay on master',
    ].join('\n');
    const summary = await new ModelSummarizer(fakeModel([structured])).summarize([]);
    expect(summary).toBe(structured);
  });
});
