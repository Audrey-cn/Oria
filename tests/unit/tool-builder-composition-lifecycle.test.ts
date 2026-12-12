import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTool, CoreModelRequest, ModelStreamChunk } from '@oria/agent-core';
import type { ToolBuilderPorts } from '../../electron/modules/tool-registry/tool-builder';

const mocks = vi.hoisted(() => ({
  root: '',
  url: 'https://sample.example/',
  tools: [] as AgentTool[],
  ports: undefined as ToolBuilderPorts | undefined,
  stream: vi.fn<(request: CoreModelRequest) => AsyncIterable<ModelStreamChunk>>(),
  createTask: vi.fn(),
  createToolsForContext: vi.fn<() => Promise<AgentTool[]>>(),
  worktrees: undefined as
    import('../../electron/modules/worktree/service').ManagedWorktreeService | undefined,
}));

vi.mock('electron', () => ({ app: { getPath: () => mocks.root } }));
vi.mock('../../electron/modules/automations/service', () => ({ automationService: {} }));
vi.mock('../../electron/modules/browser/browser-tools', () => ({
  buildBrowserAgentTools: () => mocks.tools,
}));
vi.mock('../../electron/modules/browser/service', () => ({
  browserRuntimeService: { isReady: () => true, getPageInfo: async () => ({ url: mocks.url }) },
}));
vi.mock('../../electron/modules/tool-registry/service', () => ({
  toolRegistryService: {
    setToolBuilderPorts: (ports: ToolBuilderPorts) => {
      mocks.ports = ports;
    },
    createToolsForContext: mocks.createToolsForContext,
  },
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: { sendToSession: vi.fn() },
}));
vi.mock('../../electron/modules/model-settings/service', () => ({
  modelSettingsService: {
    get: async () => ({ modelProvider: 'anthropic', modelName: 'claude-haiku-4-5', providers: {} }),
    getRuntimeConfig: async (providerId: string, modelId: string) => ({
      providerId,
      modelId,
      apiKey: 'unit-test',
    }),
  },
}));
vi.mock('../../electron/core/adapters/newcc-model-client', () => ({
  NewCcModelClient: class {
    stream = mocks.stream;
  },
}));
vi.mock('../../electron/modules/agent-bridge/sub-agent/coordinator', () => ({
  subAgentCoordinator: { createTask: mocks.createTask },
}));
vi.mock('../../electron/modules/worktree/default', () => ({
  getDefaultManagedWorktreeService: () => mocks.worktrees,
}));

async function* chunks(...items: ModelStreamChunk[]) {
  yield* items;
}

function tool(name: string, execute: AgentTool['execute']): AgentTool {
  return { name, description: name, inputSchema: { type: 'object' }, execute };
}

