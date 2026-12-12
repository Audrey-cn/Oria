import { describe, it, expect } from 'vitest';
import { AgentLoop } from './agent-loop';
import { HookEngine } from './hook-engine';
import type {
  ModelClient,
  CoreModelRequest,
  ModelStreamChunk,
  ToolHost,
  ToolHostCall,
  CoreToolSpec,
  SessionStore,
  ThreadStore,
  EventBus,
  RuntimeEvent,
  RuntimeEventHandler,
  TurnItem,
  Clock,
  IdGenerator,
  ThreadRecord,
  SystemOneJudgePort,
} from '../index';
import { AgentMailboxBus } from '../index';

class InMemoryEventBus implements EventBus {
  private handlers = new Map<string, Set<RuntimeEventHandler>>();
  readonly seen: RuntimeEvent[] = [];
  publish(threadId: string, event: RuntimeEvent): void {
    this.seen.push(event);
    for (const h of this.handlers.get(threadId) ?? []) h(event);
  }
  subscribe(threadId: string, handler: RuntimeEventHandler): () => void {
    const set = this.handlers.get(threadId) ?? new Set();
    set.add(handler);
    this.handlers.set(threadId, set);
    return () => set.delete(handler);
  }
}

class InMemorySessionStore implements SessionStore {
  readonly items: TurnItem[] = [];
  readonly events: RuntimeEvent[] = [];
  constructor(private readonly loadedItems: TurnItem[] = []) {}
  async loadItems(): Promise<TurnItem[]> {
    return [...this.loadedItems];
  }
  async appendItem(_t: string, item: TurnItem): Promise<void> {
    this.items.push(item);
  }
  async appendEvent(_t: string, event: RuntimeEvent): Promise<void> {
    this.events.push(event);
  }
  async appendEvents(_t: string, events: readonly RuntimeEvent[]): Promise<void> {
    this.events.push(...events);
  }
}

class InMemoryThreadStore implements ThreadStore {
  async get(): Promise<ThreadRecord | undefined> {
    return undefined;
  }
  async ensure(thread: ThreadRecord): Promise<ThreadRecord> {
    return thread;
  }
}

class FakeToolHost implements ToolHost {
  readonly calls: ToolHostCall[] = [];
  async listTools(): Promise<CoreToolSpec[]> {
    return [{ name: 'filesystem.read', description: 'read a file', inputSchema: {} }];
  }
  async execute(call: ToolHostCall) {
    this.calls.push(call);
    return { output: 'FILE CONTENTS' };
  }
}

const clock: Clock = { nowIso: () => '2026-06-23T00:00:00.000Z' };
function makeIds(): IdGenerator {
  let n = 0;
  return { next: (scope) => `${scope}_${(n += 1)}` };
}

function deps(model: ModelClient, toolHost: ToolHost, eventBus: InMemoryEventBus) {
  return {
    model,
    toolHost,
    sessionStore: new InMemorySessionStore(),
    threadStore: new InMemoryThreadStore(),
    eventBus,
    clock,
    ids: makeIds(),
  };
}

async function* chunks(...items: ModelStreamChunk[]): AsyncIterable<ModelStreamChunk> {
  for (const item of items) yield item;
}

