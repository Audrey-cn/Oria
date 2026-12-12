import { describe, expect, it } from 'vitest';
import { kernelEventToRunEvent } from '@electron/modules/agent-bridge/kernel';

const base = {
  runId: 'run-1',
  stepId: 'step-1',
  order: 4,
};

describe('kernelEventToRunEvent', () => {
  it('maps assistant message deltas into run step updates', () => {
    const event = kernelEventToRunEvent(
      {
        type: 'message:delta',
        content: 'hello',
        runtimeEventMeta: {
          seq: 3,
          at: '2026-07-23T01:02:03.004Z',
          turnId: 'turn-1',
        },
      },
      base
    );

    expect(event).toMatchObject({
      eventType: 'run:step:update',
      runId: 'run-1',
      stepId: 'step-1',
      order: 4,
      kind: 'assistant',
      status: 'running',
      title: 'Assistant response',
      id: 'runtime:run-1:turn-1:3',
      timestamp: '2026-07-23T01:02:03.004Z',
      runtimeEventMeta: {
        seq: 3,
        at: '2026-07-23T01:02:03.004Z',
        turnId: 'turn-1',
      },
      turnItem: {
        type: 'assistant-message',
        phase: 'delta',
        contentDelta: 'hello',
      },
    });
  });

  it('keeps fixed-clock continuation identities distinct and preserves fallback behavior', () => {
    const first = kernelEventToRunEvent(
      {
        type: 'message:delta',
        content: 'a',
        runtimeEventMeta: { seq: 1, at: '2026-07-23T01:02:03.004Z', turnId: 'run-1' },
      },
      base
    );
    const resumed = kernelEventToRunEvent(
      {
        type: 'message:delta',
        content: 'b',
        runtimeEventMeta: {
          seq: 1,
          at: '2026-07-23T01:02:03.004Z',
          turnId: 'run-1:resume:1',
        },
      },
      base
    );
    const external = kernelEventToRunEvent({ type: 'message:delta', content: 'c' }, base);

    expect(first.id).toBe('runtime:run-1:run-1:1');
    expect(resumed.id).toBe('runtime:run-1:run-1:resume:1:1');
    expect(resumed.id).not.toBe(first.id);
    expect(external.id).toBeUndefined();
    expect(external.timestamp).toBeUndefined();
  });

  it('maps tool calls with structured input metadata', () => {
    const event = kernelEventToRunEvent(
      {
        type: 'tool_call:start',
        toolUseId: 'tool-1',
        toolName: 'shell.run',
        input: { command: 'npm test' },
      },
      base
    );

    expect(event).toMatchObject({
      eventType: 'run:step:start',
      kind: 'tool',
      status: 'running',
      title: 'shell.run',
      toolUseId: 'tool-1',
      toolName: 'shell.run',
      input: { command: 'npm test' },
      turnItem: {
        type: 'tool',
        phase: 'start',
        title: 'shell.run',
      },
    });
  });

  it('maps tool errors into visible turn items', () => {
    const event = kernelEventToRunEvent(
      {
        type: 'tool_call:error',
        toolUseId: 'tool-1',
        toolName: 'write_file',
        error: 'Workspace contract violation: Path is blocked',
        failure: {
          code: 'policy_denied',
          disposition: 'blocked',
          retryable: false,
          message: 'Workspace contract violation: Path is blocked',
          origin: 'policy',
        },
      },
      base
    );

    expect(event).toMatchObject({
      eventType: 'run:step:error',
      kind: 'tool',
      status: 'error',
      title: 'write_file',
      error: 'Workspace contract violation: Path is blocked',
      failure: {
        code: 'policy_denied',
        disposition: 'blocked',
        retryable: false,
        origin: 'policy',
      },
      turnItem: {
        type: 'tool',
        phase: 'error',
        status: 'error',
        title: 'write_file',
        output: 'Workspace contract violation: Path is blocked',
      },
    });
  });

  it('maps usage and error events without losing structured data', () => {
    expect(
      kernelEventToRunEvent(
        {
          type: 'usage',
          inputTokens: 12,
          outputTokens: 34,
          cacheReadTokens: 5,
          cacheWriteTokens: 2,
          modelContextWindow: 128_000,
        },
        base
      )
    ).toMatchObject({
      eventType: 'run:tool-result',
      kind: 'usage',
      status: 'complete',
      input: { inputTokens: 12, outputTokens: 34 },
      tokenUsage: {
        inputTokens: 12,
        outputTokens: 34,
        totalTokens: 46,
        cachedInputTokens: 5,
        cacheWriteInputTokens: 2,
        modelContextWindow: 128_000,
        source: 'provider',
      },
      result: 'Input 12 tokens, output 34 tokens',
    });

    expect(
      kernelEventToRunEvent(
        {
          type: 'error',
          message: 'boom',
        },
        base
      )
    ).toMatchObject({
      eventType: 'run:step:error',
      kind: 'error',
      status: 'error',
      title: 'Kernel error',
      error: 'boom',
    });
  });

  it('persists provider call identity and terminal outcome as structured evidence', () => {
    expect(
      kernelEventToRunEvent(
        { type: 'model_call:start', modelCallId: 'model-call-1', attempt: 1 },
        base
      )
    ).toMatchObject({
      kind: 'model-call',
      status: 'running',
      input: { modelCallId: 'model-call-1', attempt: 1, phase: 'start' },
    });
    expect(
      kernelEventToRunEvent(
        {
          type: 'model_call:complete',
          modelCallId: 'model-call-1',
          attempt: 1,
          outcome: 'error',
        },
        base
      )
    ).toMatchObject({
      kind: 'model-call',
      status: 'error',
      input: {
        modelCallId: 'model-call-1',
        attempt: 1,
        phase: 'complete',
        outcome: 'error',
      },
    });
    expect(
      kernelEventToRunEvent({ type: 'complete', text: 'failed', stopReason: 'error' }, base)
    ).toMatchObject({
      kind: 'complete',
      status: 'error',
      input: { stopReason: 'error' },
    });
  });

  it('maps Hermes tool gateway requests as explicit pending tool events', () => {
    const event = kernelEventToRunEvent(
      {
        type: 'tool_gateway:request',
        toolUseId: 'tool-gateway-1',
        toolName: 'filesystem.read',
        input: { path: 'AGENTS.md' },
        risk: 'safe',
        reason: 'Load project instructions.',
      },
      { ...base, kernelId: 'oriaCore' }
    );

    expect(event).toMatchObject({
      eventType: 'run:step:start',
      kind: 'tool-gateway',
      title: 'filesystem.read',
      detail: 'Load project instructions.',
      input: {
        path: 'AGENTS.md',
        risk: 'safe',
        kernelId: 'oriaCore',
      },
      status: 'running',
      toolUseId: 'tool-gateway-1',
      toolName: 'filesystem.read',
    });
  });

  it('maps approval requests into visible turn items', () => {
    const event = kernelEventToRunEvent(
      {
        type: 'approval_request',
        toolUseId: 'approval-1',
        toolName: 'shell.run',
        input: { command: 'npm test' },
        risk: 'dangerous',
        reason: 'External gateway requested permission.',
      },
      base
    );

    expect(event).toMatchObject({
      eventType: 'run:step:start',
      kind: 'approval',
      status: 'running',
      title: 'shell.run',
      detail: 'External gateway requested permission.',
      toolUseId: 'approval-1',
      toolName: 'shell.run',
      turnItem: {
        type: 'approval',
        phase: 'start',
        title: 'shell.run',
        content: 'External gateway requested permission.',
        status: 'running',
      },
    });
  });

  it('maps external tool gateway cancellation as a completed tool event', () => {
    const event = kernelEventToRunEvent(
      {
        type: 'tool_gateway:cancel',
        toolUseId: 'tool-gateway-1',
        toolName: 'filesystem.read',
        reason: 'User cancelled.',
      },
      { ...base, kernelId: 'oriaCore' }
    );

    expect(event).toMatchObject({
      eventType: 'run:step:complete',
      kind: 'tool-gateway',
      title: 'filesystem.read',
      detail: 'User cancelled.',
      status: 'complete',
      toolUseId: 'tool-gateway-1',
      toolName: 'filesystem.read',
      turnItem: {
        type: 'tool',
        phase: 'complete',
        title: 'filesystem.read',
        output: 'User cancelled.',
        status: 'complete',
      },
    });
  });
});
