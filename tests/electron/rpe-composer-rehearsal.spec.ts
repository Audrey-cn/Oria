import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
  readdir,
  rename,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchPackagedRenderer, stopIsolatedStandardGateway } from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';
import { resolvePackagedExecutable } from './packaged-test-gate';

test('packaged composer submits scoped RPE proposals with separate review and execution', async () => {
  test.setTimeout(180_000);
  const expectedVersion = process.env.ORIA_RPE_VERSION;
  if (!expectedVersion) throw new Error('Provide the expected candidate version');
  const executable = resolvePackagedExecutable();
  expect(existsSync(executable), 'the unpacked candidate must be present').toBe(true);
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'oria-rpe-review-'));
  const home = path.join(root, 'oria-core');
  const workspace = path.join(root, 'workspace');
  const original = '{"order":17,"items":["apples","pears"]}\n';
  const input = path.join(workspace, 'order.json');
  const source = 'Local RPE rehearsal ready';
  const tool = 'mcp__oria_rpe_harness__rpe_start_task';
  const requestPattern =
    /(?:Format order\.json as |\[RPE\] pretty order\.json )(workspace-probe|approved|denied)\.json(?:, keep the original\.)?/u;
  const offered: string[] = [];
  const observed: Array<{ phase: string; scopeOffered: boolean; toolReply: boolean }> = [];
  let fixtureInput: string | undefined;
  const peer = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'ria-fixture' }] }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const userIndex = body.messages.findLastIndex((m: { role: string }) => m.role === 'user');
    const content = body.messages[userIndex]?.content;
    const prompt = Array.isArray(content)
      ? content.map((block: { text?: string }) => block.text ?? '').join('\n')
      : String(content ?? '');
    const match = requestPattern.exec(prompt);
    const afterTool = body.messages
      .slice(userIndex + 1)
      .some((m: { role: string }) => m.role === 'tool');
    const enabled = body.tools?.some(
      (t: { function?: { name: string } }) => t.function?.name === tool
    );
    observed.push({
      phase: match?.[1] ?? 'other',
      scopeOffered: Boolean(enabled),
      toolReply: afterTool,
    });
    const call =
      match && !afterTool && enabled
        ? {
            id: 'call_' + match[1],
            type: 'function',
            function: {
              name: tool,
              arguments: JSON.stringify({
                task: match[0],
                input_path: 'order.json',
                output_path: match[1] === 'denied' ? 'unrequested.json' : match[1] + '.json',
                style: 'pretty',
              }),
            },
          }
        : null;
    // A source can disappear after the composer checks it. Simulate that
    // race at the local model boundary and require the Host's missing receipt.
    if (call && match?.[1] === 'workspace-probe' && fixtureInput) {
      await rename(fixtureInput, fixtureInput + '.held');
      fixtureInput = undefined;
    }
    if (call && match) offered.push(match[1]);
    const message = call
      ? { role: 'assistant', content: null, tool_calls: [call] }
      : { role: 'assistant', content: afterTool ? 'Local review prepared' : source };
    const finish = call ? 'tool_calls' : 'stop';
    const id = 'local-rpe-composer';
    if (body.stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      const chunk = (delta: object, finish_reason: string | null) =>
        'data: ' +
        JSON.stringify({
          id,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n';
      res.end(
        chunk(call ? { role: 'assistant', tool_calls: [{ index: 0, ...call }] } : message, null) +
          chunk({}, finish) +
          'data: [DONE]\n\n'
      );
    } else {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          id,
          object: 'chat.completion',
          choices: [{ index: 0, message, finish_reason: finish }],
        })
      );
    }
  });
  let launched: Awaited<ReturnType<typeof launchPackagedRenderer>> | undefined;
  let launchStarted = false;
  try {
    await new Promise<void>((resolve, reject) => {
      peer.once('error', reject);
      peer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = peer.address();
    if (!addr || typeof addr === 'string') throw new Error('Local fixture binding missing');
    const provider = {
      provider: 'custom',
      model: 'ria-fixture',
      base_url: 'http://127.0.0.1:' + addr.port + '/v1',
    };
    await mkdir(home);
    await mkdir(workspace);
    await writeFile(input, original);
    await writeFile(
      path.join(home, '.oria-initialized.json'),
      JSON.stringify({
        formatVersion: 1,
        transactionId: randomUUID(),
        mode: 'fresh',
      })
    );
    await writeFile(path.join(home, '.env'), 'OPENAI_API_KEY=local-fixture\n');
    await writeFile(
      path.join(home, 'config.yaml'),
      JSON.stringify({
        model: { ...provider, default: provider.model },
        auxiliary: { compression: provider, title_generation: { enabled: false } },
        approvals: { mode: 'manual' },
        model_catalog: { enabled: false },
      })
    );
    launchStarted = true;
    launched = await launchPackagedRenderer(executable, root, {
      HOME: root,
      USERPROFILE: root,
      ORIA_CORE_HOME: home,
      NEW_CC_PROJECTLESS_ROOT: workspace,
      NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
      NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: 'canonical',
    });
    const { page } = launched;
    await completeOriaCoreFirstRun(page, { waitReady: true });
    const composer = page.locator('[data-composer-input]');
    await expect(composer).toBeVisible();
    await composer.fill('Prepare the local review fixture');
    await composer.press('Enter');
    await expect(
      page.getByRole('paragraph').filter({ hasText: /^Local RPE rehearsal ready$/u })
    ).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
    const sessionId = await page
      .locator('[data-oria-core-chat-shell]')
      .getAttribute('data-oria-core-active-session-id');
    expect(sessionId).toBeTruthy();
    const status = await page.evaluate(() =>
      window.electronAPI.rpeWorkflow!.setEnabled({ enabled: true })
    );
    expect(status).toMatchObject({
      available: true,
      rpeHostVersion: expectedVersion,
      capabilities: { scopedJson: true },
    });

    // The packaged bootstrap owns its projectless workspace. Find it through
    // a genuine negative composer turn before putting any test data there.
    const send = page.locator('[data-composer-action="send"]:visible').last();
    await composer.fill('Format order.json as workspace-probe.json, keep the original.');
    await expect(page.locator('[data-rpe-intent]')).toContainText(/Source missing|没有这个源文件/);
    await expect(send).toBeDisabled();
    expect(offered).toEqual([]);
    const dirs = (await readdir(root, { recursive: true })).filter((name) =>
      /(?:^|\/)\d{4}-\d{2}-\d{2}\/chat-[A-Za-z0-9._-]+\/work$/.test(name.split(path.sep).join('/'))
    );
    expect(dirs, 'one isolated projectless workspace').toHaveLength(1);
    const work = await realpath(path.join(root, dirs[0]));
    expect(work.startsWith((await realpath(root)) + path.sep)).toBe(true);
    fixtureInput = path.join(work, 'order.json');
    await writeFile(fixtureInput, original, { flag: 'wx' });
    await page.getByRole('button', { name: /^(Check again|重新核对)$/ }).click();
    await expect(send).toBeEnabled();
    await composer.press('Enter');
    const tasks = () => page.evaluate(() => window.electronAPI.rpeWorkflow!.listTasks());
    await expect
      .poll(async () => (await tasks()).map((task) => task.status), { timeout: 30_000 })
      .toEqual(['missing']);
    await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
    const [probe] = await tasks();
    expect(probe.sessionId).toBe(sessionId);
    expect(probe.runId).toBeNull();
    const activeWorkspace = await realpath(probe.workspace);
    expect(activeWorkspace).toBe(work);
    const relativeWorkspace = path.relative(await realpath(root), activeWorkspace);
    expect(relativeWorkspace).not.toBe('');
    expect(relativeWorkspace).not.toBe('..');
    expect(relativeWorkspace.startsWith('..' + path.sep)).toBe(false);
    expect(path.isAbsolute(relativeWorkspace)).toBe(false);
    const activeInput = path.join(activeWorkspace, 'order.json');
    expect(existsSync(path.join(activeWorkspace, 'workspace-probe.json'))).toBe(false);
    // Exclusive creation is also the absence assertion. Never overwrite a pre-existing input.
    await writeFile(activeInput, original, { flag: 'wx' });

    const reviews = () =>
      page.evaluate(
        (id) => window.electronAPI.rpeWorkflow!.listReviews!({ sessionId: id }),
        sessionId!
      );
    const show = (id: string) =>
      page.evaluate((operationId) => window.electronAPI.rpeWorkflow!.showTask({ operationId }), id);
    const checkDraft = async (question: string, expected: string) => {
      const before = await reviews();
      await composer.fill(question);
      const button = page.locator('[data-rpe-review-draft]');
      await expect(button).toBeVisible({ timeout: 10000 });
      await button.click();
      await expect(composer).toHaveValue(expected);
      expect(await reviews()).toEqual(before);
      expect(existsSync(path.join(activeWorkspace, 'local.json'))).toBe(false);
      await composer.fill('');
    };
    await checkDraft(
      'Could you format order.json as local.json?',
      'format order.json as local.json'
    );
    await checkDraft(
      '我想把order.json格式化另存为结果.json',
      '把 order.json 格式化另存为 结果.json'
    );
    await composer.fill('帮我写一个读取 package.json 的测试');
    await expect(page.locator('[data-rpe-intent]')).toHaveCount(0);
    await expect(send).toBeEnabled();
    await composer.fill('只展示 order.json 的前两行');
    await expect(send).toBeDisabled();
    await composer.fill('');
    const makeDraft = async (name: string) => {
      await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
      const before = new Set((await reviews()).map((review) => review.operationId));
      await composer.fill('Format order.json as ' + name + '.json, keep the original.');
      await expect(send).toBeEnabled();
      await composer.press('Enter');
      const added = async () =>
        (await reviews()).filter((review) => !before.has(review.operationId));
      try {
        await expect
          .poll(() => offered.filter((phase) => phase === name), { timeout: 20_000 })
          .toEqual([name]);
        if (name === 'denied') {
          // The local peer changed the destination. Only the user's original plan may resume.
          const resume = page.getByRole('button', {
            name: /^(Create proposal only|仅创建待审核提案)$/u,
          });
          await expect(resume).toBeVisible({ timeout: 30000 });
          expect(await added()).toEqual([]);
          expect(existsSync(path.join(activeWorkspace, 'unrequested.json'))).toBe(false);
          expect(existsSync(path.join(activeWorkspace, 'denied.json'))).toBe(false);
          const button = await resume.boundingBox();
          const editor = await composer.boundingBox();
          expect(
            button && editor && button.y + button.height <= editor.y,
            'Recovery must sit above the input'
          ).toBe(true);
          await resume.click({ timeout: 10000 });
          await expect(page.getByText(/Proposal awaiting review|提案等待审核/)).toBeVisible();
        }
        await expect
          .poll(async () => (await added()).map(({ state, status }) => ({ state, status })), {
            timeout: 30_000,
          })
          .toEqual([{ state: 'awaiting_confirmation', status: 'pending' }]);
      } catch (cause) {
        // Only synthetic phase names, flags and task states belong in CI logs.
        const states = (await tasks()).map((task) => ({
          status: task.status,
          sameSession: task.sessionId === sessionId,
          sameWorkspace: task.workspace === activeWorkspace,
        }));
        console.log('RPE composer diagnostics', JSON.stringify({ observed, states }));
        throw cause;
      }
      await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
      const [review] = await added();
      const detail = await show(review.operationId);
      expect(detail.draft?.execution).toMatchObject({
        input_path: 'order.json',
        output_path: name + '.json',
        style: 'pretty',
      });
      expect(detail.runId).toBeNull();
      return review;
    };
    const panel = page.getByRole('region', { name: /RPE 工作流提案|RPE workflow proposals/u });
    const target = path.join(activeWorkspace, 'approved.json');
    const pending = await makeDraft('approved');
    await checkDraft(
      'Can you minify the previous source file into local.json?',
      'minify order.json as local.json'
    );
    expect(pending).toMatchObject({
      state: 'awaiting_confirmation',
      operationId: expect.any(String),
    });
    await expect(panel).toBeVisible();
    const approve = panel
      .getByRole('button', { name: /^(Confirm plan|确认方案)$/u })
      .and(panel.locator('button:enabled'));
    const run = panel.getByRole('button', { name: /^(Run workflow|运行工作流)$/u });
    await expect(approve).toHaveCount(1);
    await expect(approve).toBeVisible();
    await expect(run).toHaveCount(0);
    expect(existsSync(target)).toBe(false);
    await composer.fill('撤回刚才的授权');
    await expect(send).toBeDisabled();
    await page.getByRole('button', { name: /View proposals|查看提案/ }).click();
    await expect(page.locator('[data-rpe-withdrawable]')).toBeFocused();
    expect((await show(pending.operationId!)).status).toBe('awaiting_confirmation');
    await composer.fill('');
    await approve.click();
    await expect
      .poll(() => show(pending.operationId!))
      .toMatchObject({ status: 'confirmed', confirmationId: expect.any(String), runId: null });
    await expect(run).toBeVisible();
    expect(existsSync(target)).toBe(false);
    await run.click();
    await expect
      .poll(() => show(pending.operationId!))
      .toMatchObject({ status: 'succeeded', runId: expect.any(String) });
    const output = await readFile(target, 'utf8');
    expect(JSON.parse(output)).toEqual(JSON.parse(original));
    expect(output).toMatch(/\n +"/u);

    const deniedPath = path.join(activeWorkspace, 'denied.json');
    const denied = await makeDraft('denied');
    expect(denied.state).toBe('awaiting_confirmation');
    expect(existsSync(path.join(activeWorkspace, 'unrequested.json'))).toBe(false);
    const reject = panel
      .getByRole('button', { name: /^(Reject proposal|拒绝提案)$/u })
      .and(panel.locator('button:enabled'));
    await expect(reject).toHaveCount(1);
    await reject.click();
    await expect(panel.getByText(denied.operationId!, { exact: false }).last()).toBeVisible();
    expect(await show(denied.operationId!)).toMatchObject({
      status: 'awaiting_confirmation',
      runId: null,
    });
    expect(existsSync(deniedPath)).toBe(false);
    await panel.getByRole('button', { name: /^(Confirm withdrawal|确认撤回)$/u }).click();
    await expect
      .poll(() => show(denied.operationId!))
      .toMatchObject({ status: 'cancelled', runId: null });
    expect(existsSync(deniedPath)).toBe(false);
    expect(await readFile(input, 'utf8')).toBe(original);
    await expect
      .poll(() => show(probe.operationId))
      .toMatchObject({ status: 'missing', confirmationId: null, runId: null });
    expect(await readFile(activeInput, 'utf8')).toBe(original);
    expect(existsSync(path.join(activeWorkspace, 'workspace-probe.json'))).toBe(false);
    expect(offered).toEqual(['workspace-probe', 'approved', 'denied']);
  } finally {
    try {
      try {
        await launched?.cleanup();
      } finally {
        if (launchStarted) await stopIsolatedStandardGateway(home, executable);
      }
      // Preserve the disposable directory if shutdown could not be confirmed.
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } finally {
      peer.closeAllConnections();
      if (peer.listening) await new Promise<void>((resolve) => peer.close(() => resolve()));
    }
  }
});
