import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchPackagedRenderer, stopIsolatedStandardGateway } from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';
import { resolvePackagedExecutable } from './packaged-test-gate';

test('packaged composer submits scoped RPE proposals with separate review and execution', async () => {
  test.setTimeout(180_000);
  const executable = resolvePackagedExecutable();
  expect(existsSync(executable), 'the unpacked candidate must be present').toBe(true);
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'oria-rpe-review-'));
  const home = path.join(root, 'oria-core');
  const workspace = path.join(root, 'workspace');
  const original = '{"order":17,"items":["apples","pears"]}\n';
  const input = path.join(workspace, 'order.json');
  const source = 'Local RPE rehearsal ready';
  const tool = 'mcp__oria_rpe_harness__rpe_start_task';
  const requestPattern = /Format order\.json as (workspace-probe|approved|denied)\.json, keep the original\./u;
  const offered: string[] = [];
  const replies: Array<{ operation: boolean; pending: boolean; malformed: boolean; denied: boolean; markers: string[] }> = [];
  const observed: Array<{ phase: string; scopeOffered: boolean; toolReply: boolean; streaming: boolean }> = [];
  const has = (text: string) => [
    [/请先选择项目文件夹|choose a project folder|select a project folder/iu, 'workspace required'],
    [/没有提交任务|当前组件不支持|支持受限 JSON/iu, 'scoped request refused before dispatch'],
    [/模型未发起受限工具调用/iu, 'runtime received no tool call'],
    [/已停止额外或不完整的操作/iu, 'runtime stopped incomplete call'],
    [/RPE workflow proposals|RPE 工作流提案/iu, 'review panel rendered'],
    [/Local review prepared/u, 'provider consumed tool reply'],
  ].filter(([pattern]) => (pattern as RegExp).test(text)).map(([, label]) => label);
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
    const afterTool = body.messages.slice(userIndex + 1).some((m: { role: string }) => m.role === 'tool');
    if (match && afterTool) {
      for (const entry of body.messages.slice(userIndex + 1).filter((m: { role: string }) => m.role === 'tool')) {
        const reply = typeof entry.content === 'string' ? entry.content : JSON.stringify(entry.content);
        const markers = ['invalid_params', 'invalid_input', 'operation_id', 'awaiting_confirmation', 'scope_mismatch', 'input_missing', 'not_found', 'workspace', 'isError', 'arguments', 'validation', 'not a valid tool', 'not available', 'no operation', 'json', 'timeout'].filter((key) => reply.toLowerCase().includes(key.toLowerCase()));
        replies.push({ operation: /"operation_id"\s*:\s*"[^"]+"/u.test(reply), pending: reply.includes('awaiting_confirmation'), malformed: /malformed|validation|invalid/i.test(reply), denied: /denied|forbidden|unauthorized/i.test(reply), markers });
      }
    }
    const enabled = body.tools?.some((t: { function?: { name: string } }) => t.function?.name === tool);
    observed.push({ phase: match?.[1] ?? 'other', scopeOffered: Boolean(enabled), toolReply: afterTool, streaming: Boolean(body.stream) });
    const call = match && !afterTool && enabled ? {
      id: 'call_' + match[1],
      type: 'function',
      function: {
        name: tool,
        arguments: JSON.stringify({
          task: match[0], input_path: 'order.json', output_path: match[1] + '.json', style: 'pretty',
        }),
      },
    } : null;
    if (call && match) offered.push(match[1]);
    const message = call
      ? { role: 'assistant', content: null, tool_calls: [call] }
      : { role: 'assistant', content: afterTool ? 'Local review prepared' : source };
    const finish = call ? 'tool_calls' : 'stop';
    const id = 'local-rpe-composer';
    if (body.stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      const chunk = (delta: object, finish_reason: string | null) =>
        'data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
      res.end(chunk(call ? { role: 'assistant', tool_calls: [{ index: 0, ...call }] } : message, null) +
        chunk({}, finish) + 'data: [DONE]\n\n');
    } else {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ id, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }] }));
    }
  });
  let launched: Awaited<ReturnType<typeof launchPackagedRenderer>> | undefined;
  let testFailed = false;
  try {
    await new Promise<void>((resolve, reject) => {
      peer.once('error', reject);
      peer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = peer.address();
    if (!addr || typeof addr === 'string') throw new Error('Local fixture binding missing');
    const provider = { provider: 'custom', model: 'ria-fixture', base_url: 'http://127.0.0.1:' + addr.port + '/v1' };
    await mkdir(home);
    await mkdir(workspace);
    await writeFile(input, original);
    await writeFile(path.join(home, '.oria-initialized.json'), JSON.stringify({
      formatVersion: 1, transactionId: randomUUID(), mode: 'fresh',
    }));
    await writeFile(path.join(home, '.env'), 'OPENAI_API_KEY=local-fixture\n');
    await writeFile(path.join(home, 'config.yaml'), JSON.stringify({
      model: { ...provider, default: provider.model },
      auxiliary: { compression: provider, title_generation: { enabled: false } },
      approvals: { mode: 'manual' },
      model_catalog: { enabled: false },
    }));
    launched = await launchPackagedRenderer(executable, root, {
      HOME: root, USERPROFILE: root, ORIA_CORE_HOME: home,
      NEW_CC_PROJECTLESS_ROOT: workspace, NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
      NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: 'canonical',
    });
    const { page } = launched;
    await completeOriaCoreFirstRun(page, { waitReady: true });
    const composer = page.locator('[data-composer-input]');
    await expect(composer).toBeVisible();
    await composer.fill('Prepare the local review fixture');
    await composer.press('Enter');
    await expect(page.getByRole('paragraph').filter({ hasText: /^Local RPE rehearsal ready$/u })).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
    const sessionId = await page.locator('[data-oria-core-chat-shell]')
      .getAttribute('data-oria-core-active-session-id');
    expect(sessionId).toBeTruthy();
    const status = await page.evaluate(() => window.electronAPI.rpeWorkflow!.setEnabled({ enabled: true }));
    expect(status).toMatchObject({ available: true, rpeHostVersion: '2.4.3rc2', capabilities: { scopedJson: true } });

    // The packaged bootstrap owns its projectless workspace. Find it through
    // a genuine negative composer turn before putting any test data there.
    await composer.fill('Format order.json as workspace-probe.json, keep the original.');
    await composer.press('Enter');
    const tasks = () => page.evaluate(() => window.electronAPI.rpeWorkflow!.listTasks());
    await expect.poll(async () => (await tasks()).map((task) => task.status), { timeout: 30_000 }).toEqual(['missing']);
    await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
    const [probe] = await tasks();
    expect(probe.sessionId).toBe(sessionId);
    expect(probe.runId).toBeNull();
    const activeWorkspace = await realpath(probe.workspace);
    const relativeWorkspace = path.relative(await realpath(root), activeWorkspace);
    expect(relativeWorkspace).not.toBe('');
    expect(relativeWorkspace).not.toBe('..');
    expect(relativeWorkspace.startsWith('..' + path.sep)).toBe(false);
    expect(path.isAbsolute(relativeWorkspace)).toBe(false);
    const activeInput = path.join(activeWorkspace, 'order.json');
    expect(existsSync(activeInput)).toBe(false);
    expect(existsSync(path.join(activeWorkspace, 'workspace-probe.json'))).toBe(false);
    await writeFile(activeInput, original, { flag: 'wx' });
    console.log('COMPOSER_WORKSPACE_FIXTURE_OK missing input confirmed; fixture added only to owned temp workspace');

    const reviews = () => page.evaluate((id) => window.electronAPI.rpeWorkflow!.listReviews!({ sessionId: id }), sessionId!);
    const makeDraft = async (name: string) => {
      await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
      const before = new Set((await reviews()).map((review) => review.operationId));
      await composer.fill('Format order.json as ' + name + '.json, keep the original.');
      await composer.press('Enter');
      try {
        await expect.poll(() => offered.filter((phase) => phase === name), { timeout: 20_000 }).toEqual([name]);
      } catch (cause) {
        console.log('COMPOSER_ADMISSION', JSON.stringify({ observed, markers: has(await page.locator('body').innerText()) }));
        throw cause;
      }
      const added = async () => (await reviews()).filter((review) => !before.has(review.operationId));
      try {
        await expect.poll(added, { timeout: 30_000 }).toMatchObject([
          { state: 'awaiting_confirmation', status: 'pending' },
        ]);
      } catch (cause) {
        const projection = await page.evaluate(async ({ initial, expectedWorkspace, testRoot }) => {
          const api = window.electronAPI.rpeWorkflow!;
          const categories = ['input', 'file', 'source', 'workspace', 'path', 'missing', 'not found', 'scope', 'adapter', 'permission'];
          const tasks = await Promise.all((await api.listTasks()).map(async (item) => {
            const detail = await api.showTask({ operationId: item.operationId });
            const facts = [...detail.missing, ...detail.errors].join(' ').toLowerCase();
            return {
              status: item.status, readback: detail.status,
              sameWorkspace: item.workspace === expectedWorkspace,
              isTestRoot: item.workspace === testRoot,
              underTestRoot: item.workspace.startsWith(testRoot + '/'),
              counts: [detail.missing.length, detail.errors.length],
              categories: categories.filter((word) => facts.includes(word)),
              inputNamed: detail.draft?.execution != null &&
                (detail.draft.execution as Record<string, unknown>).input_path === 'order.json',
            };
          }));
          return {
            sameSession: document.querySelector('[data-oria-core-chat-shell]')?.getAttribute('data-oria-core-active-session-id') === initial,
            tasks,
          };
        }, { initial: sessionId, expectedWorkspace: activeWorkspace, testRoot: root });
        console.log('COMPOSER_ADOPTION', JSON.stringify({ observed, replies, projection, markers: has(await page.locator('body').innerText()) }));
        throw cause;
      }
      await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
      const [review] = await added();
      return review;
    };
    const show = (id: string) => page.evaluate((operationId) => window.electronAPI.rpeWorkflow!.showTask({ operationId }), id);
    const panel = page.getByRole('region', { name: /RPE 工作流提案|RPE workflow proposals/u });
    const target = path.join(activeWorkspace, 'approved.json');
    const pending = await makeDraft('approved');
    expect(pending).toMatchObject({ state: 'awaiting_confirmation', operationId: expect.any(String) });
    await expect(panel).toBeVisible();
    const approve = panel.getByRole('button', { name: /^(Confirm plan|确认方案)$/u }).and(panel.locator('button:enabled'));
    const run = panel.getByRole('button', { name: /^(Run workflow|运行工作流)$/u });
    await expect(approve).toHaveCount(1);
    await expect(approve).toBeVisible();
    await expect(run).toHaveCount(0);
    expect(existsSync(target)).toBe(false);
    await approve.click();
    await expect.poll(() => show(pending.operationId!)).toMatchObject({ status: 'confirmed', confirmationId: expect.any(String), runId: null });
    await expect(run).toBeVisible();
    expect(existsSync(target)).toBe(false);
    await run.click();
    await expect.poll(() => show(pending.operationId!)).toMatchObject({ status: 'succeeded', runId: expect.any(String) });
    expect(JSON.parse(await readFile(target, 'utf8'))).toEqual(JSON.parse(original));

    const deniedPath = path.join(activeWorkspace, 'denied.json');
    const denied = await makeDraft('denied');
    expect(denied.state).toBe('awaiting_confirmation');
    const reject = panel.getByRole('button', { name: /^(Reject proposal|拒绝提案)$/u }).and(panel.locator('button:enabled'));
    await expect(reject).toHaveCount(1);
    await reject.click();
    await expect.poll(() => show(denied.operationId!)).toMatchObject({ status: 'cancelled', runId: null });
    expect(existsSync(deniedPath)).toBe(false);
    expect(await readFile(input, 'utf8')).toBe(original);
    await expect.poll(() => show(probe.operationId)).toMatchObject({ status: 'missing', confirmationId: null, runId: null });
    expect(await readFile(activeInput, 'utf8')).toBe(original);
    expect(existsSync(path.join(activeWorkspace, 'workspace-probe.json'))).toBe(false);
    expect(offered).toEqual(['workspace-probe', 'approved', 'denied']);
    console.log('PACKAGED_RPE_COMPOSER_GUI_OK natural language via real composer; real scoped Host; separate confirmation/execution; rejection no write');
  } catch (cause) {
    testFailed = true;
    throw cause;
  } finally {
    try {
      if (launched) await launched.cleanup();
      if (launched) await stopIsolatedStandardGateway(home, executable);
    } catch (cause) {
      if (!testFailed) throw cause;
      console.error('Additional runner cleanup failure:', cause);
    } finally {
      peer.closeAllConnections();
      if (peer.listening) await new Promise<void>((resolve) => peer.close(() => resolve()));
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