describe('AgentLoop M1 — think→tool→observe', () => {
  const pendingCall = {
    type: 'tool_call',
    toolCallId: 'first',
    toolName: 'filesystem.read',
    input: {},
  } as const;

  it.each([
    [undefined, 'error'],
    ['stop', 'error'],
    ['error', 'error'],
    ['max_tokens', 'max_tokens'],
    ['aborted', 'aborted'],
  ] as const)('discards pending calls on %s and keeps the text', async (terminal, expected) => {
    const host = new FakeToolHost();
    const bus = new InMemoryEventBus();
    const model: ModelClient = {
      async *stream() {
        yield { type: 'text_delta', text: 'visible' };
        yield pendingCall;
        if (terminal) yield { type: 'completed', stopReason: terminal };
      },
    };

    const result = await new AgentLoop(deps(model, host, bus)).runTurn({
      threadId: 'pending',
      turnId: 'run',
      userMessage: 'test',
    });

    expect(result).toMatchObject({ stopReason: expected, text: 'visible' });
    expect(host.calls).toEqual([]);
    expect(bus.seen.some((event) => event.type === 'tool_call.started')).toBe(false);
  });

  it('rejects the whole batch when a later tool argument wrapper is truncated', async () => {
    const host = new FakeToolHost();
    const bus = new InMemoryEventBus();
    const model: ModelClient = {
      stream: () =>
        chunks(
          { type: 'text_delta', text: 'visible' },
          pendingCall,
          { ...pendingCall, toolCallId: 'second', input: { arguments: '{"path":"a"' } },
          { type: 'completed', stopReason: 'tool_calls' }
        ),
    };

    const result = await new AgentLoop(deps(model, host, bus)).runTurn({
      threadId: 'invalid-batch',
      turnId: 'run',
      userMessage: 'test',
    });

    expect(result).toMatchObject({ stopReason: 'error', text: 'visible' });
    expect(host.calls).toEqual([]);
    expect(bus.seen.some((event) => event.type === 'tool_call.started')).toBe(false);
  });

  it.each([
    { toolCallId: 'first' },
    { toolCallId: '  ' },
    { toolCallId: 'second', toolName: 'not_in_catalog' },
  ])('does not dispatch siblings of a conflicting tool identity %#', async (second) => {
    const host = new FakeToolHost();
    const model: ModelClient = {
      stream: () =>
        chunks(
          pendingCall,
          { ...pendingCall, ...second },
          { type: 'completed', stopReason: 'tool_calls' }
        ),
    };
    const result = await new AgentLoop(deps(model, host, new InMemoryEventBus())).runTurn({
      threadId: 'invalid-identity',
      turnId: 'turn',
      userMessage: 'check',
    });
    expect(result.status).toBe('failed');
    expect(host.calls).toEqual([]);
  });

  it('checks for cancellation after the model commits its tool stop', async () => {
    const controller = new AbortController();
    const host = new FakeToolHost();
    const model: ModelClient = {
      async *stream() {
        yield { type: 'text_delta', text: 'visible' };
        yield pendingCall;
        yield { type: 'completed', stopReason: 'tool_calls' };
        controller.abort();
      },
    };
    const result = await new AgentLoop(deps(model, host, new InMemoryEventBus())).runTurn(
      { threadId: 'cancelled', turnId: 'run', userMessage: 'test' },
      controller.signal
    );

    expect(result).toMatchObject({ stopReason: 'aborted', text: 'visible' });
    expect(host.calls).toEqual([]);
  });

  it.each([
    { providerStop: 'max_tokens' as const, status: 'failed' as const },
    { providerStop: 'aborted' as const, status: 'aborted' as const },
  ])('preserves the provider $providerStop terminal reason', async ({ providerStop, status }) => {
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        return chunks(
          { type: 'text_delta', text: 'partial response' },
          { type: 'completed', stopReason: providerStop }
        );
      },
    };
    const eventBus = new InMemoryEventBus();

    const result = await new AgentLoop(deps(model, new FakeToolHost(), eventBus)).runTurn({
      threadId: `provider-${providerStop}`,
      turnId: 'run',
      userMessage: 'test',
    });

    expect(result).toMatchObject({ status, stopReason: providerStop, text: 'partial response' });
    expect(eventBus.seen).toContainEqual(
      expect.objectContaining({ type: 'turn.completed', stopReason: providerStop })
    );
  });

  it('preserves provider error details in the failed turn result', async () => {
    const providerError =
      "Model transport HTTP 400: Invalid 'tools[60].function.name': expected ^[a-zA-Z0-9_-]+$";
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        return chunks({ type: 'completed', stopReason: 'error', error: providerError });
      },
    };
    const eventBus = new InMemoryEventBus();

    const result = await new AgentLoop(deps(model, new FakeToolHost(), eventBus)).runTurn({
      threadId: 'provider-error-detail',
      turnId: 'run',
      userMessage: 'test',
    });

    expect(result).toMatchObject({
      status: 'failed',
      stopReason: 'error',
      error: providerError,
    });
    expect(eventBus.seen).toContainEqual(
      expect.objectContaining({ type: 'error', message: providerError })
    );
  });

  it('returns a failed terminal result when startup history loading throws', async () => {
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        return chunks({ type: 'completed', stopReason: 'stop' });
      },
    };
    const eventBus = new InMemoryEventBus();
    const dependencies = deps(model, new FakeToolHost(), eventBus);
    dependencies.sessionStore = {
      async loadItems() {
        throw new Error('history unavailable');
      },
      async appendItem() {},
      async appendEvent() {},
    };

    const result = await new AgentLoop(dependencies).runTurn({
      threadId: 'startup-failure',
      turnId: 'run',
      userMessage: 'test',
    });

    expect(result).toMatchObject({
      status: 'failed',
      stopReason: 'error',
      error: 'history unavailable',
    });
    expect(eventBus.seen.map((event) => event.type)).toEqual([
      'turn.start',
      'error',
      'turn.completed',
    ]);
  });

  it('returns a failed terminal result when the model stream throws', async () => {
    const model: ModelClient = {
      async *stream(): AsyncIterable<ModelStreamChunk> {
        yield { type: 'usage', inputTokens: 80, outputTokens: 5 };
        yield { type: 'text_delta', text: 'partial' };
        throw new Error('stream disconnected');
      },
    };
    const eventBus = new InMemoryEventBus();

    const result = await new AgentLoop(deps(model, new FakeToolHost(), eventBus)).runTurn({
      threadId: 'stream-failure',
      turnId: 'run',
      userMessage: 'test',
    });

    expect(result).toMatchObject({
      status: 'failed',
      stopReason: 'error',
      error: 'stream disconnected',
      text: 'partial',
      usage: expect.objectContaining({ inputTokens: 80, outputTokens: 5 }),
    });
    expect(eventBus.seen.at(-1)).toEqual(
      expect.objectContaining({ type: 'turn.completed', stopReason: 'error' })
    );
  });

  it.each(['before' as const, 'after' as const])(
    'pairs a started tool with a finished event when the %s-tool hook throws',
    async (phase) => {
      const model: ModelClient = {
        stream(): AsyncIterable<ModelStreamChunk> {
          return chunks(
            {
              type: 'tool_call',
              toolCallId: 'hook-call',
              toolName: 'filesystem.read',
              input: { path: 'a.txt' },
            },
            { type: 'completed', stopReason: 'tool_calls' }
          );
        },
      };
      const hooks = new HookEngine();
      hooks.register({
        ...(phase === 'before'
          ? {
              onBeforeTool() {
                throw new Error('before hook failed');
              },
            }
          : {
              onAfterTool() {
                throw new Error('after hook failed');
              },
            }),
      });
      const eventBus = new InMemoryEventBus();

      const result = await new AgentLoop({
        ...deps(model, new FakeToolHost(), eventBus),
        hooks,
      }).runTurn({ threadId: `hook-${phase}`, turnId: 'run', userMessage: 'test' });

      expect(result).toMatchObject({ status: 'failed', stopReason: 'error' });
      expect(
        eventBus.seen
          .filter((event) => event.type.startsWith('tool_call.'))
          .map((event) => event.type)
      ).toEqual(['tool_call.started', 'tool_call.finished']);
      expect(eventBus.seen).toContainEqual(
        expect.objectContaining({
          type: 'tool_call.finished',
          toolCallId: 'hook-call',
          isError: true,
        })
      );
    }
  );

  it('keeps a completed turn terminal when the turn-end hook throws', async () => {
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        return chunks(
          { type: 'text_delta', text: 'done' },
          { type: 'completed', stopReason: 'stop' }
        );
      },
    };
    const hooks = new HookEngine();
    hooks.register({
      onTurnEnd() {
        throw new Error('turn end observer failed');
      },
    });
    const eventBus = new InMemoryEventBus();

    const result = await new AgentLoop({
      ...deps(model, new FakeToolHost(), eventBus),
      hooks,
    }).runTurn({ threadId: 'turn-end-hook', turnId: 'run', userMessage: 'test' });

    expect(result).toMatchObject({ status: 'completed', stopReason: 'stop', text: 'done' });
    expect(eventBus.seen.filter((event) => event.type === 'turn.completed')).toEqual([
      expect.objectContaining({ type: 'turn.completed', stopReason: 'stop' }),
    ]);
  });

  it('reuses a compaction summary as the working history for later model steps', async () => {
    const requests: CoreModelRequest[] = [];
    let step = 0;
    const model: ModelClient = {
      stream(request): AsyncIterable<ModelStreamChunk> {
        requests.push(request);
        step += 1;
        return step === 1
          ? chunks(
              {
                type: 'tool_call',
                toolCallId: 'read-1',
                toolName: 'filesystem.read',
                input: { path: 'a.txt' },
              },
              { type: 'completed', stopReason: 'tool_calls' }
            )
          : chunks({ type: 'text_delta', text: 'done' }, { type: 'completed', stopReason: 'stop' });
      },
    };
    const summarizedBatches: CoreModelRequest['messages'][] = [];
    const dependencies = deps(model, new FakeToolHost(), new InMemoryEventBus());
    dependencies.sessionStore = new InMemorySessionStore([
      { type: 'user_message', id: 'u1', text: 'one' },
      { type: 'assistant_text', id: 'a1', text: 'one reply' },
      { type: 'user_message', id: 'u2', text: 'two' },
      { type: 'assistant_text', id: 'a2', text: 'two reply' },
      { type: 'user_message', id: 'u3', text: 'three' },
      { type: 'assistant_text', id: 'a3', text: 'three reply' },
    ]);

    await new AgentLoop({
      ...dependencies,
      compaction: { maxMessagesBeforeCompact: 6, keepRecentMessages: 3 },
      summarizer: {
        async summarize(messages) {
          summarizedBatches.push([...messages]);
          return `summary-${summarizedBatches.length}`;
        },
      },
    }).runTurn({ threadId: 'compact-once', turnId: 'run', userMessage: 'read a.txt' });

    expect(summarizedBatches).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(requests[1].messages[0]).toEqual({
      role: 'user',
      text: '[Earlier conversation summary]\nsummary-1',
    });
    expect(requests[1].messages.at(-1)).toEqual({
      role: 'tool',
      toolResults: [
        expect.objectContaining({
          toolCallId: 'read-1',
          toolName: 'filesystem.read',
          output: 'FILE CONTENTS',
        }),
      ],
    });
  });

  it('publishes complete provider usage evidence', async () => {
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        return chunks(
          {
            type: 'usage',
            inputTokens: 100,
            outputTokens: 20,
            cacheReadTokens: 40,
            cacheWriteTokens: 5,
          },
          { type: 'completed', stopReason: 'stop' }
        );
      },
    };
    const eventBus = new InMemoryEventBus();
    const loop = new AgentLoop(deps(model, new FakeToolHost(), eventBus));

    await loop.runTurn({ threadId: 'usage-evidence', turnId: 'run', userMessage: 'test' });

    expect(eventBus.seen).toContainEqual(
      expect.objectContaining({
        type: 'usage',
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 40,
        cacheWriteTokens: 5,
      })
    );
  });

  it('records one stable provider call attempt when a stream emits multiple usage chunks', async () => {
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        return chunks(
          { type: 'usage', inputTokens: 10, outputTokens: 0 },
          { type: 'text_delta', text: 'OK' },
          { type: 'usage', inputTokens: 0, outputTokens: 3 },
          { type: 'completed', stopReason: 'stop' }
        );
      },
    };
    const eventBus = new InMemoryEventBus();
    const dependencies = deps(model, new FakeToolHost(), eventBus);

    await new AgentLoop(dependencies).runTurn({
      threadId: 'provider-call-evidence',
      turnId: 'run',
      userMessage: 'test',
    });

    const callEvents = eventBus.seen.filter((event) => event.type.startsWith('model_call.'));
    expect(callEvents).toEqual([
      expect.objectContaining({
        type: 'model_call.started',
        modelCallId: expect.stringMatching(/^model-call_/),
        attempt: 1,
      }),
      expect.objectContaining({
        type: 'model_call.completed',
        modelCallId: expect.stringMatching(/^model-call_/),
        attempt: 1,
        outcome: 'success',
      }),
    ]);
    expect(callEvents[0]?.modelCallId).toBe(callEvents[1]?.modelCallId);
    expect(
      dependencies.sessionStore.events.filter((event) => event.type.startsWith('model_call.'))
    ).toEqual(callEvents);
  });

  it('records a failed provider call attempt when model.stream throws', async () => {
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        return {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                throw new Error('synthetic provider failure');
              },
            };
          },
        };
      },
    };
    const eventBus = new InMemoryEventBus();

    const result = await new AgentLoop(deps(model, new FakeToolHost(), eventBus)).runTurn({
      threadId: 'provider-call-failure',
      turnId: 'run',
      userMessage: 'test',
    });

    expect(result).toMatchObject({ status: 'failed', stopReason: 'error' });
    const callEvents = eventBus.seen.filter((event) => event.type.startsWith('model_call.'));
    expect(callEvents).toEqual([
      expect.objectContaining({ type: 'model_call.started', attempt: 1 }),
      expect.objectContaining({ type: 'model_call.completed', attempt: 1, outcome: 'error' }),
    ]);
    expect(callEvents[0]?.modelCallId).toBe(callEvents[1]?.modelCallId);
  });

  it('falls back to appendEvent for legacy SessionStore implementations', async () => {
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        return chunks({ type: 'text_delta', text: 'ok' }, { type: 'completed' });
      },
    };
    const eventBus = new InMemoryEventBus();
    const dependencies = deps(model, new FakeToolHost(), eventBus);
    Object.defineProperty(dependencies.sessionStore, 'appendEvents', { value: undefined });
    const loop = new AgentLoop(dependencies);

    await loop.runTurn({ threadId: 'legacy-store', turnId: 'run', userMessage: 'test' });

    expect(dependencies.sessionStore.events.map((event) => event.type)).toContain('turn.start');
    expect(dependencies.sessionStore.events.map((event) => event.type)).toContain('turn.completed');
  });

  it.each(['max_tokens', 'stop'] as const)(
    'recovers a reasoning-only %s once without replaying tools or the unfinished thought',
    async (stopReason) => {
      const requests: CoreModelRequest[] = [];
      const model: ModelClient = {
        stream(request) {
          requests.push(request);
          if (requests.length === 1)
            return chunks(
              {
                type: 'tool_call',
                toolCallId: 'one',
                toolName: 'filesystem.read',
                input: { path: 'a.txt' },
              },
              { type: 'completed', stopReason: 'tool_calls' }
            );
          if (requests.length === 2)
            return chunks(
              { type: 'reasoning_delta', text: 'unfinished scratchpad' },
              { type: 'text_delta', text: '  ' },
              { type: 'usage', outputTokens: 80 },
              { type: 'completed', stopReason }
            );
          return chunks(
            { type: 'text_delta', text: 'Answer' },
            { type: 'usage', outputTokens: 9 },
            { type: 'completed', stopReason: 'stop' }
          );
        },
      };
      const d = deps(model, new FakeToolHost(), new InMemoryEventBus());
      const result = await new AgentLoop(d).runTurn({
        threadId: 'a',
        turnId: 'b',
        userMessage: 'inspect',
      });
      expect(result).toMatchObject({
        status: 'completed',
        text: 'Answer',
        usage: { outputTokens: 89 },
      });
      expect(requests).toHaveLength(3);
      expect(requests[2].tools).toEqual([]);
      expect(requests[2].messages).toEqual(requests[1].messages);
      expect(requests[2].systemPrompt).toContain('Finalization budget');
      expect(JSON.stringify(d.sessionStore.items)).not.toContain('unfinished scratchpad');
      expect(d.sessionStore.items.filter((i) => i.type === 'tool_result')).toHaveLength(1);
    }
  );

  it.each([
    ['no budget', 1, 1, 'max_tokens'],
    ['exhausted twice', 4, 2, 'max_tokens'],
    ['no answer twice', 4, 2, 'stop'],
    ['aborted', 4, 1, 'aborted'],
    ['error', 4, 1, 'error'],
  ] as const)('bounds direct answer recovery on %s', async (_, maxSteps, expected, stopReason) => {
    let calls = 0;
    const model: ModelClient = {
      stream() {
        calls++;
        return chunks(
          { type: 'reasoning_delta', text: 'hidden' },
          { type: 'completed', stopReason }
        );
      },
    };
    const d = deps(model, new FakeToolHost(), new InMemoryEventBus());
    const result = await new AgentLoop({ ...d, maxSteps }).runTurn({
      threadId: 'a',
      turnId: 'b',
      userMessage: 'test',
    });
    expect(calls).toBe(expected);
    expect(result.status).not.toBe('completed');
    expect(result.text).toBe('');
    expect(d.sessionStore.items.some((i) => i.type === 'assistant_text')).toBe(false);
  });

  it('does not try to finish an interrupted tool or a partial answer as a reasoning-only reply', async () => {
    for (const chunk of [
      { type: 'tool_call', toolCallId: '1', toolName: 'filesystem.read', input: {} },
      { type: 'text_delta', text: 'partial' },
    ] as const) {
      let calls = 0;
      const model: ModelClient = {
        stream() {
          calls++;
          return chunks({ type: 'reasoning_delta', text: 'first' }, chunk, {
            type: 'completed',
            stopReason: 'max_tokens',
          });
        },
      };
      const host = new FakeToolHost();
      const result = await new AgentLoop(deps(model, host, new InMemoryEventBus())).runTurn({
        threadId: 'a',
        turnId: 'b',
        userMessage: 'test',
      });
      expect(result.stopReason).toBe('max_tokens');
      expect(calls).toBe(1);
      expect(host.calls).toHaveLength(0);
    }
  });

  it('publishes reasoning deltas and a complete reasoning event', async () => {
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        return chunks(
          { type: 'reasoning_delta', text: 'check ' },
          { type: 'reasoning_delta', text: 'files' },
          { type: 'text_delta', text: 'Done.' },
          { type: 'completed', stopReason: 'stop' }
        );
      },
    };
    const eventBus = new InMemoryEventBus();
    const loop = new AgentLoop(deps(model, new FakeToolHost(), eventBus));

    await loop.runTurn({ threadId: 'reasoning', turnId: 'run', userMessage: 'inspect' });

    expect(
      eventBus.seen
        .filter((event) => event.type.startsWith('assistant.reasoning.'))
        .map((event) => event.type)
    ).toEqual([
      'assistant.reasoning.start',
      'assistant.reasoning.delta',
      'assistant.reasoning.delta',
      'assistant.reasoning.complete',
    ]);
    expect(eventBus.seen).toContainEqual(
      expect.objectContaining({ type: 'assistant.reasoning.complete', text: 'check files' })
    );
  });

  it('reuses canonical turn message ids while attaching current-run multimodal inputs in memory', async () => {
    let requestMessages: CoreModelRequest['messages'] = [];
    const model: ModelClient = {
      stream(request): AsyncIterable<ModelStreamChunk> {
        requestMessages = request.messages;
        return chunks({ type: 'text_delta', text: 'Done.' }, { type: 'completed' });
      },
    };
    const eventBus = new InMemoryEventBus();
    const dependencies = deps(model, new FakeToolHost(), eventBus);
    dependencies.sessionStore = new InMemorySessionStore([
      { type: 'user_message', id: 'user-1', text: 'inspect' },
    ]);
    const loop = new AgentLoop(dependencies);

    const result = await loop.runTurn({
      threadId: 'canonical',
      turnId: 'run',
      userMessage: 'inspect',
      images: [{ image: 'iVBORw0KGgo=', mediaType: 'image/png' }],
      files: [
        {
          data: 'JVBERi0xLjQKJSVFT0Y=',
          mediaType: 'application/pdf',
          filename: 'spec.pdf',
        },
      ],
      userMessageId: 'user-1',
      assistantMessageId: 'assistant-1',
    });

    expect(requestMessages.filter((message) => message.role === 'user')).toHaveLength(1);
    expect(requestMessages[0].images).toEqual([{ image: 'iVBORw0KGgo=', mediaType: 'image/png' }]);
    expect(requestMessages[0].files).toEqual([
      {
        data: 'JVBERi0xLjQKJSVFT0Y=',
        mediaType: 'application/pdf',
        filename: 'spec.pdf',
      },
    ]);
    expect(dependencies.sessionStore.items).toEqual([]);
    expect(result).toMatchObject({ assistantMessageId: 'assistant-1', text: 'Done.' });
  });

  it('runs one tool call then a final answer', async () => {
    let step = 0;
    const model: ModelClient = {
      stream(_req: CoreModelRequest): AsyncIterable<ModelStreamChunk> {
        step += 1;
        if (step === 1) {
          return chunks(
            {
              type: 'tool_call',
              toolCallId: 't1',
              toolName: 'filesystem.read',
              input: { path: 'a.txt' },
            },
            { type: 'completed', stopReason: 'tool_calls' }
          );
        }
        return chunks(
          { type: 'text_delta', text: 'The file says FILE CONTENTS.' },
          { type: 'completed', stopReason: 'stop' }
        );
      },
    };
    const toolHost = new FakeToolHost();
    const eventBus = new InMemoryEventBus();
    const loop = new AgentLoop(deps(model, toolHost, eventBus));

    const result = await loop.runTurn({ threadId: 's1', turnId: 'r1', userMessage: 'read a.txt' });

    expect(result.status).toBe('completed');
    expect(result.stopReason).toBe('stop');
    expect(result.text).toContain('FILE CONTENTS');
    expect(toolHost.calls).toHaveLength(1);
    expect(toolHost.calls[0].toolName).toBe('filesystem.read');

    const types = eventBus.seen.map((e) => e.type);
    expect(types).toContain('tool_call.started');
    expect(types).toContain('tool_call.finished');
    expect(types).toContain('assistant.complete');
    expect(types[types.length - 1]).toBe('turn.completed');
  });

  it('keeps tool-use narration in run events instead of persisting it as a canonical message', async () => {
    let step = 0;
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        step += 1;
        return step === 1
          ? chunks(
              { type: 'text_delta', text: '资料基本齐了，我最后再补一个来源。' },
              {
                type: 'tool_call',
                toolCallId: 'fetch-last-source',
                toolName: 'filesystem.read',
                input: { path: 'evidence.md' },
              },
              { type: 'completed', stopReason: 'tool_calls' }
            )
          : chunks(
              { type: 'text_delta', text: '这是基于现有证据的最终结论。' },
              { type: 'completed', stopReason: 'stop' }
            );
      },
    };
    const dependencies = deps(model, new FakeToolHost(), new InMemoryEventBus());

    await new AgentLoop(dependencies).runTurn({
      threadId: 'narration-session',
      turnId: 'narration-run',
      userMessage: '研究这个项目',
    });

    expect(
      dependencies.sessionStore.items
        .filter(
          (item): item is Extract<TurnItem, { type: 'assistant_text' }> =>
            item.type === 'assistant_text'
        )
        .map((item) => item.text)
    ).toEqual(['这是基于现有证据的最终结论。']);
  });

  it('records tool risk and approval evidence on the finished rollout event', async () => {
    let step = 0;
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        step += 1;
        return step === 1
          ? chunks(
              {
                type: 'tool_call',
                toolCallId: 'approved-call',
                toolName: 'filesystem.write',
                input: { path: 'a.txt', content: 'safe' },
              },
              { type: 'completed', stopReason: 'tool_calls' }
            )
          : chunks({ type: 'completed', stopReason: 'stop' });
      },
    };
    const host: ToolHost = {
      async listTools() {
        return [{ name: 'filesystem.write', description: 'write', inputSchema: {} }];
      },
      async execute() {
        return {
          output: 'written',
          metadata: {
            risk: { risk: 'cautious', category: 'write', reason: 'Writes a workspace file.' },
            approval: { approved: true, reason: 'user' },
          },
        };
      },
    };
    const eventBus = new InMemoryEventBus();

    await new AgentLoop(deps(model, host, eventBus)).runTurn({
      threadId: 'approval-evidence',
      turnId: 'run',
      userMessage: 'write the file',
    });

    expect(eventBus.seen).toContainEqual(
      expect.objectContaining({
        type: 'tool_call.finished',
        toolCallId: 'approved-call',
        metadata: expect.objectContaining({
          risk: { risk: 'cautious', category: 'write', reason: 'Writes a workspace file.' },
          approval: { approved: true, reason: 'user' },
        }),
      })
    );
  });

  it('replays tool-result images to the model on the next step', async () => {
    const requests: CoreModelRequest[] = [];
    let step = 0;
    const model: ModelClient = {
      stream(request): AsyncIterable<ModelStreamChunk> {
        requests.push(request);
        step += 1;
        return step === 1
          ? chunks(
              {
                type: 'tool_call',
                toolCallId: 'screenshot-1',
                toolName: 'browser_screenshot',
                input: {},
              },
              { type: 'completed', stopReason: 'tool_calls' }
            )
          : chunks({ type: 'text_delta', text: 'I can see it.' }, { type: 'completed' });
      },
    };
    const host: ToolHost = {
      async listTools() {
        return [{ name: 'browser_screenshot', description: 'capture', inputSchema: {} }];
      },
      async execute() {
        return {
          output: 'Screenshot captured.',
          images: [{ image: 'iVBORw0KGgo=', mediaType: 'image/png' }],
        };
      },
    };

    await new AgentLoop(deps(model, host, new InMemoryEventBus())).runTurn({
      threadId: 'vision-tool',
      turnId: 'run',
      userMessage: 'Inspect the page',
    });

    expect(requests).toHaveLength(2);
    expect(requests[1].messages.at(-1)).toEqual({
      role: 'tool',
      toolResults: [
        {
          toolCallId: 'screenshot-1',
          toolName: 'browser_screenshot',
          output: 'Screenshot captured.',
          images: [{ image: 'iVBORw0KGgo=', mediaType: 'image/png' }],
        },
      ],
    });
  });

  it('redacts secrets in tool output before the next model turn and session history', async () => {
    const requests: CoreModelRequest[] = [];
    let step = 0;
    const model: ModelClient = {
      stream(request): AsyncIterable<ModelStreamChunk> {
        requests.push(request);
        step += 1;
        return step === 1
          ? chunks(
              {
                type: 'tool_call',
                toolCallId: 'secret-read',
                toolName: 'filesystem.read',
                input: { path: '.env' },
              },
              { type: 'completed', stopReason: 'tool_calls' }
            )
          : chunks({ type: 'text_delta', text: 'done' }, { type: 'completed', stopReason: 'stop' });
      },
    };
    const secret = 'sk-ant-api03-AbCdEf0123456789ZyXwVuTs';
    const host: ToolHost = {
      async listTools() {
        return [{ name: 'filesystem.read', description: 'read', inputSchema: {} }];
      },
      async execute() {
        return {
          output: `API_KEY=${secret}\nAWS_ACCESS_KEY=AKIAIOSFODNN7EXAMPLE\nAuthorization: Bearer abcdef123456`,
        };
      },
    };
    const dependencies = deps(model, host, new InMemoryEventBus());

    await new AgentLoop(dependencies).runTurn({
      threadId: 'secret-redaction',
      turnId: 'run',
      userMessage: 'read the env file',
    });

    expect(requests).toHaveLength(2);
    const nextTurn = JSON.stringify(requests[1].messages.at(-1));
    expect(nextTurn).not.toContain(secret);
    expect(nextTurn).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(nextTurn).not.toContain('abcdef123456');
    expect(nextTurn).toContain('sk-[REDACTED]');
    expect(nextTurn).toContain('[REDACTED-AWS]');

    const persisted = dependencies.sessionStore.items.filter((item) => item.type === 'tool_result');
    expect(persisted).toHaveLength(1);
    expect(JSON.stringify(persisted)).not.toContain(secret);
  });

  it('passes thread, turn, cwd, and abort signal to tool discovery and execution', async () => {
    const contexts: unknown[] = [];
    let step = 0;
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        step += 1;
        return step === 1
          ? chunks(
              {
                type: 'tool_call',
                toolCallId: 'ctx-call',
                toolName: 'filesystem.read',
                input: {},
              },
              { type: 'completed', stopReason: 'tool_calls' }
            )
          : chunks({ type: 'completed', stopReason: 'stop' });
      },
    };
    const host: ToolHost = {
      async listTools(context) {
        contexts.push(context);
        return [{ name: 'filesystem.read', description: 'read', inputSchema: {} }];
      },
      async execute(_call, context) {
        contexts.push(context);
        return { output: 'ok' };
      },
    };
    const signal = new AbortController().signal;
    await new AgentLoop(deps(model, host, new InMemoryEventBus())).runTurn(
      {
        threadId: 'thread-context',
        turnId: 'turn-context',
        userMessage: 'read',
        cwd: '/workspace',
      },
      signal
    );

    expect(contexts).toEqual([
      expect.objectContaining({
        cwd: '/workspace',
        sessionId: 'thread-context',
        conversationId: 'thread-context',
        runId: 'turn-context',
        signal,
      }),
      expect.objectContaining({
        cwd: '/workspace',
        sessionId: 'thread-context',
        conversationId: 'thread-context',
        runId: 'turn-context',
        toolCallId: 'ctx-call',
        signal,
      }),
    ]);
  });

  it('enforces the step cap when the model never stops', async () => {
    let step = 0;
    const modelRequests: CoreModelRequest[] = [];
    const model: ModelClient = {
      stream(request): AsyncIterable<ModelStreamChunk> {
        modelRequests.push(request);
        // Vary the input each step so the storm breaker does NOT trip — isolates
        // the step-cap guard from the storm guard.
        step += 1;
        return chunks(
          {
            type: 'tool_call',
            toolCallId: `loop${step}`,
            toolName: 'filesystem.read',
            input: { n: step },
          },
          { type: 'completed', stopReason: 'tool_calls' }
        );
      },
    };
    const eventBus = new InMemoryEventBus();
    const toolHost = new FakeToolHost();
    const loop = new AgentLoop({ ...deps(model, toolHost, eventBus), maxSteps: 3 });

    const result = await loop.runTurn({ threadId: 's2', turnId: 'r2', userMessage: 'spin' });

    expect(result.stopReason).toBe('max_steps');
    expect(result.status).toBe('failed');
    expect(modelRequests.at(-1)?.tools).toEqual([]);
    expect(modelRequests.at(-1)?.systemPrompt).toContain('Finalization budget');
    expect(toolHost.calls).toHaveLength(2);
  });

  it('retries tool-free finalization when a model emits tool protocol as plain text', async () => {
    let step = 0;
    const modelRequests: CoreModelRequest[] = [];
    const model: ModelClient = {
      stream(request): AsyncIterable<ModelStreamChunk> {
        modelRequests.push(request);
        step += 1;
        if (step <= 2) {
          return chunks(
            {
              type: 'tool_call',
              toolCallId: `research-${step}`,
              toolName: 'filesystem.read',
              input: { path: `source-${step}.md` },
            },
            { type: 'completed', stopReason: 'tool_calls' }
          );
        }
        if (step === 3) {
          return chunks(
            {
              type: 'text_delta',
              text: '<｜｜DSML｜｜tool_calls><｜｜DSML｜｜invoke name="run_commands">more</｜｜DSML｜｜invoke></｜｜DSML｜｜tool_calls>',
            },
            { type: 'completed', stopReason: 'stop' }
          );
        }
        return chunks(
          { type: 'text_delta', text: '这是基于现有证据的自然语言总结。' },
          { type: 'completed', stopReason: 'stop' }
        );
      },
    };
    const eventBus = new InMemoryEventBus();
    const dependencies = {
      ...deps(model, new FakeToolHost(), eventBus),
      maxSteps: 4,
      synthesisReserveSteps: 2,
    };

    const result = await new AgentLoop(dependencies).runTurn({
      threadId: 'protocol-finalization',
      turnId: 'protocol-finalization-run',
      userMessage: '研究本地 Codex',
    });

    expect(result).toMatchObject({
      status: 'completed',
      stopReason: 'stop',
      text: '这是基于现有证据的自然语言总结。',
    });
    expect(modelRequests.slice(-2).map((request) => request.tools)).toEqual([[], []]);
    expect(
      eventBus.seen
        .filter(
          (event): event is Extract<RuntimeEvent, { type: 'assistant.delta' }> =>
            event.type === 'assistant.delta'
        )
        .map((event) => event.text)
    ).toEqual(['这是基于现有证据的自然语言总结。']);
    expect(
      dependencies.sessionStore.items
        .filter(
          (item): item is Extract<TurnItem, { type: 'assistant_text' }> =>
            item.type === 'assistant_text'
        )
        .map((item) => item.text)
    ).toEqual(['这是基于现有证据的自然语言总结。']);
  });

  it('allows only one retry for JSON tool protocol emitted during finalization', async () => {
    let step = 0;
    const modelRequests: CoreModelRequest[] = [];
    const model: ModelClient = {
      stream(request): AsyncIterable<ModelStreamChunk> {
        modelRequests.push(request);
        step += 1;
        if (step === 1) {
          return chunks(
            {
              type: 'tool_call',
              toolCallId: 'research-source',
              toolName: 'filesystem.read',
              input: { path: 'source.md' },
            },
            { type: 'completed', stopReason: 'tool_calls' }
          );
        }
        return chunks(
          {
            type: 'text_delta',
            text: '{"tool_calls":[{"function":{"name":"filesystem.read","arguments":"{}"}}]}',
          },
          { type: 'completed', stopReason: 'stop' }
        );
      },
    };
    const eventBus = new InMemoryEventBus();
    const dependencies = {
      ...deps(model, new FakeToolHost(), eventBus),
      maxSteps: 5,
      synthesisReserveSteps: 4,
    };

    const result = await new AgentLoop(dependencies).runTurn({
      threadId: 'json-protocol-finalization',
      turnId: 'json-protocol-finalization-run',
      userMessage: '研究本地 Agent',
    });

    expect(result).toMatchObject({ status: 'failed', stopReason: 'max_steps', text: '' });
    expect(modelRequests).toHaveLength(3);
    expect(modelRequests.slice(1).map((request) => request.tools)).toEqual([[], []]);
    expect(eventBus.seen.filter((event) => event.type === 'assistant.delta')).toHaveLength(0);
    expect(
      dependencies.sessionStore.items.filter((item) => item.type === 'assistant_text')
    ).toHaveLength(0);
  });

  it('does not promote tool-use narration to the terminal answer when synthesis is exhausted', async () => {
    let step = 0;
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        step += 1;
        return chunks(
          ...(step < 3
            ? ([{ type: 'text_delta', text: `正在检查第 ${step} 份资料。` }] as ModelStreamChunk[])
            : []),
          {
            type: 'tool_call',
            toolCallId: `research-${step}`,
            toolName: 'filesystem.read',
            input: { path: `source-${step}.md` },
          },
          { type: 'completed', stopReason: 'tool_calls' }
        );
      },
    };
    const dependencies = {
      ...deps(model, new FakeToolHost(), new InMemoryEventBus()),
      maxSteps: 3,
      synthesisReserveSteps: 1,
    };

    const result = await new AgentLoop(dependencies).runTurn({
      threadId: 'narration-budget',
      turnId: 'narration-budget-run',
      userMessage: '继续研究',
    });

    expect(result).toMatchObject({ status: 'failed', stopReason: 'max_steps', text: '' });
    expect(result.assistantMessageId).toBeUndefined();
    expect(
      dependencies.sessionStore.items.filter((item) => item.type === 'assistant_text')
    ).toHaveLength(0);
  });

  it('force-stops via the storm breaker on repeated identical calls', async () => {
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        // Always the SAME call+input → storm breaker must trip and cap the turn
        // well before the (large) step limit.
        return chunks(
          {
            type: 'tool_call',
            toolCallId: 'same',
            toolName: 'filesystem.read',
            input: { path: 'x' },
          },
          { type: 'completed', stopReason: 'tool_calls' }
        );
      },
    };
    const toolHost = new FakeToolHost();
    const eventBus = new InMemoryEventBus();
    const loop = new AgentLoop({
      ...deps(model, toolHost, eventBus),
      maxSteps: 100,
      maxStormSuppressions: 4,
    });

    const result = await loop.runTurn({ threadId: 's3', turnId: 'r3', userMessage: 'spin same' });

    expect(result.stopReason).toBe('tool_storm');
    expect(result.status).toBe('failed');
    // The breaker suppresses execution once tripped, so real tool runs stay bounded.
    expect(toolHost.calls.length).toBeLessThan(10);
  });

  it('clamps parallel tool concurrency to 1 when the capability profile disables it', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let step = 0;
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        step += 1;
        return step === 1
          ? chunks(
              { type: 'tool_call', toolCallId: 'r1', toolName: 'read_files', input: {} },
              { type: 'tool_call', toolCallId: 'r2', toolName: 'search_codebase', input: {} },
              { type: 'completed', stopReason: 'tool_calls' }
            )
          : chunks({ type: 'text_delta', text: 'done' }, { type: 'completed' });
      },
    };
    const host: ToolHost = {
      async listTools() {
        return [
          { name: 'read_files', description: 'read', inputSchema: {} },
          { name: 'search_codebase', description: 'search', inputSchema: {} },
        ];
      },
      async execute() {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return { output: 'ok' };
      },
    };
    const loop = new AgentLoop({
      ...deps(model, host, new InMemoryEventBus()),
      maxToolConcurrency: 4,
      declaredCapabilities: { supportsParallelToolCalls: false },
    });

    const result = await loop.runTurn({ threadId: 'serial', turnId: 'run', userMessage: 'read' });

    expect(result.status).toBe('completed');
    expect(maxInFlight).toBe(1);
  });

  it('drains queued mailbox messages into the model turn as user messages', async () => {
    const mailbox = new AgentMailboxBus();
    mailbox.send({ from: 'worker', to: 'main', content: 'background build finished' });
    const requests: CoreModelRequest[] = [];
    const model: ModelClient = {
      stream(request): AsyncIterable<ModelStreamChunk> {
        requests.push(request);
        return chunks({ type: 'completed', stopReason: 'stop' });
      },
    };
    const loop = new AgentLoop({
      ...deps(model, new FakeToolHost(), new InMemoryEventBus()),
      mailbox,
      agentId: 'main',
    });

    await loop.runTurn({ threadId: 'mailbox', turnId: 'run', userMessage: 'go' });

    const userTexts = requests[0].messages
      .filter((message) => message.role === 'user')
      .map((message) => message.text);
    expect(userTexts).toContainEqual(
      expect.stringContaining('[Agent message from worker]\nbackground build finished')
    );
    expect(mailbox.pendingCount('main')).toBe(0);
  });

  it('exposes a zero-latency heuristic SystemOneJudge by default', () => {
    const model: ModelClient = {
      stream: () => chunks({ type: 'completed', stopReason: 'stop' }),
    };
    const loop = new AgentLoop(deps(model, new FakeToolHost(), new InMemoryEventBus()));
    expect(loop.systemOneJudge.providerName).toBe('heuristic-local');
  });

  it('emits harness.profile.adapted once when runtime repairs downshift the capability profile', async () => {
    let step = 0;
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        step += 1;
        if (step === 1) {
          return chunks(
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
        if (step <= 3) {
          return chunks(
            {
              type: 'tool_call',
              toolCallId: `call-${step}`,
              toolName: 'filesystem.read',
              input: { path: `c${step}.txt` },
            },
            { type: 'completed', stopReason: 'tool_calls' }
          );
        }
        return chunks(
          { type: 'text_delta', text: 'done' },
          { type: 'completed', stopReason: 'stop' }
        );
      },
    };
    const eventBus = new InMemoryEventBus();
    const loop = new AgentLoop({
      ...deps(model, new FakeToolHost(), eventBus),
      wireFormat: 'openai-chat-completions',
    });

    const result = await loop.runTurn({
      threadId: 'profile-adapt',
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
      supportsParallelToolCalls: true,
      repairCount: 2,
      malformedErrorCount: 0,
    });
  });

  it('keeps executing tools when the SystemOne judge throws', async () => {
    let step = 0;
    const model: ModelClient = {
      stream(): AsyncIterable<ModelStreamChunk> {
        step += 1;
        return step === 1
          ? chunks(
              { type: 'tool_call', toolCallId: 't1', toolName: 'tool_0', input: { path: 'a' } },
              { type: 'completed', stopReason: 'tool_calls' }
            )
          : chunks({ type: 'text_delta', text: 'done' }, { type: 'completed', stopReason: 'stop' });
      },
    };
    const host: ToolHost = {
      async listTools() {
        return Array.from({ length: 20 }, (_, i) => ({
          name: `tool_${i}`,
          description: 'stub',
          inputSchema: {},
        }));
      },
      async execute() {
        return { output: 'ok' };
      },
    };
    const judge: SystemOneJudgePort = {
      providerName: 'broken-judge',
      noul: async () => {
        throw new Error('noul unavailable');
      },
      choice: async () => {
        throw new Error('choice unavailable');
      },
      score: async () => {
        throw new Error('score unavailable');
      },
    };
    const eventBus = new InMemoryEventBus();
    const loop = new AgentLoop({ ...deps(model, host, eventBus), systemOneJudge: judge });

    const result = await loop.runTurn({
      threadId: 'broken-judge',
      turnId: 'run',
      userMessage: 'take care of that item',
    });

    expect(result.status).toBe('completed');
    expect(eventBus.seen).toContainEqual(
      expect.objectContaining({ type: 'tool_call.finished', toolName: 'tool_0' })
    );
    const finished = eventBus.seen.find((event) => event.type === 'tool_call.finished');
    expect(finished).not.toHaveProperty('metadata');
  });
});