describe('production tool-builder composition', () => {
  beforeEach(async () => {
    mocks.root = await mkdtemp(path.join(os.tmpdir(), 'oria-composition-'));
    vi.resetModules();
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await rm(mocks.root, { recursive: true, force: true });
  });

  it('executes the wrapped browser tools from the model and stops before further actions on pause', async () => {
    const screenshot = Buffer.from('test screenshot');
    const navigate = vi.fn(async (input: unknown) => {
      mocks.url = (input as { url: string }).url;
      return 'Navigated';
    });
    const forbidden = vi.fn();
    mocks.tools = [
      tool('browser_navigate', navigate),
      tool('browser_screenshot', async () => ({
        output: 'Captured',
        images: [{ image: `data:image/png;base64,${screenshot.toString('base64')}` }],
      })),
      tool('run_commands', forbidden),
    ];
    mocks.stream
      .mockImplementationOnce((request) => {
        expect(request.tools?.map(({ name }) => name)).toEqual(
          expect.arrayContaining([
            'browser_read_reference',
            'browser_pause_for_user',
            'browser_navigate',
            'browser_screenshot',
          ])
        );
        expect(request.tools?.map(({ name }) => name)).not.toContain('run_commands');
        return chunks(
          {
            type: 'tool_call',
            toolCallId: 'site',
            toolName: 'browser_navigate',
            input: { url: 'https://sample.example/order' },
          },
          { type: 'tool_call', toolCallId: 'capture', toolName: 'browser_screenshot', input: {} },
          { type: 'completed', stopReason: 'tool_calls' }
        );
      })
      .mockImplementationOnce((request) => {
        expect(request.messages.flatMap((message) => message.toolResults ?? [])).toContainEqual(
          expect.objectContaining({
            toolCallId: 'capture',
            images: [{ image: `data:image/png;base64,${screenshot.toString('base64')}` }],
          })
        );
        return chunks(
          {
            type: 'tool_call',
            toolCallId: 'payment',
            toolName: 'browser_navigate',
            input: { url: 'https://checkout.stripe.com/pay' },
          },
          {
            type: 'tool_call',
            toolCallId: 'after-pause',
            toolName: 'browser_navigate',
            input: { url: 'https://another.example/' },
          },
          { type: 'completed', stopReason: 'tool_calls' }
        );
      })
      .mockImplementation(() => chunks({ type: 'completed', stopReason: 'stop' }));

    const { configureToolBuilderPorts } =
      await import('../../electron/app/tool-builder-composition');
    configureToolBuilderPorts();
    const result = await mocks.ports!.browserSubagent!.run({
      role: 'Order verifier',
      task: 'Check an order',
      completionCondition: 'Order inspected',
      parentSessionId: 'parent',
    });
    expect(result.status).toBe('paused_for_user');
    expect(result.hostFacts).toMatchObject({
      visitedOrigins: ['https://sample.example'],
      blockedOrigins: [expect.objectContaining({ origin: 'https://checkout.stripe.com' })],
      finalUrl: 'https://sample.example/order',
      pauseReason: 'PAYMENT_REQUIRED',
      evidenceScreenshots: [expect.objectContaining({ origin: 'https://sample.example' })],
    });
    expect(await readFile(result.hostFacts.latestScreenshotPath!)).toEqual(screenshot);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(forbidden).not.toHaveBeenCalled();
    expect(mocks.createTask).not.toHaveBeenCalled();
    expect(mocks.stream).toHaveBeenCalledTimes(2);
  });

  it('runs with filtered tools in a real managed Git worktree and removes the clean checkout', async () => {
    const repo = path.join(mocks.root, 'repo');
    execFileSync('git', ['init', repo]);
    await writeFile(path.join(repo, 'fixture.txt'), 'tracked');
    execFileSync('git', ['-C', repo, 'add', 'fixture.txt']);
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.email=test@example.test',
      '-c',
      'user.name=Test',
      'commit',
      '-m',
      'Fixture',
    ]);
    const { ManagedWorktreeService } = await import('../../electron/modules/worktree/service');
    mocks.worktrees = new ManagedWorktreeService({ managedRoot: path.join(mocks.root, 'managed') });
    let checkout: string | undefined;
    mocks.createToolsForContext.mockImplementation(async () => [
      tool('read_files', async () => 'read'),
      tool('edit_file', async () => 'write'),
      tool('mcp_demo_search', async () => 'mcp'),
      tool('run_browser_subagent', async () => 'delegate'),
    ]);
    mocks.stream.mockImplementationOnce((request) => {
      expect(request.tools?.map(({ name }) => name)).toEqual(['read_files']);
      return chunks(
        { type: 'text_delta', text: 'Reviewed' },
        { type: 'completed', stopReason: 'stop' }
      );
    });

    const { configureToolBuilderPorts } =
      await import('../../electron/app/tool-builder-composition');
    configureToolBuilderPorts();
    const originalCreate = mocks.worktrees.create.bind(mocks.worktrees);
    vi.spyOn(mocks.worktrees, 'create').mockImplementation(async (request) => {
      const binding = await originalCreate(request);
      checkout = binding.worktreeRoot;
      expect(await readFile(path.join(checkout, 'fixture.txt'), 'utf8')).toBe('tracked');
      return binding;
    });
    const options = { sessionId: 'parent', cwd: repo, signal: new AbortController().signal };
    const result = await mocks.ports!.orchestration!.runWorkflow(
      {
        kind: 'step',
        id: 'review',
        subagentType: 'reviewer',
        prompt: 'Review fixture',
        workspaceMode: 'worktree',
      },
      options
    );
    expect(result).toMatchObject({ status: 'complete', finalOutput: 'Reviewed' });
    expect(checkout).toBeDefined();
    expect(mocks.createToolsForContext).toHaveBeenCalledWith(
      checkout,
      expect.objectContaining({ projectRoot: checkout })
    );
    await expect(stat(checkout!)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(mocks.worktrees.list()).resolves.toEqual([]);
  });
});
