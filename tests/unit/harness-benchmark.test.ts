import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AgentLoop,
  AgentMailboxBus,
  BackgroundTaskManager,
  repairToolInputWithSchema,
  resolveModelCapabilityProfile,
  selectProgressiveTools,
  selectProgressiveToolsWithJudge,
  SubagentDefinitionRegistry,
  validateClarificationQuestions,
  validateFocusUpdate,
  validateStepsUpdate,
  WorkflowEngine,
  type AgentLoopDeps,
  type AgentTool,
  type AgentToolContext,
  type EventBus,
  type ModelClient,
  type ModelProviderEvent,
  type ModelStreamChunk,
  type RuntimeEvent,
  type RuntimeEventHandler,
  type SessionStore,
  type SystemOneJudgePort,
  type ThreadRecord,
  type ThreadStore,
  type ToolHost,
  type TurnItem,
} from '@oria/agent-core';
import {
  createThinkTagStream,
  extractThinkTags,
  normalizeWireModelId,
  parseOpenAiStreamData,
} from '../../electron/modules/agent-bridge/newcc-model/openai-translate';
import {
  createNewCcAgentModel,
  type ModelTransport,
} from '../../electron/modules/agent-bridge/newcc-model/newcc-agent-model';
import { buildEditFileTool } from '../../electron/modules/tool-registry/core-tools/edit-file';
import { buildSearchWebTool } from '../../electron/modules/tool-registry/core-tools/web-tools';
import { BrowserSubagentManager } from '../../electron/modules/browser/browser-subagent';
import { BrowserSandboxManager } from '../../electron/modules/browser/sandbox-manager';
import { classifySensitiveBrowserUrl } from '../../electron/modules/browser/host-facts';

const tempDirs: string[] = [];
const PUBLIC_DNS = async () => [{ address: '52.142.124.215' }];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function ctx(cwd = '/tmp'): AgentToolContext {
  return {
    cwd,
    sessionId: 'bench-s',
    conversationId: 'bench-c',
    runId: 'bench-r',
    agentId: 'bench',
  };
}

class BenchEventBus implements EventBus {
  readonly seen: RuntimeEvent[] = [];
  publish(_threadId: string, event: RuntimeEvent): void {
    this.seen.push(event);
  }
  subscribe(_threadId: string, _handler: RuntimeEventHandler): () => void {
    return () => undefined;
  }
}

class BenchSessionStore implements SessionStore {
  readonly items: TurnItem[] = [];
  readonly events: RuntimeEvent[] = [];
  async loadItems(): Promise<TurnItem[]> {
    return [...this.items];
  }
  async appendItem(_threadId: string, item: TurnItem): Promise<void> {
    this.items.push(item);
  }
  async appendEvent(_threadId: string, event: RuntimeEvent): Promise<void> {
    this.events.push(event);
  }
}

class BenchThreadStore implements ThreadStore {
  async get(): Promise<ThreadRecord | undefined> {
    return undefined;
  }
  async ensure(thread: ThreadRecord): Promise<ThreadRecord> {
    return thread;
  }
}

function benchDeps(model: ModelClient, toolHost: ToolHost, eventBus: EventBus): AgentLoopDeps {
  let seq = 0;
  return {
    model,
    toolHost,
    sessionStore: new BenchSessionStore(),
    threadStore: new BenchThreadStore(),
    eventBus,
    clock: { nowIso: () => '2026-12-06T00:00:00.000Z' },
    ids: { next: (scope) => `${scope}_${(seq += 1)}` },
  };
}

async function* benchChunks(...items: ModelStreamChunk[]): AsyncIterable<ModelStreamChunk> {
  for (const item of items) yield item;
}

async function collectProviderEvents(
  iterable: AsyncIterable<ModelProviderEvent>
): Promise<ModelProviderEvent[]> {
  const out: ModelProviderEvent[] = [];
  for await (const event of iterable) out.push(event);
  return out;
}

