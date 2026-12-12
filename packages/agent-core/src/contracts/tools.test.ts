import { describe, expect, it } from 'vitest';
import * as tools from './tools';
import type {
  AgentTool,
  AgentToolContext,
  AgentToolDefinition,
  AgentToolExecutionContext,
  AgentToolResult,
  JsonSchema,
  ToolApprovalMetadata,
  ToolRisk,
  ToolRiskMetadata,
} from './tools';

describe('owned tool contracts', () => {
  it('describes JSON-schema tools, execution context, results, risk, and approval metadata', () => {
    expect(tools).toBeDefined();
    const risk: ToolRisk = 'dangerous';
    const riskMetadata: ToolRiskMetadata = {
      risk,
      category: 'write',
      reason: 'Writes change workspace files.',
    };
    const approval: ToolApprovalMetadata = {
      approved: false,
      reason: 'rejected',
    };
    const definition: AgentToolDefinition = {
      name: 'filesystem.write',
      description: 'Write a workspace file.',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
    };
    const nestedSchema: JsonSchema = {
      type: 'object',
      properties: {
        filters: {
          type: 'array',
          items: { enum: ['active', 'archived', null] },
        },
      },
    };
    // @ts-expect-error Date is not JSON-compatible schema data.
    const invalidSchema: JsonSchema = { generatedAt: new Date() };
    const context: AgentToolExecutionContext = {
      cwd: '/workspace',
      agentId: 'agent-1',
      runId: 'run-1',
      iteration: 2,
      toolCallId: 'call-1',
    };
    const result: AgentToolResult<{ written: boolean }> = {
      output: { written: true },
      metadata: { risk: riskMetadata, approval },
    };

    expect(definition.inputSchema).toMatchObject({ type: 'object', required: ['path', 'content'] });
    expect(nestedSchema).toMatchObject({ properties: { filters: { type: 'array' } } });
    expect(invalidSchema).toBeDefined();
    expect(context.cwd).toBe('/workspace');
    expect(result).toEqual({
      output: { written: true },
      metadata: {
        risk: { risk: 'dangerous', category: 'write', reason: 'Writes change workspace files.' },
        approval: { approved: false, reason: 'rejected' },
      },
    });
  });

  it('defines executable tools without depending on a third-party runtime contract', async () => {
    const updates: unknown[] = [];
    const context: AgentToolContext = {
      agentId: 'agent-1',
      iteration: 1,
      snapshot: { status: 'running' },
      emitUpdate: (update) => updates.push(update),
    };
    const tool: AgentTool<{ path: string }, { content: string }> = {
      name: 'read_files',
      description: 'Read one workspace file.',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
      timeoutMs: 30_000,
      retryable: true,
      maxRetries: 2,
      lifecycle: { completesRun: false },
      execute: (input, executionContext) => {
        executionContext.emitUpdate?.({ path: input.path });
        return { content: input.path };
      },
    };

    expect(await tool.execute({ path: 'README.md' }, context)).toEqual({ content: 'README.md' });
    expect(updates).toEqual([{ path: 'README.md' }]);
  });

  it('recognizes explicit rich results without requiring an image payload', () => {
    expect(
      tools.isAgentToolResult({
        output: 'temporarily unavailable',
        isError: true,
        metadata: {
          failure: {
            code: 'network',
            disposition: 'transient_retryable',
            retryable: true,
            message: 'temporarily unavailable',
          },
        },
      })
    ).toBe(true);
    expect(tools.isAgentToolResult({ output: 'ordinary domain object' })).toBe(false);
  });

  it.each([
    ['HTTP 401', 'authentication', 'fatal', false, 401],
    ['HTTP 403', 'authorization', 'fatal', false, 403],
    ['HTTP 408', 'timeout', 'transient_retryable', true, 408],
    ['HTTP 429', 'rate_limited', 'transient_retryable', true, 429],
    ['HTTP 500', 'upstream_unavailable', 'transient_retryable', true, 500],
    ['HTTP 503', 'upstream_unavailable', 'transient_retryable', true, 503],
  ] as const)(
    'classifies %s once for every runtime boundary',
    (message, code, disposition, retryable, httpStatus) => {
      expect(tools.classifyExecutionFailure(message)).toMatchObject({
        code,
        disposition,
        retryable,
        httpStatus,
        message,
      });
    }
  );

  it('does not mistake a duration for an HTTP status', () => {
    expect(tools.classifyExecutionFailure('Tool timed out after 503ms.')).toMatchObject({
      code: 'timeout',
      retryable: true,
    });
    expect(tools.classifyExecutionFailure('Tool timed out after 503ms.')).not.toHaveProperty(
      'httpStatus'
    );
  });
});
