import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', whenReady: () => Promise.resolve() },
  BrowserWindow: class {},
}));
import { runKernelHandle } from '@electron/modules/agent-bridge/kernel';
import {
  buildWorkspaceContract,
  type AgentKernelInput,
  type AgentKernelRunHandle,
} from '@electron/modules/agent-bridge/kernel';
import type { AgentRunEventPayload } from '@electron/modules/agent-bridge/types';
import { toolRegistryService } from '@electron/modules/tool-registry';

async function* events(): AgentKernelRunHandle['events'] {
  yield { type: 'message:delta', content: 'hel' };
  yield { type: 'message:delta', content: 'lo' };
  yield {
    type: 'tool_call:start',
    toolUseId: 'tool-1',
    toolName: 'shell.run',
    input: { command: 'npm test' },
  };
  yield {
    type: 'tool_call:complete',
    toolUseId: 'tool-1',
    toolName: 'shell.run',
    output: 'ok',
  };
  yield { type: 'complete', text: 'hello' };
}

describe('runKernelHandle', () => {
  it('returns budget-limited text, metadata, and usage instead of throwing a generic error', async () => {
    async function* limitedEvents(): AgentKernelRunHandle['events'] {
      yield { type: 'message:complete', content: '当前证据支持的部分结论。' };
    }

    const result = await runKernelHandle(
      {
        runId: 'run-budget-limited',
        events: limitedEvents(),
        result: Promise.resolve({
          status: 'limited',
          text: '当前证据支持的部分结论。',
          metadata: {
            executionStatus: 'completed',
            outcomeStatus: 'budget_limited',
            usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, steps: 16 },
          },
        }),
      },
      {
        runId: 'run-budget-limited',
        stepIdFor: () => 'step:assistant',
        order: () => 1,
        emitRunEvent: () => undefined,
      }
    );

    expect(result).toEqual({
      text: '当前证据支持的部分结论。',
      metadata: expect.objectContaining({
        executionStatus: 'completed',
        outcomeStatus: 'budget_limited',
        usage: expect.objectContaining({ totalTokens: 120, steps: 16 }),
      }),
    });
  });

  it('keeps live narration out of an empty budget-limited terminal result', async () => {
    async function* limitedNarrationEvents(): AgentKernelRunHandle['events'] {
      yield { type: 'message:delta', content: '正在检查…' };
    }
    const streamed: string[] = [];

    const result = await runKernelHandle(
      {
        runId: 'run-limited-narration',
        events: limitedNarrationEvents(),
        result: Promise.resolve({
          status: 'limited',
          text: '',
          metadata: {
            executionStatus: 'completed',
            outcomeStatus: 'budget_limited',
          },
        }),
      },
      {
        runId: 'run-limited-narration',
        stepIdFor: () => 'step:assistant',
        order: () => 1,
        emitRunEvent: () => undefined,
        streamText: (text) => streamed.push(text),
      }
    );

    expect(streamed).toEqual(['正在检查…']);
    expect(result).toMatchObject({
      text: '',
      metadata: { outcomeStatus: 'budget_limited' },
    });
  });

  it('uses the latest kernel error when an error result omits its detail', async () => {
    async function* failedEvents(): AgentKernelRunHandle['events'] {
      yield { type: 'error', message: 'Model transport HTTP 400: invalid request body' };
      yield { type: 'complete', text: '' };
    }

    await expect(
      runKernelHandle(
        {
          runId: 'run-error-detail',
          events: failedEvents(),
          result: Promise.resolve({ status: 'error' }),
        },
        {
          runId: 'run-error-detail',
          stepIdFor: () => 'step:error',
          order: () => 1,
          emitRunEvent: () => undefined,
        }
      )
    ).rejects.toThrow('Model transport HTTP 400: invalid request body');
  });

  it('replaces an empty generic kernel failure with an actionable task-level error', async () => {
    async function* failedEvents(): AgentKernelRunHandle['events'] {
      yield { type: 'complete', text: '' };
    }

    await expect(
      runKernelHandle(
        {
          runId: 'run-empty-error',
          events: failedEvents(),
          result: Promise.resolve({ status: 'error' }),
        },
        {
          runId: 'run-empty-error',
          stepIdFor: () => 'step:error',
          order: () => 1,
          emitRunEvent: () => undefined,
        }
      )
    ).rejects.toMatchObject({
      name: 'KernelRuntimeError',
      code: 'unknown',
      retryable: false,
      message: expect.not.stringContaining('Kernel execution failed'),
    });
  });

  it('classifies authentication and rate-limit task failures with recovery guidance', async () => {
    const runFailure = async (runId: string, error: string) => {
      async function* failedEvents(): AgentKernelRunHandle['events'] {
        yield { type: 'complete', text: '' };
      }
      return runKernelHandle(
        {
          runId,
          events: failedEvents(),
          result: Promise.resolve({ status: 'error', error }),
        },
        {
          runId,
          stepIdFor: () => 'step:error',
          order: () => 1,
          emitRunEvent: () => undefined,
        }
      );
    };

    await expect(runFailure('run-auth', 'Model transport HTTP 401: bad key')).rejects.toMatchObject(
      {
        code: 'authentication',
        retryable: false,
        message: expect.stringContaining('API key'),
      }
    );
    await expect(
      runFailure('run-rate', 'Model transport HTTP 429: rate limited')
    ).rejects.toMatchObject({
      code: 'rate_limited',
      retryable: true,
      message: expect.stringContaining('rate limit'),
    });
  });

  it.each([
    ['HTTP 403', 'authorization', false, 403],
    ['HTTP 408', 'timeout', true, 408],
    ['HTTP 503', 'upstream_unavailable', true, 503],
  ] as const)(
    'reuses canonical %s classification for legacy kernel error text',
    async (detail, code, retryable, httpStatus) => {
      async function* failedEvents(): AgentKernelRunHandle['events'] {
        yield { type: 'complete', text: '' };
      }

      await expect(
        runKernelHandle(
          {
            runId: `kernel-${httpStatus}`,
            events: failedEvents(),
            result: Promise.resolve({ status: 'error', error: detail }),
          },
          {
            runId: `kernel-${httpStatus}`,
            stepIdFor: () => 'step:error',
            order: () => 1,
            emitRunEvent: () => undefined,
          }
        )
      ).rejects.toMatchObject({
        code,
        retryable,
        failure: {
          code,
          retryable,
          httpStatus,
          origin: 'model_provider',
        },
      });
    }
  );

  it('uses a structured kernel failure before legacy error text', async () => {
    async function* failedEvents(): AgentKernelRunHandle['events'] {
      yield { type: 'complete', text: '' };
    }

    await expect(
      runKernelHandle(
        {
          runId: 'kernel-structured-failure',
          events: failedEvents(),
          result: Promise.resolve({
            status: 'error',
            error: 'HTTP 408',
            failure: {
              code: 'authorization',
              disposition: 'fatal',
              retryable: false,
              message: 'HTTP 403',
              origin: 'model_provider',
              httpStatus: 403,
            },
          }),
        },
        {
          runId: 'kernel-structured-failure',
          stepIdFor: () => 'step:error',
          order: () => 1,
          emitRunEvent: () => undefined,
        }
      )
    ).rejects.toMatchObject({
      code: 'authorization',
      retryable: false,
      failure: { code: 'authorization', httpStatus: 403 },
    });
  });

  it('reports completed tool calls per run without cross-run contamination', async () => {
    const telemetryByRun = new Map<string, number>();

    const runWithTools = async (runId: string, toolUseIds: string[]) => {
      async function* toolEvents(): AgentKernelRunHandle['events'] {
        for (const toolUseId of toolUseIds) {
          yield {
            type: 'tool_call:complete',
            toolUseId,
            toolName: 'cua_get_window_state',
            output: 'ok',
          };
        }
        yield { type: 'complete', text: 'done' };
      }

      await runKernelHandle(
        {
          runId,
          events: toolEvents(),
          result: Promise.resolve({ status: 'complete', text: 'done' }),
        },
        {
          runId,
          stepIdFor: (event) =>
            'toolUseId' in event ? `step:${event.toolUseId}` : 'step:complete',
          order: () => 1,
          emitRunEvent: () => undefined,
          onTelemetry: ({ toolCallCount }: { toolCallCount: number }) => {
            telemetryByRun.set(runId, toolCallCount);
          },
        }
      );
    };

    await Promise.all([
      runWithTools('run-three-tools', ['tool-1', 'tool-2', 'tool-3']),
      runWithTools('run-one-tool', ['tool-4']),
    ]);

    expect(Object.fromEntries(telemetryByRun)).toEqual({
      'run-three-tools': 3,
      'run-one-tool': 1,
    });
  });

  it('emits only the final artifact for a direct editor write followed by run_commands mv', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-final-artifact-'));
    const temporaryPath = join(root, 'temporary.txt');
    const finalPath = join(root, 'final.txt');
    writeFileSync(finalPath, 'final contents');
    const runEvents: AgentRunEventPayload[] = [];

    async function* directToolEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'tool_call:start',
        toolUseId: 'write-1',
        toolName: 'editor',
        input: { path: temporaryPath, new_text: 'final contents' },
      };
      yield {
        type: 'tool_call:complete',
        toolUseId: 'write-1',
        toolName: 'editor',
        output: `File created successfully at: ${temporaryPath}`,
      };
      const command = `mv ${temporaryPath} ${finalPath}`;
      yield {
        type: 'tool_call:start',
        toolUseId: 'move-1',
        toolName: 'run_commands',
        input: { commands: [command] },
      };
      yield {
        type: 'tool_call:complete',
        toolUseId: 'move-1',
        toolName: 'run_commands',
        output: `${command}\nsuccess: true`,
      };
      yield { type: 'complete', text: 'done' };
    }

    try {
      await runKernelHandle(
        {
          runId: 'run-direct-final-artifact',
          events: directToolEvents(),
          result: Promise.resolve({ status: 'complete', text: 'done' }),
        },
        {
          runId: 'run-direct-final-artifact',
          stepIdFor: (event) =>
            event.type === 'artifact'
              ? `artifact:${event.value}`
              : 'toolUseId' in event
                ? `step:${event.toolUseId}`
                : 'step:complete',
          order: () => 1,
          emitRunEvent: (event) => runEvents.push(event),
        }
      );

      expect(runEvents.filter((event) => event.kind === 'artifact')).toEqual([
        expect.objectContaining({
          kind: 'artifact',
          title: 'final.txt',
          result: finalPath,
        }),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('emits a structured file artifact after a successful editor write', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-gateway-artifact-'));
    const filePath = join(root, '硬件配置信息.txt');
    writeFileSync(filePath, 'hardware report');
    const runEvents: AgentRunEventPayload[] = [];
    const sentInputs: AgentKernelInput[] = [];

    async function* editorEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-editor',
        toolName: 'editor',
        input: {
          path: filePath,
          new_text: 'hardware report',
        },
        risk: 'cautious',
        reason: 'Create the requested report.',
      };
      yield { type: 'complete', text: 'done' };
    }

    try {
      await runKernelHandle(
        {
          runId: 'run-editor-artifact',
          events: editorEvents(),
          result: Promise.resolve({ status: 'complete', text: 'done' }),
        },
        {
          runId: 'run-editor-artifact',
          stepIdFor: (event) =>
            event.type === 'artifact'
              ? `artifact:${event.value}`
              : 'toolUseId' in event
                ? `step:${event.toolUseId}`
                : 'step:complete',
          order: () => 1,
          emitRunEvent: (event) => runEvents.push(event),
          executeToolGatewayRequest: async () => ({ output: 'File created successfully.' }),
          sendKernelInput: async (input) => sentInputs.push(input),
        }
      );

      expect(runEvents).toContainEqual(
        expect.objectContaining({
          eventType: 'run:tool-result',
          kind: 'artifact',
          title: '硬件配置信息.txt',
          result: filePath,
          turnItem: expect.objectContaining({
            type: 'artifact',
            target: {
              type: 'file',
              value: filePath,
            },
          }),
        })
      );
      expect(sentInputs).toContainEqual(
        expect.objectContaining({ type: 'tool_result', toolUseId: 'tool-editor' })
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('maps kernel events, streams assistant text, and returns a legacy result shape', async () => {
    const runEvents: AgentRunEventPayload[] = [];
    const textDeltas: Array<{ text: string; accumulated?: string }> = [];

    const result = await runKernelHandle(
      {
        runId: 'run-1',
        events: events(),
        result: Promise.resolve({ status: 'complete', text: 'hello' }),
      },
      {
        runId: 'run-1',
        stepIdFor: (event) =>
          event.type.startsWith('tool_call') ? `step:${event.toolUseId}` : 'step:assistant',
        order: () => 7,
        emitRunEvent: (event) => runEvents.push(event),
        streamText: (text, accumulated) => textDeltas.push({ text, accumulated }),
      }
    );

    expect(result).toEqual({ text: 'hello' });
    expect(textDeltas).toEqual([
      { text: 'hel', accumulated: 'hel' },
      { text: 'lo', accumulated: 'hello' },
    ]);
    expect(runEvents).toEqual([
      expect.objectContaining({
        eventType: 'run:step:update',
        kind: 'assistant',
        stepId: 'step:assistant',
      }),
      expect.objectContaining({
        eventType: 'run:step:update',
        kind: 'assistant',
        stepId: 'step:assistant',
      }),
      expect.objectContaining({
        eventType: 'run:step:start',
        kind: 'tool',
        stepId: 'step:tool-1',
        toolName: 'shell.run',
      }),
      expect.objectContaining({
        eventType: 'run:step:complete',
        kind: 'tool',
        stepId: 'step:tool-1',
        toolName: 'shell.run',
        result: 'ok',
      }),
    ]);
  });

  it('keeps streamed assistant text when the kernel result only reports a stop reason', async () => {
    const textDeltas: Array<{ text: string; accumulated?: string }> = [];

    async function* stopReasonEvents(): AgentKernelRunHandle['events'] {
      yield { type: 'message:delta', content: 'o' };
      yield { type: 'message:delta', content: 'k' };
      yield { type: 'complete', text: 'end_turn' };
    }

    const result = await runKernelHandle(
      {
        runId: 'run-stop-reason',
        events: stopReasonEvents(),
        result: Promise.resolve({ status: 'complete', text: 'end_turn' }),
      },
      {
        runId: 'run-stop-reason',
        stepIdFor: () => 'step:assistant',
        order: () => 1,
        emitRunEvent: () => undefined,
        streamText: (text, accumulated) => textDeltas.push({ text, accumulated }),
      }
    );

    expect(result).toEqual({ text: 'ok' });
    expect(textDeltas).toEqual([
      { text: 'o', accumulated: 'o' },
      { text: 'k', accumulated: 'ok' },
    ]);
  });

  it('executes tool gateway requests and writes the result back to the kernel', async () => {
    const runEvents: AgentRunEventPayload[] = [];
    const sentInputs: AgentKernelInput[] = [];
    let releaseKernel: (() => void) | undefined;
    const toolResultWritten = new Promise<void>((resolve) => {
      releaseKernel = resolve;
    });

    async function* gatewayEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-1',
        toolName: 'filesystem.read',
        input: { path: 'AGENTS.md' },
        risk: 'safe',
        reason: 'Load instructions.',
      };
      await toolResultWritten;
      yield { type: 'complete', text: 'done' };
    }

    const result = await runKernelHandle(
      {
        runId: 'run-2',
        events: gatewayEvents(),
        result: Promise.resolve({ status: 'complete', text: 'done' }),
      },
      {
        runId: 'run-2',
        stepIdFor: () => 'step:tool-1',
        order: () => 3,
        emitRunEvent: (event) => runEvents.push(event),
        executeToolGatewayRequest: async (event) => ({
          output: `read ${event.input?.path ?? 'unknown'}`,
        }),
        sendKernelInput: async (input) => {
          sentInputs.push(input);
          releaseKernel?.();
        },
      }
    );

    expect(result).toEqual({ text: 'done' });
    expect(sentInputs).toEqual([
      {
        type: 'tool_result',
        toolUseId: 'tool-1',
        toolName: 'filesystem.read',
        output: 'read AGENTS.md',
      },
    ]);
    expect(runEvents).toEqual([
      expect.objectContaining({
        eventType: 'run:step:start',
        kind: 'tool-gateway',
        stepId: 'step:tool-1',
        toolName: 'filesystem.read',
      }),
      expect.objectContaining({
        eventType: 'run:step:complete',
        kind: 'tool',
        stepId: 'step:tool-1',
        toolName: 'filesystem.read',
        result: 'read AGENTS.md',
      }),
    ]);
  });

  it('forwards tool gateway output deltas back to the kernel while a tool is running', async () => {
    const runEvents: AgentRunEventPayload[] = [];
    const sentInputs: AgentKernelInput[] = [];
    let releaseKernel: (() => void) | undefined;
    const toolResultWritten = new Promise<void>((resolve) => {
      releaseKernel = resolve;
    });

    async function* gatewayEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-streaming',
        toolName: 'shell.run',
        input: { command: 'npm run dev' },
        risk: 'dangerous',
        reason: 'Start dev server.',
      };
      await toolResultWritten;
      yield { type: 'complete', text: 'done' };
    }

    const result = await runKernelHandle(
      {
        runId: 'run-streaming-tool',
        events: gatewayEvents(),
        result: Promise.resolve({ status: 'complete', text: 'done' }),
      },
      {
        runId: 'run-streaming-tool',
        stepIdFor: () => 'step:tool-streaming',
        order: () => 10,
        emitRunEvent: (event) => runEvents.push(event),
        executeToolGatewayRequest: async (_event, context) => {
          await context.onOutputDelta('booting\n', 'stdout');
          await context.onOutputDelta('ready\n', 'stdout');
          return {
            output: JSON.stringify({ stdout: 'booting\nready\n', stderr: '', exitCode: 0 }),
          };
        },
        sendKernelInput: async (input) => {
          sentInputs.push(input);
          if (input.type === 'tool_result') releaseKernel?.();
        },
      }
    );

    expect(result).toEqual({ text: 'done' });
    expect(sentInputs).toEqual([
      {
        type: 'tool_output_delta',
        toolUseId: 'tool-streaming',
        toolName: 'shell.run',
        outputDelta: 'booting\n',
        stream: 'stdout',
      },
      {
        type: 'tool_output_delta',
        toolUseId: 'tool-streaming',
        toolName: 'shell.run',
        outputDelta: 'ready\n',
        stream: 'stdout',
      },
      {
        type: 'tool_result',
        toolUseId: 'tool-streaming',
        toolName: 'shell.run',
        output: JSON.stringify({ stdout: 'booting\nready\n', stderr: '', exitCode: 0 }),
        error: undefined,
      },
    ]);
    expect(runEvents).toEqual([
      expect.objectContaining({
        eventType: 'run:step:start',
        kind: 'tool-gateway',
        stepId: 'step:tool-streaming',
      }),
      expect.objectContaining({
        eventType: 'run:step:update',
        kind: 'tool',
        stepId: 'step:tool-streaming',
        result: 'booting\n',
      }),
      expect.objectContaining({
        eventType: 'run:step:update',
        kind: 'tool',
        stepId: 'step:tool-streaming',
        result: 'ready\n',
      }),
      expect.objectContaining({
        eventType: 'run:step:complete',
        kind: 'tool',
        stepId: 'step:tool-streaming',
      }),
    ]);
  });

  it('processes tool gateway cancellation events while a shell tool is still running', async () => {
    const sentInputs: AgentKernelInput[] = [];
    const cancelledToolUseIds: string[] = [];
    let resolveCancelled: (() => void) | undefined;
    const cancelled = new Promise<void>((resolve) => {
      resolveCancelled = resolve;
    });

    async function* cancellableGatewayEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-long-running',
        toolName: 'shell.run',
        input: { command: 'npm run dev' },
        risk: 'dangerous',
        reason: 'Start dev server.',
      };
      yield {
        type: 'tool_gateway:cancel',
        toolUseId: 'tool-long-running',
        toolName: 'shell.run',
        reason: 'terminal/kill',
      } as never;
      await cancelled;
      yield { type: 'complete', text: 'done' };
    }

    const result = await runKernelHandle(
      {
        runId: 'run-cancellable-tool',
        events: cancellableGatewayEvents(),
        result: Promise.resolve({ status: 'complete', text: 'done' }),
      },
      {
        runId: 'run-cancellable-tool',
        stepIdFor: () => 'step:tool-long-running',
        order: () => 12,
        emitRunEvent: () => undefined,
        executeToolGatewayRequest: async () => {
          await cancelled;
          return {
            output: JSON.stringify({ status: 'cancelled', exitCode: null, stdout: '', stderr: '' }),
          };
        },
        sendKernelInput: async (input) => {
          sentInputs.push(input);
        },
        cancelToolGatewayRequest: async (event: { toolUseId: string }) => {
          cancelledToolUseIds.push(event.toolUseId);
          resolveCancelled?.();
        },
      } as never
    );

    expect(result).toEqual({ text: 'done' });
    expect(cancelledToolUseIds).toEqual(['tool-long-running']);
    expect(sentInputs).toEqual([
      {
        type: 'tool_result',
        toolUseId: 'tool-long-running',
        toolName: 'shell.run',
        output: JSON.stringify({ status: 'cancelled', exitCode: null, stdout: '', stderr: '' }),
        error: undefined,
      },
    ]);
  }, 1_000);

  it('writes a tool error back to the kernel when approval is rejected', async () => {
    const runEvents: AgentRunEventPayload[] = [];
    const sentInputs: AgentKernelInput[] = [];

    async function* gatewayEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-rejected',
        toolName: 'shell.run',
        input: { command: 'npm test' },
        risk: 'dangerous',
        reason: 'Needs confirmation.',
      };
      yield { type: 'complete', text: 'done' };
    }

    const result = await runKernelHandle(
      {
        runId: 'run-rejected',
        events: gatewayEvents(),
        result: Promise.resolve({ status: 'complete', text: 'done' }),
      },
      {
        runId: 'run-rejected',
        stepIdFor: () => 'step:tool-rejected',
        order: () => 4,
        emitRunEvent: (event) => runEvents.push(event),
        executeToolGatewayRequest: async () => ({
          error: 'Tool execution was not approved (rejected).',
        }),
        sendKernelInput: async (input) => {
          sentInputs.push(input);
        },
      }
    );

    expect(result).toEqual({ text: 'done' });
    expect(sentInputs).toEqual([
      {
        type: 'tool_result',
        toolUseId: 'tool-rejected',
        toolName: 'shell.run',
        output: undefined,
        error: 'Tool execution was not approved (rejected).',
      },
    ]);
    expect(runEvents).toEqual([
      expect.objectContaining({ eventType: 'run:step:start', kind: 'tool-gateway' }),
      expect.objectContaining({
        eventType: 'run:step:error',
        kind: 'tool',
        toolName: 'shell.run',
        error: 'Tool execution was not approved (rejected).',
      }),
    ]);
  });

  it('writes a blocked workspace boundary error back to the kernel', async () => {
    const sentInputs: AgentKernelInput[] = [];

    async function* gatewayEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-blocked',
        toolName: 'filesystem.read',
        input: { path: '.git/config' },
        risk: 'blocked',
        reason: 'Path is blocked by workspace contract.',
      };
      yield { type: 'complete', text: 'done' };
    }

    await runKernelHandle(
      {
        runId: 'run-blocked',
        events: gatewayEvents(),
        result: Promise.resolve({ status: 'complete', text: 'done' }),
      },
      {
        runId: 'run-blocked',
        stepIdFor: () => 'step:tool-blocked',
        order: () => 5,
        emitRunEvent: () => undefined,
        executeToolGatewayRequest: async (event) => ({
          error: `Tool request blocked by workspace contract: ${event.reason}`,
        }),
        sendKernelInput: async (input) => {
          sentInputs.push(input);
        },
      }
    );

    expect(sentInputs).toEqual([
      expect.objectContaining({
        type: 'tool_result',
        toolUseId: 'tool-blocked',
        toolName: 'filesystem.read',
        error: 'Tool request blocked by workspace contract: Path is blocked by workspace contract.',
      }),
    ]);
  });

  it('turns workspace contract violation tool output into a blocked gateway error', async () => {
    const runEvents: AgentRunEventPayload[] = [];
    const sentInputs: AgentKernelInput[] = [];

    async function* gatewayEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-disallowed',
        toolName: 'browser.open',
        input: { url: 'https://example.com' },
        risk: 'dangerous',
        reason: 'Open an external browser.',
      };
      yield { type: 'complete', text: 'done' };
    }

    await runKernelHandle(
      {
        runId: 'run-disallowed-tool',
        events: gatewayEvents(),
        result: Promise.resolve({ status: 'complete', text: 'done' }),
      },
      {
        runId: 'run-disallowed-tool',
        stepIdFor: () => 'step:tool-disallowed',
        order: () => 7,
        emitRunEvent: (event) => runEvents.push(event),
        executeToolGatewayRequest: async () => ({
          output:
            'Workspace contract violation: Tool is not allowed by workspace contract: browser.open',
        }),
        sendKernelInput: async (input) => {
          sentInputs.push(input);
        },
      }
    );

    expect(sentInputs).toEqual([
      expect.objectContaining({
        type: 'tool_result',
        toolUseId: 'tool-disallowed',
        toolName: 'browser.open',
        error:
          'Workspace contract violation: Tool is not allowed by workspace contract: browser.open',
      }),
    ]);
    expect(runEvents).toEqual([
      expect.objectContaining({ eventType: 'run:step:start', kind: 'tool-gateway' }),
      expect.objectContaining({
        eventType: 'run:step:error',
        kind: 'guardrail',
        toolName: 'browser.open',
        error:
          'Workspace contract violation: Tool is not allowed by workspace contract: browser.open',
      }),
    ]);
  });

  it('executes approval requests and writes the decision back to the kernel', async () => {
    const runEvents: AgentRunEventPayload[] = [];
    const sentInputs: AgentKernelInput[] = [];
    let releaseKernel: (() => void) | undefined;
    const approvalWritten = new Promise<void>((resolve) => {
      releaseKernel = resolve;
    });

    async function* approvalEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'approval_request',
        toolUseId: 'approval-1',
        toolName: 'shell.run',
        input: { command: 'npm test' },
        risk: 'dangerous',
        reason: 'External gateway requested permission.',
      };
      await approvalWritten;
      yield { type: 'complete', text: 'done' };
    }

    const result = await runKernelHandle(
      {
        runId: 'run-approval',
        events: approvalEvents(),
        result: Promise.resolve({ status: 'complete', text: 'done' }),
      },
      {
        runId: 'run-approval',
        stepIdFor: () => 'step:approval-1',
        order: () => 6,
        emitRunEvent: (event) => runEvents.push(event),
        executeApprovalRequest: async () => ({
          approved: true,
          reason: 'user',
        }),
        sendKernelInput: async (input) => {
          sentInputs.push(input);
          releaseKernel?.();
        },
      }
    );

    expect(result).toEqual({ text: 'done' });
    expect(sentInputs).toEqual([
      {
        type: 'approval',
        toolUseId: 'approval-1',
        approved: true,
        reason: 'user',
      },
    ]);
    expect(runEvents).toEqual([
      expect.objectContaining({
        eventType: 'run:step:start',
        kind: 'approval',
        stepId: 'step:approval-1',
      }),
      expect.objectContaining({
        eventType: 'run:step:complete',
        kind: 'approval',
        stepId: 'step:approval-1',
        result: 'user',
        status: 'complete',
        turnItem: expect.objectContaining({
          type: 'approval',
          phase: 'complete',
          status: 'complete',
          output: 'user',
        }),
      }),
    ]);
  });

  it('marks approval requests as errored when the decision is rejected', async () => {
    const runEvents: AgentRunEventPayload[] = [];
    const sentInputs: AgentKernelInput[] = [];
    let releaseKernel: (() => void) | undefined;
    const approvalWritten = new Promise<void>((resolve) => {
      releaseKernel = resolve;
    });

    async function* approvalEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'approval_request',
        toolUseId: 'approval-rejected',
        toolName: 'shell.run',
        input: { command: 'rm -rf dist' },
        risk: 'dangerous',
        reason: 'External gateway requested permission.',
      };
      await approvalWritten;
      yield { type: 'complete', text: 'stopped' };
    }

    const result = await runKernelHandle(
      {
        runId: 'run-approval-rejected',
        events: approvalEvents(),
        result: Promise.resolve({ status: 'complete', text: 'stopped' }),
      },
      {
        runId: 'run-approval-rejected',
        stepIdFor: () => 'step:approval-rejected',
        order: () => 8,
        emitRunEvent: (event) => runEvents.push(event),
        executeApprovalRequest: async () => ({
          approved: false,
          reason: 'rejected',
        }),
        sendKernelInput: async (input) => {
          sentInputs.push(input);
          releaseKernel?.();
        },
      }
    );

    expect(result).toEqual({ text: 'stopped' });
    expect(sentInputs).toEqual([
      {
        type: 'approval',
        toolUseId: 'approval-rejected',
        approved: false,
        reason: 'rejected',
      },
    ]);
    expect(runEvents).toEqual([
      expect.objectContaining({
        eventType: 'run:step:start',
        kind: 'approval',
        stepId: 'step:approval-rejected',
      }),
      expect.objectContaining({
        eventType: 'run:step:error',
        kind: 'approval',
        stepId: 'step:approval-rejected',
        error: 'rejected',
        status: 'error',
        turnItem: expect.objectContaining({
          type: 'approval',
          phase: 'error',
          status: 'error',
          output: 'rejected',
        }),
      }),
    ]);
  });

  it('emits a diff event when a tool gateway result includes a diff summary', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-gateway-diff-artifact-'));
    writeFileSync(join(root, 'notes.md'), 'after');
    const runEvents: AgentRunEventPayload[] = [];

    async function* gatewayEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-write',
        toolName: 'filesystem.write',
        input: { path: 'notes.md', content: 'after' },
        risk: 'cautious',
        reason: 'Write a file.',
      };
      yield { type: 'complete', text: 'done' };
    }

    await runKernelHandle(
      {
        runId: 'run-write-diff',
        events: gatewayEvents(),
        result: Promise.resolve({ status: 'complete', text: 'done' }),
      },
      {
        runId: 'run-write-diff',
        artifactBasePath: root,
        stepIdFor: (event) =>
          'toolUseId' in event && event.toolUseId ? `step:${event.toolUseId}` : 'step:diff',
        order: () => 9,
        emitRunEvent: (event) => runEvents.push(event),
        executeToolGatewayRequest: async () => ({
          output: JSON.stringify({
            status: 'written',
            path: 'notes.md',
            diffSummary: {
              hasChanges: true,
              fileCount: 1,
              additions: 1,
              deletions: 1,
              files: [{ path: 'notes.md', kind: 'modified', additions: 1, deletions: 1 }],
            },
          }),
        }),
        sendKernelInput: async () => undefined,
      }
    );

    expect(runEvents).toEqual([
      expect.objectContaining({ kind: 'tool-gateway' }),
      expect.objectContaining({ kind: 'tool', toolName: 'filesystem.write' }),
      expect.objectContaining({
        eventType: 'run:diff',
        kind: 'diff',
        diffSummary: expect.objectContaining({
          hasChanges: true,
          fileCount: 1,
          additions: 1,
          deletions: 1,
        }),
      }),
      expect.objectContaining({
        eventType: 'run:tool-result',
        kind: 'artifact',
        result: join(root, 'notes.md'),
      }),
    ]);
    rmSync(root, { recursive: true, force: true });
  });

  it('closes external gateway requests through real New CC filesystem, shell, and memory tools', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-kernel-runtime-'));
    writeFileSync(join(root, 'AGENTS.md'), 'Runtime rules', 'utf-8');
    toolRegistryService.setActiveWorkspaceContract(buildWorkspaceContract(root));
    toolRegistryService.setActiveSessionId('session-runtime');
    toolRegistryService.setProposalLedgerRootPath(root);
    toolRegistryService.setRunModeWorkspaceCompatibilityPort(async (workspaceMode) => ({
      workspaceMode,
    }));
    await toolRegistryService.setRunMode('free');

    const sentInputs: AgentKernelInput[] = [];
    const requestedTools = ['filesystem.read', 'shell.run', 'memory.propose'];

    async function* gatewayEvents(): AgentKernelRunHandle['events'] {
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-read',
        toolName: 'filesystem.read',
        input: { path: 'AGENTS.md' },
        risk: 'safe',
        reason: 'Read instructions.',
      };
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-shell',
        toolName: 'shell.run',
        input: { command: 'printf runtime-shell', cwd: root },
        risk: 'dangerous',
        reason: 'Run a controlled command.',
      };
      yield {
        type: 'tool_gateway:request',
        toolUseId: 'tool-memory',
        toolName: 'memory.propose',
        input: {
          scope: 'project',
          content: 'Runtime gateway can execute New CC tools.',
          reason: 'External gateway integration.',
        },
        risk: 'safe',
        reason: 'Record memory proposal.',
      };
      yield { type: 'complete', text: 'done' };
    }

    try {
      const result = await runKernelHandle(
        {
          runId: 'run-real-gateway',
          events: gatewayEvents(),
          result: Promise.resolve({ status: 'complete', text: 'done' }),
        },
        {
          runId: 'run-real-gateway',
          stepIdFor: (event) =>
            'toolUseId' in event && event.toolUseId ? `step:${event.toolUseId}` : 'step:complete',
          order: () => 1,
          emitRunEvent: () => undefined,
          executeToolGatewayRequest: async (event) => {
            const input = event.input ?? {};
            const approval = await toolRegistryService.requestApprovalForExecution(
              'session-runtime',
              event.toolName,
              input,
              {
                runId: 'run-real-gateway',
                requestId: `permission:run-real-gateway:${event.toolUseId}`,
                toolCallId: event.toolUseId,
                workspaceRoot: root,
              }
            );
            if (!approval.authorizedExecution || !approval.authorizationClaims) {
              return { error: 'Approval did not produce an authorization token.' };
            }
            return {
              output: await toolRegistryService.executeToolCall(
                event.toolName,
                input,
                approval.authorizedExecution,
                approval.authorizationClaims
              ),
            };
          },
          sendKernelInput: async (input) => {
            sentInputs.push(input);
          },
        }
      );

      expect(result).toEqual({ text: 'done' });
      expect(sentInputs.map((input) => ('toolName' in input ? input.toolName : undefined))).toEqual(
        requestedTools
      );
      expect(JSON.stringify(sentInputs[0])).toContain('Runtime rules');
      expect(JSON.stringify(sentInputs[1])).toContain('runtime-shell');
      const memoryOutput =
        sentInputs[2].type === 'tool_result' && typeof sentInputs[2].output === 'string'
          ? JSON.parse(sentInputs[2].output)
          : undefined;
      expect(memoryOutput).toMatchObject({ status: 'pending', kind: 'memory', scope: 'project' });
    } finally {
      toolRegistryService.setActiveWorkspaceContract(null);
      toolRegistryService.setActiveSessionId(null);
      toolRegistryService.setProposalLedgerRootPath(undefined);
      if (existsSync(root)) rmSync(root, { recursive: true, force: true });
    }
  });
});
