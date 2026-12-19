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

test('packaged RPE review keeps confirmation, execution and rejection separate', async () => {
  test.setTimeout(180_000);
  const executable = resolvePackagedExecutable();
  expect(existsSync(executable), 'the unpacked candidate must be present').toBe(true);
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'oria-rpe-review-'));
  const home = path.join(root, 'oria-core');
  const workspace = path.join(root, 'workspace');
  const original = '{"order":17,"items":["apples","pears"]}\n';
  const input = path.join(workspace, 'order.json');
  const source = 'Local RPE rehearsal ready';
  // This only opens an ordinary conversation without a live model. The RPE
  // draft is created through the public main-process IPC, not fabricated in DOM.
  const peer = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'ria-fixture' }] }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const message = { role: 'assistant', content: source };
    if (body.stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.end('data: ' + JSON.stringify({
        id: 'local-rpe-rehearsal', choices: [{ index: 0, delta: message, finish_reason: 'stop' }],
      }) + '\n\ndata: [DONE]\n\n');
    } else {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        id: 'local-rpe-rehearsal', choices: [{ index: 0, message, finish_reason: 'stop' }],
      }));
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
    await expect(page.getByText(source, { exact: true })).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
    const sessionId = await page.locator('[data-oria-core-chat-shell]')
      .getAttribute('data-oria-core-active-session-id');
    expect(sessionId).toBeTruthy();
    const status = await page.evaluate(() => window.electronAPI.rpeWorkflow!.setEnabled({ enabled: true }));
    expect(status).toMatchObject({ available: true, rpeHostVersion: '2.4.3rc2', capabilities: { scopedJson: true } });

    const makeDraft = (output: string) => page.evaluate(async ({ cwd, inputPath, outputPath, session }) => {
      const raw = 'Format order.json as ' + outputPath;
      return window.electronAPI.rpeWorkflow!.startTask({
        raw, sessionId: session, workspace: cwd,
        draft: {
          capability: 'json.normalize', constraints: [], unresolved: [],
          execution: { input_path: inputPath, output_path: outputPath, style: 'pretty' },
          requirements: [{
            text: raw, quote: raw,
            fields: ['/capability', '/constraints', '/execution/input_path', '/execution/output_path', '/execution/style'],
          }],
        },
      });
    }, { cwd: workspace, inputPath: input, outputPath: output, session: sessionId! });
    const show = (id: string) => page.evaluate((operationId) => window.electronAPI.rpeWorkflow!.showTask({ operationId }), id);
    const panel = page.getByRole('region', { name: /RPE 工作流提案|RPE workflow proposals/u });
    const target = path.join(workspace, 'approved.json');
    const pending = await makeDraft(target);
    expect(pending).toMatchObject({ status: 'awaiting_confirmation', operationId: expect.any(String) });
    await expect(panel).toBeVisible();
    const approve = panel.getByRole('button', { name: /^(Confirm plan|确认方案)$/u });
    const run = panel.getByRole('button', { name: /^(Run workflow|运行工作流)$/u });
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

    const deniedPath = path.join(workspace, 'denied.json');
    const denied = await makeDraft(deniedPath);
    expect(denied.status).toBe('awaiting_confirmation');
    await panel.getByRole('button', { name: /^(Reject proposal|拒绝提案)$/u }).click();
    await expect.poll(() => show(denied.operationId!)).toMatchObject({ status: 'cancelled', runId: null });
    expect(existsSync(deniedPath)).toBe(false);
    expect(await readFile(input, 'utf8')).toBe(original);
    console.log('PACKAGED_RPE_REVIEW_GUI_OK real renderer/preload/Host; confirmation distinct from execution; rejection no write');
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

