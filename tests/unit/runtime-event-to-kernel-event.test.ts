import { describe, expect, it } from 'vitest';
import { runtimeEventToKernelEvents } from '@electron/core/mapping/runtime-event-to-kernel-event';

describe('runtimeEventToKernelEvents reasoning lifecycle', () => {
  it('maps reasoning start, delta, and complete events without losing content', () => {
    expect(runtimeEventToKernelEvents({ type: 'assistant.reasoning.start' })).toEqual([
      { type: 'reasoning:start' },
    ]);
    expect(
      runtimeEventToKernelEvents({ type: 'assistant.reasoning.delta', text: 'checking' })
    ).toEqual([{ type: 'reasoning:delta', content: 'checking' }]);
    expect(
      runtimeEventToKernelEvents({ type: 'assistant.reasoning.complete', text: 'checking files' })
    ).toEqual([{ type: 'reasoning:complete', content: 'checking files' }]);
  });

  it('preserves runtime ordering metadata for the display-event boundary', () => {
    expect(
      runtimeEventToKernelEvents({
        type: 'tool_call.started',
        toolCallId: 'tool-1',
        toolName: 'read_files',
        input: { paths: ['README.md'] },
        seq: 7,
        at: '2026-07-23T01:02:03.004Z',
        turnId: 'turn-1',
      })
    ).toEqual([
      {
        type: 'tool_call:start',
        toolUseId: 'tool-1',
        toolName: 'read_files',
        input: { paths: ['README.md'] },
        runtimeEventMeta: {
          seq: 7,
          at: '2026-07-23T01:02:03.004Z',
          turnId: 'turn-1',
        },
      },
    ]);
  });

  it('projects a pending native skill.propose result into the existing proposal event', () => {
    expect(
      runtimeEventToKernelEvents({
        type: 'tool_call.finished',
        toolCallId: 'tool-skill',
        toolName: 'skill.propose',
        output: JSON.stringify({
          id: 'proposal-skill-1',
          kind: 'skill',
          status: 'pending',
          name: 'reviewed-workflow',
          content: 'Use the focused verification command.',
          reason: 'The workflow repeated successfully.',
        }),
      })
    ).toEqual([
      {
        type: 'tool_call:complete',
        toolUseId: 'tool-skill',
        toolName: 'skill.propose',
        output: expect.any(String),
      },
      {
        type: 'skill_proposal',
        proposalId: 'proposal-skill-1',
        name: 'reviewed-workflow',
        content: 'Use the focused verification command.',
        reason: 'The workflow repeated successfully.',
      },
    ]);
  });

  it('preserves structured tool failures at the kernel boundary', () => {
    expect(
      runtimeEventToKernelEvents({
        type: 'tool_call.finished',
        toolCallId: 'tool-failed',
        toolName: 'fetch_web_content',
        output: 'HTTP 503',
        isError: true,
        metadata: {
          failure: {
            code: 'upstream_unavailable',
            disposition: 'transient_retryable',
            retryable: true,
            message: 'HTTP 503',
            origin: 'tool_upstream',
            httpStatus: 503,
          },
        },
      })
    ).toEqual([
      {
        type: 'tool_call:error',
        toolUseId: 'tool-failed',
        toolName: 'fetch_web_content',
        error: 'HTTP 503',
        failure: {
          code: 'upstream_unavailable',
          disposition: 'transient_retryable',
          retryable: true,
          message: 'HTTP 503',
          origin: 'tool_upstream',
          httpStatus: 503,
        },
      },
    ]);
  });

  it('maps stable provider call attempts and truthful terminal reasons', () => {
    expect(
      runtimeEventToKernelEvents({
        type: 'model_call.started',
        modelCallId: 'model-call-1',
        attempt: 1,
      })
    ).toEqual([{ type: 'model_call:start', modelCallId: 'model-call-1', attempt: 1 }]);
    expect(
      runtimeEventToKernelEvents({
        type: 'model_call.completed',
        modelCallId: 'model-call-1',
        attempt: 1,
        outcome: 'error',
      })
    ).toEqual([
      {
        type: 'model_call:complete',
        modelCallId: 'model-call-1',
        attempt: 1,
        outcome: 'error',
      },
    ]);
    expect(
      runtimeEventToKernelEvents({
        type: 'turn.completed',
        turnId: 'turn-1',
        text: 'Agent execution failed: synthetic',
        stopReason: 'error',
      })
    ).toEqual([
      {
        type: 'complete',
        text: 'Agent execution failed: synthetic',
        stopReason: 'error',
      },
    ]);
  });
});