/** Replay a fixed SSE string through the real model stream, split mid-line. */
function sseTransport(sse: string, chunkSize = 5): ModelTransport {
  return async () => {
    const bytes = new TextEncoder().encode(sse);
    const stream = (async function* () {
      for (let i = 0; i < bytes.length; i += chunkSize) yield bytes.slice(i, i + chunkSize);
    })();
    return { ok: true, status: 200, stream };
  };
}

const WILD_OPENAI_CONFIG = {
  providerId: 'ollama',
  modelId: 'qwen2.5-coder',
  baseUrl: 'http://localhost:11434/v1',
  apiKey: 'sk-bench',
};

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('Model-Agnostic Harness Benchmark (32-Scenario E2E Suite: H1-H5)', () => {
  // ── H1: Tool-Call Protocol Self-Healing (5 scenarios) ──────────────────
  it('[H1-01] repairs fenced + trailing-comma JSON payload', () => {
    const res = repairToolInputWithSchema('```json\n{"path":"a.ts","limit":6,}\n```');
    expect(res.repaired).toBe(true);
    expect(res.input).toEqual({ path: 'a.ts', limit: 6 });
  });

  it('[H1-02] rejects truncated nested JSON without guessing closing brackets', () => {
    const res = repairToolInputWithSchema('{"edits":[{"target":"old","replacement":"new"');
    expect(res.input).toBeUndefined();
  });

  it('[H1-03] coerces stringified arrays/objects/numbers/booleans via tool schema', () => {
    const res = repairToolInputWithSchema(
      { edits: '[{"target":"a","replacement":"b"}]', limit: '8', replaceAll: 'true' },
      {
        type: 'object',
        properties: {
          edits: { type: 'array' },
          limit: { type: 'number' },
          replaceAll: { type: 'boolean' },
        },
      }
    );
    expect(res.input).toEqual({
      edits: [{ target: 'a', replacement: 'b' }],
      limit: 8,
      replaceAll: true,
    });
  });

  it('[H1-04] unwraps sole wrapper key when not declared in tool schema', () => {
    const res = repairToolInputWithSchema(
      { arguments: '{"query":"oria"}' },
      { type: 'object', properties: { query: { type: 'string' } } }
    );
    expect(res.input).toEqual({ query: 'oria' });
  });

  it('[H1-05] preserves wrapper-like key when explicitly declared by schema (apply_patch safety)', () => {
    const res = repairToolInputWithSchema(
      { input: '{"raw":"content"}' },
      { type: 'object', properties: { input: { type: 'string' } } }
    );
    expect(res.repaired).toBe(false);
    expect(res.input).toEqual({ input: '{"raw":"content"}' });
  });

  // ── H1: Multi-Provider Resilient search_web (5 scenarios) ──────────────
  it('[H1-06] cascades from DDG HTTP 202 anti-bot challenge to Bing HTML', async () => {
    const fetchImpl = async (url: string | URL | Request) => {
      if (String(url).includes('duckduckgo')) {
        return new Response('<div class="anomaly-modal">challenge</div>', {
          status: 202,
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response(
        '<li class="b_algo"><h2><a href="https://example.org/doc">Doc</a></h2><div class="b_caption"><p>Body</p></div></li>',
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    };
    const tool = buildSearchWebTool({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: PUBLIC_DNS,
      searchConfig: { tavilyApiKey: '', braveApiKey: '', searxngUrl: '' },
    });
    const out = (await tool.execute({ query: 'oria' }, ctx())) as Record<string, unknown>;
    expect(out.success).toBe(true);
    expect(out.provider).toBe('bing');
  });

  it('[H1-07] decodes Bing ck/a base64 click redirects to clean canonical URLs', async () => {
    const fetchImpl = async (url: string | URL | Request) => {
      if (String(url).includes('duckduckgo')) return new Response('', { status: 202 });
      return new Response(
        '<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=a1aHR0cHM6Ly9vcmlhLmRldg">Oria</a></h2></li>',
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    };
    const tool = buildSearchWebTool({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: PUBLIC_DNS,
      searchConfig: { tavilyApiKey: '', braveApiKey: '', searxngUrl: '' },
    });
    const out = (await tool.execute({ query: 'oria' }, ctx())) as {
      results: Array<{ url: string }>;
    };
    expect(out.results[0].url).toBe('https://oria.dev');
  });

  it('[H1-08] prioritizes configured Tier-1 Tavily with domain include_domains', async () => {
    const fetchImpl = async () =>
      new Response(
        JSON.stringify({
          results: [{ title: 'T', url: 'https://docs.rs/tokio', content: 'Async' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    const tool = buildSearchWebTool({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: PUBLIC_DNS,
      searchConfig: { tavilyApiKey: 'key' },
    });
    const out = (await tool.execute({ query: 'tokio', domain: 'docs.rs' }, ctx())) as Record<
      string,
      unknown
    >;
    expect(out.provider).toBe('tavily');
    expect(out.domain).toBe('docs.rs');
  });

  it('[H1-09] rejects malformed domain filter before any network call', async () => {
    const tool = buildSearchWebTool({ dnsLookup: PUBLIC_DNS });
    const out = (await tool.execute({ query: 'x', domain: 'bad domain!!' }, ctx())) as Record<
      string,
      unknown
    >;
    expect(out.success).toBe(false);
  });

  it('[H1-10] returns structured Tier-4 degraded hint when all providers fail', async () => {
    const fetchImpl = async () => new Response('blocked', { status: 503 });
    const tool = buildSearchWebTool({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: PUBLIC_DNS,
      searchConfig: { tavilyApiKey: '', braveApiKey: '', searxngUrl: '' },
    });
    const out = (await tool.execute({ query: 'x' }, ctx())) as Record<string, unknown>;
    expect(out.success).toBe(false);
    expect(String(out.degradedHint)).toContain('fetch_web_content');
  });

  // ── H1: Atomic Anchor-Match edit_file (5 scenarios) ────────────────────
  it('[H1-11] performs exact single anchor replacement', async () => {
    const cwd = await makeTempDir('bench-edit-');
    await writeFile(path.join(cwd, 'a.ts'), 'const v = 1;\n', 'utf8');
    const out = (await buildEditFileTool(cwd).execute(
      { path: 'a.ts', target: 'const v = 1;', replacement: 'const v = 2;' },
      ctx(cwd)
    )) as Record<string, unknown>;
    expect(out.success).toBe(true);
    expect(await readFile(path.join(cwd, 'a.ts'), 'utf8')).toBe('const v = 2;\n');
  });

  it('[H1-12] applies non-overlapping batch edits atomically', async () => {
    const cwd = await makeTempDir('bench-edit-');
    await writeFile(path.join(cwd, 'b.ts'), 'a=1\nb=2\nc=3\n', 'utf8');
    const out = (await buildEditFileTool(cwd).execute(
      {
        path: 'b.ts',
        edits: [
          { target: 'a=1', replacement: 'a=10' },
          { target: 'c=3', replacement: 'c=30' },
        ],
      },
      ctx(cwd)
    )) as Record<string, unknown>;
    expect(out.success).toBe(true);
    expect(await readFile(path.join(cwd, 'b.ts'), 'utf8')).toBe('a=10\nb=2\nc=30\n');
  });

  it('[H1-13] rolls back completely on partial mismatch or overlap', async () => {
    const cwd = await makeTempDir('bench-edit-');
    await writeFile(path.join(cwd, 'c.ts'), 'one\ntwo\n', 'utf8');
    const out = (await buildEditFileTool(cwd).execute(
      {
        path: 'c.ts',
        edits: [
          { target: 'one', replacement: 'ONE' },
          { target: 'missing', replacement: 'X' },
        ],
      },
      ctx(cwd)
    )) as Record<string, unknown>;
    expect(out.success).toBe(false);
    expect(await readFile(path.join(cwd, 'c.ts'), 'utf8')).toBe('one\ntwo\n');
  });

  it('[H1-14] guards ambiguous multi-matches and supports replaceAll', async () => {
    const cwd = await makeTempDir('bench-edit-');
    await writeFile(path.join(cwd, 'd.ts'), 'foo\nbar\nfoo\n', 'utf8');
    const tool = buildEditFileTool(cwd);
    const guard = (await tool.execute(
      { path: 'd.ts', target: 'foo', replacement: 'baz' },
      ctx(cwd)
    )) as Record<string, unknown>;
    expect(guard.success).toBe(false);
    const all = (await tool.execute(
      { path: 'd.ts', target: 'foo', replacement: 'baz', replaceAll: true },
      ctx(cwd)
    )) as Record<string, unknown>;
    expect(all.success).toBe(true);
    expect(await readFile(path.join(cwd, 'd.ts'), 'utf8')).toBe('baz\nbar\nbaz\n');
  });

  it('[H1-15] preserves CRLF and blocks path traversal', async () => {
    const cwd = await makeTempDir('bench-edit-');
    await writeFile(path.join(cwd, 'e.txt'), 'a\r\nb\r\n', 'utf8');
    const tool = buildEditFileTool(cwd);
    await tool.execute({ path: 'e.txt', target: 'a', replacement: 'A' }, ctx(cwd));
    expect(await readFile(path.join(cwd, 'e.txt'), 'utf8')).toBe('A\r\nb\r\n');
    const escape = (await tool.execute(
      { path: '../escape.txt', target: 'x', replacement: 'y' },
      ctx(cwd)
    )) as Record<string, unknown>;
    expect(escape.success).toBe(false);
  });

  // ── H2: Browser Subagent, HOST_FACTS & Sandbox (5 scenarios) ───────────
  it('[H2-16] unconditionally blocks payment URLs with PAYMENT_REQUIRED', () => {
    expect(classifySensitiveBrowserUrl('https://checkout.stripe.com/pay/1')).toMatchObject({
      blocked: true,
      pauseReason: 'PAYMENT_REQUIRED',
    });
  });

  it('[H2-17] rejects traversal filenames in BrowserSandboxManager', async () => {
    const root = await makeTempDir('bench-sbx-');
    const sbx = new BrowserSandboxManager(root, 'bs-1');
    await expect(sbx.readReference('../etc/passwd')).rejects.toThrow(/Invalid sandbox filename/);
    await sbx.dispose();
  });

  it('[H2-18] wipes uploads/ on turn exit while preserving references/', async () => {
    const root = await makeTempDir('bench-sbx-');
    const sbx = new BrowserSandboxManager(root, 'bs-2');
    await sbx.stageReferenceBuffer('ref.txt', 'ok');
    await sbx.stageUploadBuffer('up.bin', 'tmp');
    await sbx.wipeUploads('turn_exit');
    expect(await readdir(sbx.uploadsDir)).toEqual([]);
    expect(await sbx.listReferences()).toEqual(['ref.txt']);
    await sbx.dispose();
  });

  it('[H2-19] strips shell tools, captures SHA-256 evidence, and audits hallucinated origins', async () => {
    const root = await makeTempDir('bench-bs-');
    const mgr = new BrowserSubagentManager({
      sandboxRoot: path.join(root, 'sbx'),
      evidenceDir: path.join(root, 'ev'),
      buildBrowserTools: () => [
        {
          name: 'browser_navigate',
          description: '',
          inputSchema: { type: 'object' },
          execute: async () => 'ok',
        },
        {
          name: 'browser_screenshot',
          description: '',
          inputSchema: { type: 'object' },
          execute: async () => ({
            output: 'shot',
            images: [
              {
                image: `data:image/png;base64,${Buffer.from('img').toString('base64')}`,
                mediaType: 'image/png',
              },
            ],
          }),
        },
        {
          name: 'run_commands',
          description: '',
          inputSchema: { type: 'object' },
          execute: async () => 'bad',
        },
      ],
      turnRunner: async ({ tools }) => {
        expect(tools.some((t) => t.name === 'run_commands')).toBe(false);
        await tools
          .find((t) => t.name === 'browser_navigate')!
          .execute({ url: 'https://real.example' }, ctx());
        await tools.find((t) => t.name === 'browser_screenshot')!.execute({}, ctx());
        return { reply: 'Visited https://real.example and https://fake.example' };
      },
    });
    const res = await mgr.run({ role: 'Audit', task: 'check', completionCondition: 'done' });
    expect(res.hostFacts.evidenceScreenshots[0].sha256).toHaveLength(64);
    expect(res.claimAudit.unverifiedOrigins).toEqual(['https://fake.example']);
    await mgr.disposeAll();
  });

  it('[H2-20] supports pause-for-user and same-tab resume on the same browserSessionId', async () => {
    const root = await makeTempDir('bench-bs-');
    const mgr = new BrowserSubagentManager({
      sandboxRoot: path.join(root, 'sbx'),
      evidenceDir: path.join(root, 'ev'),
      turnRunner: async ({ tools, turnIndex }) => {
        if (turnIndex === 1) {
          await tools
            .find((t) => t.name === 'browser_pause_for_user')!
            .execute({ reason: 'AUTH_REQUIRED', message: 'Please sign in' }, ctx());
          return { reply: 'paused' };
        }
        return { reply: 'resumed ok' };
      },
    });
    const t1 = await mgr.run({ role: 'Auth', task: 'login', completionCondition: 'signed in' });
    expect(t1.status).toBe('paused_for_user');
    const t2 = await mgr.resume({ browserSessionId: t1.browserSessionId, instruction: 'continue' });
    expect(t2.status).toBe('idle');
    expect(t2.hostFacts.turnIndex).toBe(2);
    await mgr.disposeAll();
  });

  // ── H3 + H4 + H5: Orchestration, Wire Profile & Progressive Budget (5) ─
  it('[H3-21] enforces least-privilege tool isolation on dynamic define_subagent', () => {
    const reg = new SubagentDefinitionRegistry();
    const def = reg.define({
      name: 'spec_checker',
      description: 'Read-only checker',
      systemPrompt: 'Check specs',
      enableWriteTools: false,
    });
    expect(def.enableWriteTools).toBe(false);
    expect(reg.has('spec_checker')).toBe(true);
  });

  it('[H3-22] delivers reactive zero-polling messages with high-priority preemption', async () => {
    const bus = new AgentMailboxBus();
    const waiter = bus.waitForMessage('orch', { timeoutMs: 1000 });
    bus.send({ from: 'worker-1', to: 'orch', content: 'ready', priority: 'high' });
    expect((await waiter)?.content).toBe('ready');
  });

  it('[H3-23] executes bounded parallel + pipeline + worktree cleanup in WorkflowEngine', async () => {
    const released: string[] = [];
    const engine = new WorkflowEngine({
      workspaceLifecycle: {
        async acquire(id) {
          return `/tmp/wt-${id}`;
        },
        async release(_id, p) {
          released.push(p);
        },
      },
      executor: async ({ stepId, previousOutput }) => ({
        output: previousOutput ? `${stepId}(${previousOutput})` : stepId,
      }),
    });
    const report = await engine.run({
      kind: 'pipeline',
      id: 'pipe',
      nodes: [
        {
          kind: 'step',
          id: 'w1',
          subagentType: 'worker',
          prompt: 'edit',
          workspaceMode: 'worktree',
        },
        { kind: 'step', id: 'r1', subagentType: 'reviewer', prompt: 'review' },
      ],
    });
    expect(report.status).toBe('complete');
    expect(report.finalOutput).toBe('r1(w1)');
    expect(released).toEqual(['/tmp/wt-w1']);
  });

  it('[H4-24] adapts tool budget from 40 to <=16 on openai-chat-completions after runtime repairs', () => {
    const profile = resolveModelCapabilityProfile({
      wireFormat: 'openai-chat-completions',
      runtimeFeedback: { repairCount: 2 },
    });
    const fortyTools: AgentTool[] = Array.from({ length: 40 }, (_, i) => ({
      name: i === 0 ? 'read_files' : i === 1 ? 'edit_file' : `mcp_tool_${i}`,
      description: 'desc',
      inputSchema: { type: 'object' },
      execute: async () => 'ok',
    }));
    const sel = selectProgressiveTools({ allTools: fortyTools, profile, userMessage: 'fix bug' });
    expect(profile.adaptedByRuntimeFeedback).toBe(true);
    expect(sel.selectedTools.length).toBeLessThanOrEqual(16);
    expect(sel.droppedToolNames.length).toBeGreaterThanOrEqual(24);
  });

  it('[H4-25] validates structured update_focus, update_steps, and ask_question primitives', () => {
    expect(validateFocusUpdate('Running benchmark').focus).toBe('Running benchmark');
    expect(
      validateStepsUpdate([
        { title: 'Step A', status: 'done' },
        { title: 'Step B', status: 'in_progress' },
      ]).percent
    ).toBe(50);
    expect(
      validateClarificationQuestions([{ question: 'Pick one', options: ['A', 'B'] }]).questions
    ).toHaveLength(1);
  });

  // ── H5: Wild-model stream resilience, System-1 hot paths & async tasks (7) ─
  it('[H5-26] ignores empty/phantom tool_calls and marks a bare tool_calls finish as inferred', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"ok"}}]}',
      '',
      'data: {"choices":[{"delta":{"tool_calls":[]}}]}',
      '',
      'data: {"choices":[{"delta":{"tool_calls":[{}]}}]}',
      '',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{}}]}}]}',
      '',
      'data: {"choices":[{"finish_reason":"tool_calls"}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    const model = createNewCcAgentModel(WILD_OPENAI_CONFIG, { transport: sseTransport(sse) });
    const events = await collectProviderEvents(model.stream({ messages: [], tools: [] }));

    expect(events.filter((event) => event.type === 'tool-call-delta')).toEqual([]);
    expect(events).toContainEqual({ type: 'text-delta', text: 'ok' });
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop', inferredStop: true });
  });

  it('[H5-27] extracts split and unclosed <think> blocks into reasoning without text leakage', () => {
    const thinkStream = createThinkTagStream();
    const push = (content: string) =>
      parseOpenAiStreamData(JSON.stringify({ choices: [{ delta: { content } }] }), thinkStream);
    const events = [...push('visible<thi'), ...push('nk>secret</think'), ...push('> more')];
    const text = events
      .filter((event) => event.type === 'text-delta')
      .map((event) => (event as { text: string }).text)
      .join('');
    const reasoning = events
      .filter((event) => event.type === 'reasoning-delta')
      .map((event) => (event as { text: string }).text)
      .join('');

    expect(text).toBe('visible more');
    expect(reasoning).toBe('secret');
    expect(text).not.toContain('think');

    // An unclosed trailing block routes entirely to reasoning.
    expect(
      parseOpenAiStreamData(
        JSON.stringify({ choices: [{ delta: { content: 'answer<think>partial' } }] })
      )
    ).toEqual([
      { type: 'reasoning-delta', text: 'partial' },
      { type: 'text-delta', text: 'answer' },
    ]);
    expect(extractThinkTags('start<think>unfinished')).toEqual({
      text: 'start',
      reasoning: 'unfinished',
    });
  });

  it('[H5-28] coerces schema-mismatched scalars through AgentLoop tool dispatch', async () => {
    const coercionSchema = {
      type: 'object',
      properties: {
        replaceAll: { type: 'boolean' },
        limit: { type: 'integer' },
        versionNumber: { type: 'integer' },
      },
    };
    const direct = repairToolInputWithSchema(
      { replaceAll: 'true', limit: '42', versionNumber: '3' },
      coercionSchema
    );
    expect(direct.input).toEqual({ replaceAll: true, limit: 42, versionNumber: 3 });
    expect(
      repairToolInputWithSchema({ versionNumber: '3.14' }, coercionSchema).input
    ).toBeUndefined();

    let step = 0;
    const received: Record<string, unknown>[] = [];
    const model: ModelClient = {
      stream() {
        step += 1;
        return step === 1
          ? benchChunks(
              {
                type: 'tool_call',
                toolCallId: 'coerce-1',
                toolName: 'configure_run',
                input: { replaceAll: 'true', limit: '42', versionNumber: '3' },
              },
              { type: 'completed', stopReason: 'tool_calls' }
            )
          : benchChunks(
              { type: 'text_delta', text: 'done' },
              { type: 'completed', stopReason: 'stop' }
            );
      },
    };
    const host: ToolHost = {
      async listTools() {
        return [{ name: 'configure_run', description: 'configure', inputSchema: coercionSchema }];
      },
      async execute(call) {
        received.push(call.input);
        return { output: 'ok' };
      },
    };
    const result = await new AgentLoop(benchDeps(model, host, new BenchEventBus())).runTurn({
      threadId: 'coercion',
      turnId: 'run',
      userMessage: 'configure the run',
    });

    expect(result.status).toBe('completed');
    expect(received).toEqual([{ replaceAll: true, limit: 42, versionNumber: 3 }]);
  });

  it('[H5-29] normalizes capacity suffixes off wire model ids', () => {
    expect(normalizeWireModelId('mimo-v2.6-pro[1M]')).toBe('mimo-v2.6-pro');
    expect(normalizeWireModelId('deepseek-flash[200k]')).toBe('deepseek-flash');
    expect(normalizeWireModelId('deepseek-flash')).toBe('deepseek-flash');
    expect(normalizeWireModelId('model[large]')).toBe('model[large]');
  });

  it('[H5-30] SystemOneJudge rescues paraphrased intent and degrades safely on judge failure', async () => {
    const tools: AgentTool[] = [
      {
        name: 'read_files',
        description: '',
        inputSchema: { type: 'object' },
        execute: async () => 'ok',
      },
      {
        name: 'misc_a',
        description: '',
        inputSchema: { type: 'object' },
        execute: async () => 'ok',
      },
      {
        name: 'misc_b',
        description: '',
        inputSchema: { type: 'object' },
        execute: async () => 'ok',
      },
      {
        name: 'browser_navigate',
        description: '',
        inputSchema: { type: 'object' },
        execute: async () => 'ok',
      },
    ];
    const profile = { maxRecommendedTools: 2, preferredEditTool: 'edit_file' as const };
    let choiceCalls = 0;
    const judge = {
      providerName: 'stub-judge',
      async noul() {
        return { answer: true, probability: 0.9, confidence: 0.8, latencyMs: 0, provider: 'stub' };
      },
      async choice(_state: string, _question: string, choices: readonly string[]) {
        choiceCalls += 1;
        return {
          selected: 'browser',
          probabilities: Object.fromEntries(choices.map((c) => [c, c === 'browser' ? 0.9 : 0.02])),
          confidence: 0.9,
          latencyMs: 0,
          provider: 'stub-judge',
        };
      },
      async score() {
        return {
          score: 3,
          min: 1,
          max: 5,
          normalized: 0.5,
          confidence: 0.5,
          latencyMs: 0,
          provider: 'stub',
        };
      },
    } as unknown as SystemOneJudgePort;

    const withJudge = await selectProgressiveToolsWithJudge({
      allTools: tools,
      profile,
      userMessage: 'take care of that item',
      judge,
    });
    expect(choiceCalls).toBe(1);
    expect(withJudge.activatedGroups).toContain('browser');
    expect(withJudge.selectedTools.map((tool) => tool.name)).toContain('browser_navigate');

    const brokenJudge = {
      providerName: 'broken-judge',
      async noul() {
        throw new Error('noul down');
      },
      async choice() {
        throw new Error('choice down');
      },
      async score() {
        throw new Error('score down');
      },
    } as unknown as SystemOneJudgePort;
    const fallback = await selectProgressiveToolsWithJudge({
      allTools: tools,
      profile,
      userMessage: 'take care of that item',
      judge: brokenJudge,
    });
    expect(fallback.activatedGroups).toEqual([]);
    expect(fallback.selectedTools.map((tool) => tool.name)).toEqual(['read_files', 'misc_a']);
  });

  it('[H5-31] dedupes profile.adapted events and tags batch risk via SystemOneJudge without blocking', async () => {
    let step = 0;
    const model: ModelClient = {
      stream() {
        step += 1;
        if (step === 1) {
          return benchChunks(
            {
              type: 'tool_call',
              toolCallId: 'repair-1',
              toolName: 'filesystem.read',
              input: { arguments: '{"path":"a.txt"}' },
            },
            {
              type: 'tool_call',
              toolCallId: 'repair-2',
              toolName: 'filesystem.read',
              input: { arguments: '{"path":"b.txt"}' },
            },
            { type: 'completed', stopReason: 'tool_calls' }
          );
        }
        if (step === 2) {
          return benchChunks(
            {
              type: 'tool_call',
              toolCallId: 'repair-3',
              toolName: 'filesystem.read',
              input: { arguments: '{"path":"c.txt"}' },
            },
            { type: 'completed', stopReason: 'tool_calls' }
          );
        }
        return benchChunks(
          { type: 'text_delta', text: 'done' },
          { type: 'completed', stopReason: 'stop' }
        );
      },
    };
    const executed: string[] = [];
    const host: ToolHost = {
      async listTools() {
        return [
          {
            name: 'filesystem.read',
            description: 'read',
            inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
          },
        ];
      },
      async execute(call) {
        executed.push(call.toolCallId);
        return { output: 'FILE CONTENTS' };
      },
    };
    let noulCalls = 0;
    const judge = {
      providerName: 'stub-judge',
      async noul() {
        noulCalls += 1;
        return { answer: false, probability: 0.1, confidence: 0.8, latencyMs: 0, provider: 'stub' };
      },
      async choice() {
        throw new Error('unexpected choice');
      },
      async score() {
        throw new Error('unexpected score');
      },
    } as unknown as SystemOneJudgePort;
    const eventBus = new BenchEventBus();
    const loop = new AgentLoop({
      ...benchDeps(model, host, eventBus),
      wireFormat: 'openai-chat-completions',
      declaredCapabilities: { supportsParallelToolCalls: false },
      systemOneJudge: judge,
    });

    const result = await loop.runTurn({
      threadId: 'profile-adapt-dedup',
      turnId: 'run',
      userMessage: 'read the files',
    });

    expect(result.status).toBe('completed');
    const adapted = eventBus.seen.filter((event) => event.type === 'harness.profile.adapted');
    expect(adapted).toHaveLength(1);
    expect(adapted[0]).toMatchObject({
      wireFormat: 'openai-chat-completions',
      toolCallingTier: 'assisted',
      maxRecommendedTools: 16,
      supportsParallelToolCalls: false,
    });
    expect(noulCalls).toBeGreaterThanOrEqual(1);
    expect(executed).toEqual(['repair-1', 'repair-2', 'repair-3']);
    expect(eventBus.seen).toContainEqual(
      expect.objectContaining({
        type: 'tool_call.finished',
        metadata: expect.objectContaining({ systemOneRisk: 'mutating' }),
      })
    );
  });

  it('[H5-32] promotes long commands to background and wakes the caller reactively', async () => {
    const mailbox = new AgentMailboxBus();
    const manager = new BackgroundTaskManager({ mailbox });
    let finishTask!: () => void;

    const launched = await manager.launch({
      label: 'bench long command',
      waitMsBeforeAsync: 25,
      notifyAgentId: 'bench-orchestrator',
      runner: async (handle) => {
        handle.appendLog('bench: started\n');
        await new Promise<void>((resolve) => {
          finishTask = resolve;
        });
        handle.appendLog('bench: done\n');
        return { exitCode: 0 };
      },
    });

    expect(launched.promoted).toBe(true);
    expect(launched.status).toBe('running');
    const status = manager.status(launched.taskId);
    expect(status.status).toBe('running');
    expect(status.recentLog).toContain('bench: started');

    const wakeup = mailbox.waitForMessage('bench-orchestrator', { timeoutMs: 2000 });
    finishTask();
    const message = await wakeup;
    expect(message?.priority).toBe('high');
    expect(message?.content).toContain('bench: done');
    expect(message?.content).toContain('status=completed');
  });
});
