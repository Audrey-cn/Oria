import { mkdtemp, readFile, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildNewCcCoreTools } from '@electron/modules/tool-registry/core-tools';
import {
  RESTRICTED_NODE_STDIN_COMMAND,
  issueTrustedCommandStdin,
  withTrustedCommandStdin,
} from '@electron/modules/command-executor';
import {
  createAuthorizedExecutionAuthority,
  permissionRequestFingerprint,
  withAuthorizedExecution,
} from '@electron/modules/execution-policy';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function toolContext(signal = new AbortController().signal) {
  return { agentId: 'core-tools-test', iteration: 0, signal };
}

async function workspace() {
  const root = await mkdtemp(path.join(tmpdir(), 'newcc-core-tools-'));
  roots.push(root);
  return root;
}

function toolMap(root: string, options: Parameters<typeof buildNewCcCoreTools>[1] = {}) {
  return new Map(buildNewCcCoreTools(root, options).map((tool) => [tool.name, tool]));
}

describe('New CC-owned core tools', () => {
  it('exposes the stable native tool names and input schemas', async () => {
    const root = await workspace();
    const tools = toolMap(root);

    expect([...tools.keys()]).toEqual([
      'read_files',
      'search_codebase',
      'search_web',
      'fetch_web_content',
      'search_github_repositories',
      'validate_research_evidence',
      'run_commands',
      'edit_file',
      'apply_patch',
    ]);
    for (const tool of tools.values()) {
      expect(tool.inputSchema).toMatchObject({ type: 'object' });
    }
  });

  it('fetches public web content without launching a browser and extracts readable text', async () => {
    const root = await workspace();
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          '<html><head><title>Hermes Agent</title><script>ignore()</script></head><body><h1>Hermes Agent</h1><p>Open source agent.</p></body></html>',
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
        )
    );
    const fetchWeb = toolMap(root, {
      fetchImpl,
      dnsLookup: async () => [{ address: '140.82.112.4' }],
    }).get('fetch_web_content')!;

    const result = await fetchWeb.execute(
      { url: 'https://github.com/example/hermes-agent' },
      toolContext()
    );

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://github.com/example/hermes-agent',
      expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal) })
    );
    expect(result).toMatchObject({
      success: true,
      status: 200,
      content: expect.stringContaining('Hermes Agent'),
    });
    expect(JSON.stringify(result)).not.toContain('ignore()');
  });

  it('discovers public web sources without treating search snippets as fetched evidence', async () => {
    const root = await workspace();
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          [
            '<div class="result">',
            '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Freview&amp;rut=abc">Independent &amp; Practical Review</a>',
            '<a class="result__snippet">A hands-on review of the project.</a>',
            '</div>',
          ].join(''),
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
        )
    );
    const searchWeb = toolMap(root, {
      fetchImpl,
      dnsLookup: async () => [{ address: '52.142.124.215' }],
    }).get('search_web')!;

    const result = await searchWeb.execute(
      { query: 'Hermes Agent review', limit: 5 },
      toolContext()
    );

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://html.duckduckgo.com/html/?q=Hermes+Agent+review',
      expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal) })
    );
    expect(result).toMatchObject({
      success: true,
      query: 'Hermes Agent review',
      evidencePolicy: expect.stringContaining('discovery'),
      results: [
        {
          title: 'Independent & Practical Review',
          url: 'https://example.com/review',
          snippet: 'A hands-on review of the project.',
        },
      ],
    });
  });

  it('blocks private network web fetches before making a request', async () => {
    const root = await workspace();
    const fetchImpl = vi.fn();
    const fetchWeb = toolMap(root, { fetchImpl }).get('fetch_web_content')!;

    const result = await fetchWeb.execute({ url: 'http://127.0.0.1:3000/private' }, toolContext());

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: false, error: expect.stringContaining('Local') });
  });

  it('searches GitHub repositories through the REST API and returns concise matches', async () => {
    const root = await workspace();
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            total_count: 1,
            items: [
              {
                full_name: 'NousResearch/hermes-agent',
                html_url: 'https://github.com/NousResearch/hermes-agent',
                description: 'The open source agent.',
                stargazers_count: 1234,
                language: 'Python',
                updated_at: '2026-08-01T00:00:00Z',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const searchGithub = toolMap(root, {
      fetchImpl,
      dnsLookup: async () => [{ address: '140.82.112.6' }],
    }).get('search_github_repositories')!;

    const result = await searchGithub.execute({ query: 'Hermes Agent', limit: 5 }, toolContext());

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.github.com/search/repositories?q=Hermes+Agent&per_page=5',
      expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal) })
    );
    expect(result).toEqual({
      success: true,
      query: 'Hermes Agent',
      totalCount: 1,
      items: [
        expect.objectContaining({
          fullName: 'NousResearch/hermes-agent',
          url: 'https://github.com/NousResearch/hermes-agent',
          stars: 1234,
        }),
      ],
    });
  });

  it('refuses direct evidence validation without a run-local host receipt ledger', async () => {
    const root = await workspace();
    const validate = toolMap(root).get('validate_research_evidence')!;

    const result = await validate.execute(
      {
        taskType: 'evaluation',
        claims: [
          {
            claim: 'The project caused a privacy leak and the community strongly rejected it.',
            kind: 'inference',
            sources: [
              {
                url: 'https://accuser.example/report',
                sourceType: 'interested_party',
                independenceGroup: 'accuser',
              },
            ],
          },
        ],
      },
      toolContext()
    );

    expect(result).toMatchObject({ ready: false, receiptProvenance: 'unavailable' });
    expect(JSON.stringify(result)).toContain('host-owned');
  });

  it('publishes a sourceId-based validator schema instead of accepting model-supplied URLs', async () => {
    const root = await workspace();
    const validate = toolMap(root).get('validate_research_evidence')!;
    const schema = validate.inputSchema as {
      properties?: {
        claims?: { items?: { properties?: { sources?: { items?: { properties?: object } } } } };
      };
    };
    const sourceProperties =
      schema.properties?.claims?.items?.properties?.sources?.items?.properties;

    expect(sourceProperties).toHaveProperty('sourceId');
    expect(sourceProperties).not.toHaveProperty('url');
  });

  it('reads compatible path inputs and inclusive line ranges', async () => {
    const root = await workspace();
    await writeFile(path.join(root, 'sample.ts'), 'one\ntwo\nthree\n', 'utf8');
    const read = toolMap(root).get('read_files')!;

    const result = await read.execute(
      { files: [{ path: 'sample.ts', start_line: 2, end_line: 3 }] },
      toolContext()
    );

    expect(result).toEqual([
      expect.objectContaining({ query: 'sample.ts:2-3', result: 'two\nthree', success: true }),
    ]);
  });

  it('rejects file reads that escape the workspace', async () => {
    const root = await workspace();
    const read = toolMap(root).get('read_files')!;

    const result = await read.execute({ path: '../outside.txt' }, toolContext());

    expect(result).toEqual([
      expect.objectContaining({ success: false, error: expect.stringContaining('outside') }),
    ]);
  });

  it('searches regex matches with relative paths and rejects malformed regex', async () => {
    const root = await workspace();
    await writeFile(path.join(root, 'sample.ts'), 'const ownedCore = true;\n', 'utf8');
    const search = toolMap(root).get('search_codebase')!;

    const found = await search.execute({ queries: ['ownedCore'] }, toolContext());
    const malformed = await search.execute({ queries: ['['] }, toolContext());

    expect(found).toEqual([
      expect.objectContaining({ success: true, result: expect.stringContaining('sample.ts:1:') }),
    ]);
    expect(malformed).toEqual([
      expect.objectContaining({ success: false, error: expect.stringContaining('Invalid regex') }),
    ]);
  });

  it('runs commands through the existing Command Executor and preserves results', async () => {
    const root = await workspace();
    const executeCommand = vi.fn(async (command: string, cwd: string) => ({
      id: 'exec-1',
      command,
      cwd,
      status: 'completed' as const,
      exitCode: 0,
      stdout: 'command-ok\n',
      stderr: '',
      startedAt: 1,
      completedAt: 2,
      pid: 123,
    }));
    const run = toolMap(root, {
      commandExecutor: { executeCommand, cancelCommand: vi.fn() },
    }).get('run_commands')!;

    const result = await run.execute({ command: 'printf command-ok' }, toolContext());

    expect(executeCommand).toHaveBeenCalledWith(
      'printf command-ok',
      root,
      undefined,
      expect.any(Object),
      undefined,
      undefined,
      { toolName: 'run_commands', workspaceRoot: root },
      undefined
    );
    expect(result).toEqual([
      expect.objectContaining({
        command: 'printf command-ok',
        stdout: 'command-ok\n',
        exitCode: 0,
      }),
    ]);
  });

  it('passes the main-only trusted stdin handle as the eighth executor argument', async () => {
    const root = await workspace();
    const executeCommand = vi.fn(async (command: string, cwd: string) => ({
      id: 'exec-trusted-stdin',
      command,
      cwd,
      status: 'completed' as const,
      exitCode: 0,
      stdout: 'trusted\n',
      stderr: '',
      startedAt: 1,
      completedAt: 2,
      pid: 123,
    }));
    const run = toolMap(root, {
      commandExecutor: { executeCommand, cancelCommand: vi.fn() },
    }).get('run_commands')!;
    const trustedStdin = issueTrustedCommandStdin(
      RESTRICTED_NODE_STDIN_COMMAND,
      Buffer.from("console.log('trusted')\n")
    );
    const context = withTrustedCommandStdin(toolContext(), trustedStdin);

    await run.execute({ commands: [RESTRICTED_NODE_STDIN_COMMAND] }, context);

    expect(executeCommand).toHaveBeenCalledWith(
      RESTRICTED_NODE_STDIN_COMMAND,
      root,
      undefined,
      expect.any(Object),
      undefined,
      undefined,
      { toolName: 'run_commands', workspaceRoot: root },
      trustedStdin
    );
  });

  it('verifies the complete run_commands request before passing one child receipt per command', async () => {
    const root = await workspace();
    const authority = createAuthorizedExecutionAuthority();
    const input = { commands: ['printf first', 'printf second'] };
    const claims = {
      requestId: 'request-fanout',
      toolCallId: 'call-fanout',
      runId: 'run-fanout',
      normalizedRuleKey: 'shell.execute',
      policyFingerprint: 'policy-v1',
      requestFingerprint: permissionRequestFingerprint('run_commands', input, root),
    };
    const parent = authority.verifier.consume(authority.issuer.issue(claims), claims)!;
    const children = authority.verifier.deriveReceipts(parent, claims, [
      'child-first',
      'child-second',
    ])!;
    const deriveCommandReceipts = vi.fn(() => children);
    const executeCommand = vi.fn(async (command: string, cwd: string) => ({
      id: command,
      command,
      cwd,
      status: 'completed' as const,
      exitCode: 0,
      stdout: command,
      stderr: '',
      startedAt: 1,
      completedAt: 2,
      pid: 1,
    }));
    const run = toolMap(root, {
      commandExecutor: { executeCommand, deriveCommandReceipts, cancelCommand: vi.fn() },
    }).get('run_commands')!;
    const context = withAuthorizedExecution(toolContext(), parent, claims);

    await run.execute(input, context);

    expect(deriveCommandReceipts).toHaveBeenCalledWith(
      parent,
      input,
      ['printf first', 'printf second'],
      root,
      'run_commands',
      claims
    );
    expect(executeCommand.mock.calls.map((call) => call[4])).toEqual(children);
  });

  it('cancels the active command when the tool timeout expires', async () => {
    const root = await workspace();
    const cancelCommand = vi.fn(() => true);
    const executeCommand = vi.fn(
      async (
        _command: string,
        _cwd: string,
        _env: Record<string, string> | undefined,
        callbacks: { onStart?: (event: { executionId: string }) => void }
      ) => {
        callbacks.onStart?.({ executionId: 'exec-timeout' });
        return await new Promise<never>(() => undefined);
      }
    );
    const run = toolMap(root, {
      commandExecutor: { executeCommand, cancelCommand },
      commandTimeoutMs: 10,
      commandTerminationGraceMs: 5,
    }).get('run_commands')!;

    const result = await run.execute({ commands: ['sleep 10'] }, toolContext());

    expect(cancelCommand).toHaveBeenCalledWith('exec-timeout');
    expect(cancelCommand).toHaveBeenCalledTimes(1);
    expect(result).toEqual([
      expect.objectContaining({
        status: 'failed',
        stderr: expect.stringContaining('timed out'),
        executionState: 'termination_unconfirmed',
      }),
    ]);
  });

  it('waits for the execution to close after timeout cancellation before confirming termination', async () => {
    vi.useFakeTimers();
    const root = await workspace();
    const cancelCommand = vi.fn(() => true);
    let closeExecution!: (execution: {
      id: string;
      command: string;
      cwd: string;
      status: 'cancelled';
      exitCode: null;
      stdout: string;
      stderr: string;
      startedAt: number;
      completedAt: number;
      pid: number;
    }) => void;
    const executeCommand = vi.fn(
      async (
        command: string,
        cwd: string,
        _env: Record<string, string> | undefined,
        callbacks: { onStart?: (event: { executionId: string }) => void }
      ) => {
        callbacks.onStart?.({ executionId: 'exec-close-race' });
        return await new Promise<Parameters<typeof closeExecution>[0]>((resolve) => {
          closeExecution = resolve;
        });
      }
    );
    const run = toolMap(root, {
      commandExecutor: { executeCommand, cancelCommand },
      commandTimeoutMs: 10,
      commandTerminationGraceMs: 50,
    }).get('run_commands')!;
    let settled = false;

    try {
      const pending = run.execute({ commands: ['sleep 10'] }, toolContext()).then((result) => {
        settled = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(11);

      expect(cancelCommand).toHaveBeenCalledWith('exec-close-race');
      expect(settled).toBe(false);

      closeExecution({
        id: 'exec-close-race',
        command: 'sleep 10',
        cwd: root,
        status: 'cancelled',
        exitCode: null,
        stdout: '',
        stderr: '',
        startedAt: 1,
        completedAt: 2,
        pid: 1,
      });
      await expect(pending).resolves.toEqual([
        expect.objectContaining({
          status: 'failed',
          stderr: expect.stringContaining('timed out'),
          executionState: 'confirmed_stopped',
        }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels an execution whose onStart arrives after the timeout', async () => {
    const root = await workspace();
    const cancelCommand = vi.fn(() => true);
    const executeCommand = vi.fn(
      async (
        _command: string,
        _cwd: string,
        _env: Record<string, string> | undefined,
        callbacks: { onStart?: (event: { executionId: string }) => void }
      ) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        callbacks.onStart?.({ executionId: 'exec-late-start' });
        return await new Promise<never>(() => undefined);
      }
    );
    const run = toolMap(root, {
      commandExecutor: { executeCommand, cancelCommand },
      commandTimeoutMs: 5,
      commandTerminationGraceMs: 5,
    }).get('run_commands')!;

    const result = await run.execute({ commands: ['late-start'] }, toolContext());
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(result).toEqual([
      expect.objectContaining({
        status: 'failed',
        stderr: expect.stringContaining('timed out'),
        executionState: 'termination_unconfirmed',
      }),
    ]);
    expect(cancelCommand).toHaveBeenCalledWith('exec-late-start');
  });

  it('honors cancellation before starting a command', async () => {
    const root = await workspace();
    const executeCommand = vi.fn();
    const controller = new AbortController();
    controller.abort();
    const run = toolMap(root, {
      commandExecutor: { executeCommand, cancelCommand: vi.fn() },
    }).get('run_commands')!;

    const result = await run.execute({ commands: ['printf no'] }, toolContext(controller.signal));

    expect(executeCommand).not.toHaveBeenCalled();
    expect(result).toEqual([
      expect.objectContaining({
        status: 'cancelled',
        stderr: expect.stringContaining('cancelled'),
      }),
    ]);
  });

  it('returns promptly and cancels the active execution when aborted', async () => {
    const root = await workspace();
    const controller = new AbortController();
    const cancelCommand = vi.fn(() => true);
    const executeCommand = vi.fn(
      async (
        _command: string,
        _cwd: string,
        _env: Record<string, string> | undefined,
        callbacks: { onStart?: (event: { executionId: string }) => void }
      ) => {
        callbacks.onStart?.({ executionId: 'exec-abort' });
        return await new Promise<never>(() => undefined);
      }
    );
    const run = toolMap(root, {
      commandExecutor: { executeCommand, cancelCommand },
      commandTimeoutMs: 5_000,
      commandTerminationGraceMs: 5,
    }).get('run_commands')!;

    const execution = run.execute({ commands: ['sleep 10'] }, toolContext(controller.signal));
    controller.abort();
    const result = await Promise.race([
      execution,
      new Promise<'still-running'>((resolve) => setTimeout(() => resolve('still-running'), 50)),
    ]);

    expect(result).not.toBe('still-running');
    expect(cancelCommand).toHaveBeenCalledWith('exec-abort');
    expect(result).toEqual([
      expect.objectContaining({
        status: 'cancelled',
        stderr: expect.stringContaining('cancelled'),
        executionState: 'termination_unconfirmed',
      }),
    ]);
  });

  it('waits for command close and reports a confirmed stop after cancellation', async () => {
    const root = await workspace();
    const controller = new AbortController();
    let finish!: (execution: {
      id: string;
      command: string;
      cwd: string;
      status: 'cancelled';
      exitCode: null;
      stdout: string;
      stderr: string;
      startedAt: number;
      completedAt: number;
      pid: number;
    }) => void;
    const executeCommand = vi.fn(
      async (
        command: string,
        cwd: string,
        _env: Record<string, string> | undefined,
        callbacks: { onStart?: (event: { executionId: string }) => void }
      ) => {
        callbacks.onStart?.({ executionId: 'exec-confirmed-stop' });
        return await new Promise<Parameters<typeof finish>[0]>((resolve) => {
          finish = resolve;
        });
      }
    );
    const cancelCommand = vi.fn(() => {
      finish({
        id: 'exec-confirmed-stop',
        command: 'sleep 10',
        cwd: root,
        status: 'cancelled',
        exitCode: null,
        stdout: '',
        stderr: '',
        startedAt: 1,
        completedAt: 2,
        pid: 1,
      });
      return true;
    });
    const run = toolMap(root, {
      commandExecutor: { executeCommand, cancelCommand },
      commandTimeoutMs: 5_000,
      commandTerminationGraceMs: 50,
    }).get('run_commands')!;

    const execution = run.execute({ commands: ['sleep 10'] }, toolContext(controller.signal));
    controller.abort();

    await expect(execution).resolves.toEqual([
      expect.objectContaining({
        status: 'cancelled',
        executionState: 'confirmed_stopped',
      }),
    ]);
    expect(cancelCommand).toHaveBeenCalledWith('exec-confirmed-stop');
    expect(cancelCommand).toHaveBeenCalledTimes(1);
  });

  it('starts independent commands in parallel like the previous adapter', async () => {
    const root = await workspace();
    const resolvers: Array<(value: never) => void> = [];
    const executeCommand = vi.fn(async (_command: string, _cwd: string) => {
      return await new Promise<never>((resolve) => {
        resolvers.push(resolve);
      });
    });
    const run = toolMap(root, {
      commandExecutor: { executeCommand, cancelCommand: vi.fn() },
      commandTimeoutMs: 5_000,
    }).get('run_commands')!;

    const execution = run.execute({ commands: ['first', 'second'] }, toolContext());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(executeCommand).toHaveBeenCalledTimes(2);
    void execution;
  });

  it('middle-truncates oversized command output', async () => {
    const root = await workspace();
    const executeCommand = vi.fn(async (command: string, cwd: string) => ({
      id: 'exec-large',
      command,
      cwd,
      status: 'completed' as const,
      exitCode: 0,
      stdout: `${'a'.repeat(200)}TAIL`,
      stderr: '',
      startedAt: 1,
      completedAt: 2,
      pid: 1,
    }));
    const run = toolMap(root, {
      commandExecutor: { executeCommand, cancelCommand: vi.fn() },
      maxCommandOutputChars: 80,
    }).get('run_commands')!;

    const result = (await run.execute({ commands: ['large'] }, toolContext())) as Array<{
      stdout: string;
    }>;

    expect(result[0].stdout).toContain('characters omitted');
    expect(result[0].stdout).toContain('TAIL');
    expect(result[0].stdout.length).toBeLessThan(204);
  });

  it('applies a canonical patch and returns tracked diff metadata', async () => {
    const root = await workspace();
    await writeFile(path.join(root, 'notes.txt'), 'before\n', 'utf8');
    const capture = vi.fn(async () => ({
      rootPath: root,
      backend: 'filesystem' as const,
      capturedAt: '',
      files: new Map(),
    }));
    const diff = vi.fn(async () => ({
      rootPath: root,
      backend: 'filesystem' as const,
      changedFiles: [{ path: 'notes.txt', kind: 'modified' as const }],
      summaryText: '1 file changed.',
    }));
    const patchTool = toolMap(root, { changeTracker: { capture, diff } }).get('apply_patch')!;

    const result = await patchTool.execute(
      {
        input: '*** Begin Patch\n*** Update File: notes.txt\n@@\n-before\n+after\n*** End Patch',
      },
      toolContext()
    );

    expect(await readFile(path.join(root, 'notes.txt'), 'utf8')).toBe('after\n');
    expect(capture).toHaveBeenCalledWith(root);
    expect(diff).toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({ success: true, result: expect.stringContaining('1 file changed') })
    );
  });

  it('reports a successful write when post-write diff collection fails', async () => {
    const root = await workspace();
    await writeFile(path.join(root, 'notes.txt'), 'before\n', 'utf8');
    const capture = vi.fn(async () => undefined);
    const diff = vi.fn(async () => {
      throw new Error('diff unavailable');
    });
    const patchTool = toolMap(root, { changeTracker: { capture, diff } }).get('apply_patch')!;

    const result = await patchTool.execute(
      {
        input: '*** Begin Patch\n*** Update File: notes.txt\n@@\n-before\n+after\n*** End Patch',
      },
      toolContext()
    );

    expect(await readFile(path.join(root, 'notes.txt'), 'utf8')).toBe('after\n');
    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        result: expect.stringContaining('diff unavailable'),
      })
    );
  });

  it('rejects malformed patches without changing files', async () => {
    const root = await workspace();
    await writeFile(path.join(root, 'notes.txt'), 'before\n', 'utf8');
    const patchTool = toolMap(root).get('apply_patch')!;

    const result = await patchTool.execute({ input: 'not a patch' }, toolContext());

    expect(await readFile(path.join(root, 'notes.txt'), 'utf8')).toBe('before\n');
    expect(result).toEqual(
      expect.objectContaining({ success: false, error: expect.stringContaining('Begin Patch') })
    );
  });

  it('rejects patches that escape the workspace', async () => {
    const root = await workspace();
    const patchTool = toolMap(root).get('apply_patch')!;

    const result = await patchTool.execute(
      { input: '*** Begin Patch\n*** Add File: ../outside.txt\n+blocked\n*** End Patch' },
      toolContext()
    );

    expect(result).toEqual(
      expect.objectContaining({ success: false, error: expect.stringContaining('outside') })
    );
  });

  it('rejects Add File through a dangling symlink', async () => {
    const root = await workspace();
    const outside = await workspace();
    const outsideTarget = path.join(outside, 'created.txt');
    await symlink(outsideTarget, path.join(root, 'link.txt'));
    const patchTool = toolMap(root).get('apply_patch')!;

    const result = await patchTool.execute(
      { input: '*** Begin Patch\n*** Add File: link.txt\n+blocked\n*** End Patch' },
      toolContext()
    );

    expect(result).toEqual(
      expect.objectContaining({ success: false, error: expect.stringContaining('symbolic link') })
    );
    await expect(readFile(outsideTarget, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rolls back earlier files when a later patch write fails', async () => {
    const root = await workspace();
    await writeFile(path.join(root, 'notes.txt'), 'before\n', 'utf8');
    const capture = vi.fn(async () => {
      await writeFile(path.join(root, 'blocked'), 'not-a-directory', 'utf8');
      return undefined;
    });
    const diff = vi.fn(async () => undefined);
    const patchTool = toolMap(root, { changeTracker: { capture, diff } }).get('apply_patch')!;

    const result = await patchTool.execute(
      {
        input:
          '*** Begin Patch\n*** Update File: notes.txt\n@@\n-before\n+after\n*** Add File: blocked/child.txt\n+new\n*** End Patch',
      },
      toolContext()
    );

    expect(result).toEqual(expect.objectContaining({ success: false }));
    expect(await readFile(path.join(root, 'notes.txt'), 'utf8')).toBe('before\n');
    await expect(readFile(path.join(root, 'blocked', 'child.txt'), 'utf8')).rejects.toBeTruthy();
  });

  it('does not load the Cline runtime from Tool Registry', async () => {
    const source = await readFile(
      path.join(process.cwd(), 'electron/modules/tool-registry/tool-builder.ts'),
      'utf8'
    );

    expect(source).not.toContain('@cline/core');
    expect(source).not.toContain("'@cline', 'core'");
    expect(source).not.toContain('loadCoreTools');
  });
});
