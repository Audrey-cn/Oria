import { describe, expect, it, vi } from 'vitest';
import type { ModelClient, ModelStreamChunk } from '../ports/model-client';
import { evaluateGoal } from './goal-evaluator';

describe('evaluateGoal', () => {
  const verdict = '{"met":true,"reason":"verified"}';
  const judge = (chunks: ModelStreamChunk[], signal?: AbortSignal) =>
    evaluateGoal(
      {
        async *stream() {
          yield* chunks;
        },
      },
      'finish',
      'partial',
      signal
    );

  it.each(['max_tokens', 'aborted', 'tool_calls', 'error', undefined] as const)(
    'requires normal completion even when the last JSON looks complete (%s)',
    async (stopReason) => {
      const chunks: ModelStreamChunk[] = [{ type: 'text_delta', text: verdict }];
      if (stopReason) chunks.push({ type: 'completed', stopReason });
      await expect(judge(chunks)).resolves.toMatchObject({ status: 'unknown' });
    }
  );

  it.each([
    '<think>' + verdict,
    verdict + verdict,
    '{"met":false,"met":true,"reason":"conflicting verdicts"}',
    '{"met":true,"reason":" "}',
    '{"met":false,"reason":"waiting","nextStep":["bad"]}',
    'private malformed material',
  ])('does not accept or echo hidden or invalid judgments (%s)', async (text) => {
    const result = await judge([
      { type: 'text_delta', text },
      { type: 'completed', stopReason: 'stop' },
    ]);
    expect(result.status).toBe('unknown');
    expect(result.reason).not.toContain(text);
  });

  it('allows one fenced JSON verdict, accounts for cancellation, and refuses tool output', async () => {
    const chunks: ModelStreamChunk[] = [
      { type: 'text_delta', text: '```json\n' + verdict + '\n```' },
      { type: 'completed', stopReason: 'stop' },
    ];
    await expect(judge(chunks)).resolves.toMatchObject({ status: 'met' });
    await expect(judge(chunks, AbortSignal.abort())).resolves.toMatchObject({ status: 'unknown' });
    await expect(
      judge([{ type: 'tool_call', toolName: 'write', toolCallId: '1', input: {} }, ...chunks])
    ).resolves.toMatchObject({ status: 'unknown' });
  });

  it('reports evaluator usage to the owning run', async () => {
    const model: ModelClient = {
      async *stream(): AsyncIterable<ModelStreamChunk> {
        yield {
          type: 'usage',
          inputTokens: 41,
          outputTokens: 7,
          cacheReadTokens: 11,
          cacheWriteTokens: 3,
        };
        yield { type: 'text_delta', text: '{"met":true,"reason":"done"}' };
        yield { type: 'completed', stopReason: 'stop' };
      },
    };
    const onUsage = vi.fn();

    await expect(evaluateGoal(model, 'finish', 'done', undefined, onUsage)).resolves.toMatchObject({
      met: true,
    });
    expect(onUsage).toHaveBeenCalledWith({
      inputTokens: 41,
      outputTokens: 7,
      cacheReadTokens: 11,
      cacheWriteTokens: 3,
    });
  });

  it.each([
    {
      name: 'provider error',
      chunks: [{ type: 'completed' as const, stopReason: 'error' as const }],
    },
    {
      name: 'empty response',
      chunks: [{ type: 'completed' as const, stopReason: 'stop' as const }],
    },
    {
      name: 'unparseable response',
      chunks: [
        { type: 'text_delta' as const, text: 'I cannot determine this reliably.' },
        { type: 'completed' as const, stopReason: 'stop' as const },
      ],
    },
  ])('returns unknown instead of continuing on $name', async ({ chunks }) => {
    const model: ModelClient = {
      async *stream(): AsyncIterable<ModelStreamChunk> {
        for (const chunk of chunks) yield chunk;
      },
    };

    await expect(evaluateGoal(model, 'finish', 'partial')).resolves.toMatchObject({
      status: 'unknown',
    });
  });

  it('uses the most recent end of a long agent output when evaluating completion', async () => {
    let prompt = '';
    const model: ModelClient = {
      async *stream(request): AsyncIterable<ModelStreamChunk> {
        prompt = request.messages[0]?.text ?? '';
        yield { type: 'text_delta', text: '{"met":true,"reason":"verified"}' };
        yield { type: 'completed', stopReason: 'stop' };
      },
    };

    await evaluateGoal(model, 'finish', `${'old context '.repeat(500)}LATEST VERIFICATION PASSED`);

    expect(prompt).toContain('LATEST VERIFICATION PASSED');
  });
});
