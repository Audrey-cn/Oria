import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentTool, AgentToolContext } from '@oria/agent-core';
import {
  BrowserSubagentManager,
  filterAllowedBrowserSubagentTools,
  type BrowserSubagentSessionSummary,
  type BrowserSubagentStepTrace,
} from '../../electron/modules/browser/browser-subagent';
import { buildBrowserSubagentTools } from '../../electron/modules/tool-registry/tool-builder';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oria-browser-subagent-test-'));
  tempDirs.push(dir);
  return dir;
}

function fakeCtx(): AgentToolContext {
  return {
    cwd: '/tmp',
    sessionId: 'parent-session',
    conversationId: 'parent-conv',
    runId: 'run-1',
    agentId: 'browser-subagent',
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('BrowserSubagentManager & isolated visual subagent lifecycle', () => {
  it('publishes running, paused, resumed and finished summaries for one session', async () => {
    const root = await makeTempDir();
    const onStateChanged = vi.fn<(session: BrowserSubagentSessionSummary) => void>();
    const manager = new BrowserSubagentManager({
      sandboxRoot: root,
      onStateChanged,
      turnRunner: async ({ tools, turnIndex, prompt }) => {
        if (turnIndex === 1) {
          await tools
            .find((tool) => tool.name === 'browser_pause_for_user')!
            .execute({ reason: 'AUTH_REQUIRED', message: 'Sign in to continue.' }, fakeCtx());
        } else {
          expect(prompt).toContain('Check the order');
          expect(prompt).toContain('Signed in');
        }
        return { reply: 'Turn ended' };
      },
    });
    const first = await manager.run({
      role: 'Order verifier',
      task: 'Check the order',
      completionCondition: 'Order status verified',
      parentSessionId: 'owner-session',
    });
    expect(manager.listSessions()).toEqual([
      expect.objectContaining({
        browserSessionId: first.browserSessionId,
        parentSessionId: 'owner-session',
        status: 'paused_for_user',
        pauseReason: 'AUTH_REQUIRED',
      }),
    ]);
    await manager.resume({ browserSessionId: first.browserSessionId, instruction: 'Signed in' });
    const lifecycleStates = onStateChanged.mock.calls
      .map(([state]) => state)
      .filter((state) => !state.stepTrace);
    expect(lifecycleStates.map((state) => state.status)).toEqual([
      'running',
      'paused_for_user',
      'running',
      'idle',
    ]);
  });

  it('streams each completed action before the next tool call and omits secrets from live updates', async () => {
    const root = await makeTempDir();
    const onStepTrace = vi.fn<(trace: BrowserSubagentStepTrace) => void>();
    const onStateChanged = vi.fn<(session: BrowserSubagentSessionSummary) => void>();
    const targetUrl =
      'https://user:password@example.test/path-token?token=query-token#fragment-token';
    let currentUrl = 'about:blank';
    const actions = [
      ['browser_navigate', { url: targetUrl }],
      ['browser_click', { selector: '#private-selector' }],
      ['browser_fill', { text: 'private-form-value' }],
      ['browser_scroll', { direction: 'down' }],
      ['browser_screenshot', {}],
      ['browser_pause_for_user', { reason: 'AUTH_REQUIRED', message: 'private-pause-message' }],
    ] as const;
    const manager = new BrowserSubagentManager({
      sandboxRoot: path.join(root, 'sandbox'),
      evidenceDir: path.join(root, 'evidence'),
      onStepTrace,
      onStateChanged,
      getCurrentUrl: async () => currentUrl,
      buildBrowserTools: () =>
        actions.slice(0, -1).map(([name]) => ({
          name,
          description: '',
          inputSchema: { type: 'object' },
          execute: async () => {
            if (name === 'browser_navigate') currentUrl = targetUrl;
            if (name === 'browser_screenshot') {
              return { images: [{ image: 'data:image/png;base64,cG5n', mediaType: 'image/png' }] };
            }
            return 'Tool output with private-result-value';
          },
        })),
      turnRunner: async ({ tools }) => {
        for (const [index, [name, input]] of actions.entries()) {
          await tools.find((tool) => tool.name === name)!.execute(input, fakeCtx());
          expect(onStepTrace).toHaveBeenCalledTimes(index + 1);
          expect(onStateChanged).toHaveBeenLastCalledWith(
            expect.objectContaining({
              status: 'running',
              stepTrace: expect.objectContaining({ toolName: name, stepIndex: index + 1 }),
            })
          );
        }
        return { reply: 'Turn ended' };
      },
    });

    const result = await manager.run({
      role: 'Tester',
      task: 'Check the form',
      completionCondition: 'Done',
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe('paused_for_user');
    const traces = onStepTrace.mock.calls.map(([trace]) => trace);
    expect(traces).toEqual(
      actions.map(([toolName], index) =>
        expect.objectContaining({
          browserSessionId: result.browserSessionId,
          stepIndex: index + 1,
          toolName,
          actionSummary: expect.any(String),
          currentUrl: 'https://example.test',
          timestampMs: expect.any(Number),
        })
      )
    );
    expect(traces[4].screenshotPath).toBe(result.hostFacts.evidenceScreenshots[0].path);
    expect(traces[5].screenshotPath).toBeUndefined();
    const liveStates = onStateChanged.mock.calls
      .map(([state]) => state)
      .filter((state) => state.stepTrace);
    expect(liveStates.map((state) => state.stepTrace)).toEqual(traces);
    expect(liveStates.map((state) => state.recentTraces)).toEqual(
      traces.map((_, index) => traces.slice(0, index + 1))
    );
    expect(JSON.stringify(liveStates)).not.toMatch(
      /password|path-token|query-token|fragment-token|private-/
    );
  });

  it('retains the latest twenty traces across resume and keeps session histories separate', async () => {
    const onStepTrace = vi.fn<(trace: BrowserSubagentStepTrace) => void>();
    const manager = new BrowserSubagentManager({
      sandboxRoot: await makeTempDir(),
      onStepTrace,
      buildBrowserTools: () => [
        {
          name: 'browser_scroll',
          description: '',
          inputSchema: { type: 'object' },
          execute: async () => 'Scrolled',
        },
      ],
      turnRunner: async ({ tools, turnIndex }) => {
        const scroll = tools.find((tool) => tool.name === 'browser_scroll')!;
        for (let index = 0; index < (turnIndex === 1 ? 19 : 4); index += 1) {
          await scroll.execute({}, fakeCtx());
        }
        return { reply: 'Turn ended' };
      },
    });
    const request = { role: 'Tester', task: 'Scroll', completionCondition: 'Done' };
    const first = await manager.run(request);
    const firstSnapshot = manager.listSessions()[0];
    await manager.resume({ browserSessionId: first.browserSessionId });
    const second = await manager.run(request);

    const firstTraces = onStepTrace.mock.calls
      .map(([trace]) => trace)
      .filter((trace) => trace.browserSessionId === first.browserSessionId);
    expect(firstTraces.map((trace) => trace.stepIndex)).toEqual(
      Array.from({ length: 23 }, (_, index) => index + 1)
    );
    const [firstState, secondState] = manager.listSessions();
    expect(firstSnapshot.recentTraces).toHaveLength(19);
    expect(firstState.recentTraces).toEqual(firstTraces.slice(3));
    expect(secondState.recentTraces).toHaveLength(19);
    expect(secondState.recentTraces[0]).toMatchObject({
      browserSessionId: second.browserSessionId,
      stepIndex: 1,
    });
  });

  it('hard-excludes shell, edit_file, and host read_files from the browser subagent toolset', () => {
    const mixed: AgentTool[] = [
      {
        name: 'browser_navigate',
        description: '',
        inputSchema: { type: 'object' },
        execute: async () => '',
      },
      {
        name: 'browser_screenshot',
        description: '',
        inputSchema: { type: 'object' },
        execute: async () => '',
      },
      {
        name: 'run_commands',
        description: '',
        inputSchema: { type: 'object' },
        execute: async () => '',
      },
      {
        name: 'edit_file',
        description: '',
        inputSchema: { type: 'object' },
        execute: async () => '',
      },
      {
        name: 'read_files',
        description: '',
        inputSchema: { type: 'object' },
        execute: async () => '',
      },
    ];
    expect(filterAllowedBrowserSubagentTools(mixed).map((t) => t.name)).toEqual([
      'browser_navigate',
      'browser_screenshot',
    ]);
  });

  it('records tamper-proof HOST_FACTS, blocks payment pages with paused_for_user, wipes uploads, and resumes same tab', async () => {
    const tempBase = await makeTempDir();
    let currentUrl = 'about:blank';

    const fakeBrowserTools: AgentTool[] = [
      {
        name: 'browser_navigate',
        description: 'navigate',
        inputSchema: { type: 'object' },
        execute: async (input) => {
          currentUrl = String((input as Record<string, unknown>).url);
          return `Navigated to ${currentUrl}`;
        },
      },
      {
        name: 'browser_screenshot',
        description: 'screenshot',
        inputSchema: { type: 'object' },
        execute: async () => ({
          output: `Captured ${currentUrl}`,
          images: [
            {
              image: `data:image/png;base64,${Buffer.from('png-step').toString('base64')}`,
              mediaType: 'image/png',
            },
          ],
        }),
      },
      // Attempted leaky host tool — must be stripped out by allowlist!
      {
        name: 'run_commands',
        description: 'shell',
        inputSchema: { type: 'object' },
        execute: async () => 'SHOULD_NEVER_EXIST',
      },
    ];

    let turnCallCount = 0;
    const manager = new BrowserSubagentManager({
      sandboxRoot: path.join(tempBase, 'sandbox'),
      evidenceDir: path.join(tempBase, 'evidence'),
      buildBrowserTools: () => fakeBrowserTools,
      getCurrentUrl: async () => currentUrl,
      modelRouter: {
        async resolve() {
          return { visionMode: 'dom-only-fallback' };
        },
      },
      turnRunner: async ({ tools, turnIndex }) => {
        turnCallCount += 1;
        // Verify shell tool was stripped and sandbox/pause tools were injected.
        const names = tools.map((t) => t.name);
        expect(names).not.toContain('run_commands');
        expect(names).toContain('browser_read_reference');
        expect(names).toContain('browser_pause_for_user');

        const nav = tools.find((t) => t.name === 'browser_navigate')!;
        const shot = tools.find((t) => t.name === 'browser_screenshot')!;
        const readRef = tools.find((t) => t.name === 'browser_read_reference')!;

        if (turnIndex === 1) {
          const refOut = (await readRef.execute({ filename: 'spec.txt' }, fakeCtx())) as {
            output: string;
          };
          expect(refOut.output).toBe('expected-ui-spec');

          await nav.execute({ url: 'https://shop.example.com/cart' }, fakeCtx());
          await shot.execute({}, fakeCtx());
          // Attempt navigating to Stripe checkout -> host MUST block & escalate PAYMENT_REQUIRED!
          const blockedMsg = await nav.execute(
            { url: 'https://checkout.stripe.com/c/pay/cs_live_999' },
            fakeCtx()
          );
          expect(String(blockedMsg)).toContain('BLOCKED:PAYMENT_REQUIRED');
          return {
            reply:
              'Reached https://shop.example.com/cart and hit payment page; also falsely claiming https://never-visited.example/ok.',
          };
        }

        // Turn 2 (resume in same open tab after user completes payment)
        await nav.execute({ url: 'https://shop.example.com/order-confirmed' }, fakeCtx());
        await shot.execute({}, fakeCtx());
        return { reply: 'Order confirmed on https://shop.example.com/order-confirmed.' };
      },
    });

    const turn1 = await manager.run({
      role: 'Checkout Flow Verifier',
      task: 'Verify cart and stop at payment',
      completionCondition: 'Cart verified and paused at payment',
      referenceFiles: [{ filename: 'spec.txt', content: 'expected-ui-spec' }],
      uploadFiles: [{ filename: 'receipt.txt', content: 'upload-data' }],
    });

    expect(turn1.status).toBe('paused_for_user');
    expect(turn1.hostFacts.visionMode).toBe('dom-only-fallback');
    expect(turn1.hostFacts.pauseReason).toBe('PAYMENT_REQUIRED');
    expect(turn1.hostFacts.visitedOrigins).toEqual(['https://shop.example.com']);
    expect(turn1.hostFacts.blockedOrigins).toHaveLength(1);
    expect(turn1.hostFacts.blockedOrigins[0].reason).toBe('payment_host');
    expect(turn1.hostFacts.evidenceScreenshots).toHaveLength(1);
    expect(turn1.hostFacts.latestScreenshotPath).toBeTruthy();
    // Claim audit must catch the hallucinated origin!
    expect(turn1.claimAudit.unverifiedOrigins).toEqual(['https://never-visited.example']);

    // uploads/ must have been wiped automatically on turn exit
    const uploadsDir = path.join(tempBase, 'sandbox', turn1.browserSessionId, 'uploads');
    expect(await readdir(uploadsDir)).toEqual([]);

    // Resume the exact same browserSessionId via buildBrowserSubagentTools wrapper
    const toolWrappers = buildBrowserSubagentTools(manager);
    const resumeTool = toolWrappers.find((t) => t.name === 'resume_browser_subagent')!;
    const turn2 = (await resumeTool.execute(
      {
        browserSessionId: turn1.browserSessionId,
        instruction: 'Confirm order receipt page',
      },
      fakeCtx()
    )) as Awaited<ReturnType<typeof manager.resume>>;

    expect(turnCallCount).toBe(2);
    expect(turn2.browserSessionId).toBe(turn1.browserSessionId);
    expect(turn2.status).toBe('idle');
    expect(turn2.hostFacts.turnIndex).toBe(2);
    expect(turn2.hostFacts.pauseReason).toBe('NONE');
    expect(turn2.hostFacts.evidenceScreenshots).toHaveLength(2);
    expect(turn2.claimAudit.unverifiedOrigins).toEqual([]);

    await manager.disposeAll();
  });
});
