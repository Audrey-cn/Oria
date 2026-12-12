import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  launchElectronApp,
  stopIsolatedStandardGateway,
  usesStandardGatewayForE2E,
} from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';

function launchRealOriaCore(isolated: string) {
  return launchElectronApp({
    executablePath: process.env.NEW_CC_FIRST_MODEL_E2E_EXECUTABLE,
    userDataDir: isolated,
    env: {
      ...Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined])),
      PATH: process.env.PATH,
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      SYSTEMROOT: process.env.SYSTEMROOT,
      HOME: isolated,
      USERPROFILE: isolated,
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E: '0',
      NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
      NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: process.env.NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT,
      ORIA_CORE_HOME: path.join(isolated, 'oria-core'),
      ORIA_CORE_GIT_BASH_PATH: process.env.ORIA_CORE_GIT_BASH_PATH,
    },
  });
}

// eslint-disable-next-line no-empty-pattern
test('saves and uses a first Hermes provider from a blank home', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const isolated = await mkdtemp(path.join(await realpath(tmpdir()), 'newcc-first-model-'));
  const prompts: Array<{ model?: string; messages?: Array<{ role?: string; content?: unknown }> }> =
    [];
  const followUpPrompt = 'Keep this turn running during history review';
  const followUpReply = 'The ongoing reply survived history review.';
  const followUpGate = Promise.withResolvers<void>();
  let followUpPending = false;
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          object: 'list',
          data: ['fixture-model', 'fixture-cron-model'].map((id) => ({ id, object: 'model' })),
        })
      );
      return;
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    prompts.push(body);
    const base = { id: 'fixture', created: 1, model: body.model };
    const isFollowUp = body.messages?.at(-1)?.content === followUpPrompt;
    if (isFollowUp) {
      followUpPending = true;
      await followUpGate.promise;
    }
    const content = isFollowUp ? followUpReply : 'A fixture model replied successfully.';
    if (!body.stream) {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          ...base,
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        })
      );
      return;
    }
    response.setHeader('Content-Type', 'text/event-stream');
    for (const choices of [
      [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
      [{ index: 0, delta: {}, finish_reason: 'stop' }],
    ]) {
      response.write(
        `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices })}\n\n`
      );
    }
    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing local address');
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  let launched: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    launched = await launchRealOriaCore(isolated);
    const { page } = launched;
    await completeOriaCoreFirstRun(page, { waitReady: true });
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.oriaCore.getStatus()))
      .toMatchObject({
        capabilities: {
          perSessionExclusiveSubmit: expect.any(Boolean),
          declinesNotShown: true,
          canonicalClarifyBatch: true,
        },
      });
    const blank = await page.evaluate(() =>
      window.electronAPI.oriaCore.listModelOptions({ profile: null, explicitOnly: true })
    );
    expect(blank).toMatchObject({ current: null, providers: [] });
    const modelTrigger = page.locator('[data-oria-core-model-trigger]');
    await expect(modelTrigger).toHaveText(/No default model selected|尚未选择默认模型/u);
    await modelTrigger.click();
    await page.locator('[data-manage-oria-core-models]').click();
    const center = page.locator('[data-oria-core-model-center]');
    await center.locator('[data-model-center-add-provider]').click();
    await center.locator('[data-model-center-mimo-token-plan]').click();
    const preset = center.locator('[data-model-center-custom-form]');
    await expect(preset.getByRole('textbox', { name: /Provider name|服务商名称/iu })).toHaveValue(
      'MiMo Token Plan'
    );
    await expect(preset.getByRole('textbox', { name: 'Base URL' })).toHaveValue(
      'https://token-plan-cn.xiaomimimo.com/v1'
    );
    await expect(preset.getByRole('textbox', { name: /Model IDs|模型 ID/iu })).toHaveValue(
      'mimo-v2.6-pro'
    );
    await preset.getByRole('button', { name: /^(Cancel|取消)$/u }).click();
    await expect(preset).toHaveCount(0);
    await center.locator('[data-model-center-add-provider]').click();
    await center.locator('[data-model-center-create-custom-provider]').click();
    const form = center.locator('[data-model-center-custom-form]');
    await form
      .getByRole('textbox', { name: /Provider name|服务商名称/iu })
      .fill('Loopback Fixture');
    await form.getByRole('textbox', { name: 'Base URL' }).fill(baseUrl);
    if (!(await form.locator('textarea').isVisible()))
      await form
        .getByRole('button', { name: /Enter model IDs manually|手动输入模型 ID/iu })
        .click();
    await form.locator('textarea').fill('fixture-model\nfixture-cron-model');
    await expect(form.getByLabel(/Default model|默认模型/iu)).toContainText('fixture-model');
    await form.locator('[data-model-center-save-provider]').click();
    const provider = center.locator('[data-provider-option="loopback-fixture"]');
    await expect(provider).toBeVisible({ timeout: 35_000 });
    if ((await provider.getAttribute('aria-expanded')) !== 'true') await provider.click();
    await expect(
      center.getByRole('checkbox', { name: 'fixture-model', exact: true })
    ).toBeChecked();
    await center.locator('[data-model-center-change-model]').click();
    await center.getByRole('menuitemradio', { name: /^(?:Model|模型) fixture-model$/u }).click();
    await expect(center.locator('[data-model-center-default]')).toContainText('fixture-model');
    await expect(center.locator('[data-model-center-live-status]')).toContainText(
      /Settings saved|设置已保存/u
    );
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (
              await window.electronAPI.oriaCore.listModelOptions({
                profile: null,
                explicitOnly: true,
              })
            ).current
        )
      )
      .toMatchObject({ provider: 'loopback-fixture', model: 'fixture-model' });
    await page.locator('[data-settings-back-button]').click();
    await expect(modelTrigger).toContainText('fixture-model');
    const composer = page.locator('[data-composer-input]');
    await composer.fill('Reply using the local fixture');
    await composer.press('Enter');
    await expect(page.getByText('A fixture model replied successfully.').first()).toBeVisible({
      timeout: 45_000,
    });
    const userMessages = prompts.flatMap(({ messages }) =>
      (messages ?? []).filter(({ role }) => role === 'user').map(({ content }) => content)
    );
    // A genuinely first install contact may include Hermes's one-shot onboarding note.
    // Assert the user text separately from that documented wire suffix.
    const firstContact = "\n\n[System note: This is the user's very first message ever. ";
    const promptRequests = prompts.map((request) => ({
      ...request,
      messages: request.messages?.map((message) => {
        const { role, content } = message;
        if (role !== 'user' || typeof content !== 'string' || !content.endsWith(']'))
          return message;
        const note = content.indexOf(firstContact);
        return note < 0 ? message : { ...message, content: content.slice(0, note) };
      }),
    }));
    expect(promptRequests, `Loopback user messages: ${JSON.stringify(userMessages)}`).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          model: 'fixture-model',
          messages: expect.arrayContaining([
            expect.objectContaining({ role: 'user', content: 'Reply using the local fixture' }),
          ]),
        }),
      ])
    );
    const session = await page.evaluate(
      async () => (await window.electronAPI.oriaCore.listSessions())[0]
    );
    expect(session?.sessionId).toEqual(expect.any(String));
    const readTimeline = () =>
      page.evaluate(
        (sessionId) =>
          window.electronAPI.oriaCore.getHistoryTimeline!({ sessionId, afterRowId: 0 }),
        session.sessionId
      );
    await expect.poll(readTimeline, { timeout: 30_000 }).toMatchObject({
      entries: [expect.objectContaining({ preview: 'Reply using the local fixture' })],
      nextCursor: null,
    });
    const { rowId } = (await readTimeline()).entries[0];
    const anchored = await page.evaluate(
      (input) => window.electronAPI.oriaCore.getAnchoredHistory!(input),
      { sessionId: session.sessionId, rowId }
    );
    expect(anchored).toMatchObject({
      messages: [
        expect.objectContaining({ role: 'user', rowId, content: 'Reply using the local fixture' }),
        expect.objectContaining({
          role: 'assistant',
          content: 'A fixture model replied successfully.',
        }),
      ],
      hasOlder: false,
      hasNewer: false,
    });
    await composer.fill(followUpPrompt);
    await composer.press('Enter');
    await expect.poll(() => followUpPending).toBe(true);
    const openHistory = async () => {
      const row = page.locator(`[data-sidebar-session-id="${session.sessionId}"]`);
      await row.hover();
      await row.getByRole('button', { name: /Thread actions|对话操作/u }).click();
      await page.getByRole('menuitem', { name: /Conversation history|会话历史/u }).click();
    };
    await openHistory();
    const history = page.getByRole('dialog', { name: /Conversation history|会话历史/u });
    await history
      .getByRole('button', { name: 'Reply using the local fixture', exact: true })
      .click();
    const preview = history.locator('[data-oria-core-history-preview]');
    await expect(preview).toContainText('Reply using the local fixture');
    await expect(preview).toContainText('A fixture model replied successfully.');
    followUpGate.resolve();
    await history.getByRole('button', { name: 'Close' }).click();
    await expect(history).toBeHidden();
    await expect(
      page.getByText(followUpReply, { exact: true }).and(page.getByRole('paragraph'))
    ).toBeVisible();
    await expect(page.locator('[data-oria-core-streaming="true"]')).toHaveCount(0);
    await expect(
      page.evaluate(
        (sessionId) => window.electronAPI.oriaCore.branchSession(sessionId, 9_999_999),
        session.sessionId
      )
    ).rejects.toThrow(/branch anchor is no longer in the session history/u);
    await openHistory();
    await history
      .getByRole('button', { name: 'Reply using the local fixture', exact: true })
      .click();
    await history.getByRole('button', { name: /Branch from this message|从此消息分叉/u }).click();
    await expect(history).toBeHidden();
    const branch = page.locator('[data-oria-core-active-session-id]');
    await expect(branch).not.toHaveAttribute('data-oria-core-active-session-id', session.sessionId);
    await expect(page.getByText('Reply using the local fixture', { exact: true })).toBeVisible();
    await expect(
      page.getByText('A fixture model replied successfully.', { exact: true })
    ).toHaveCount(0);
    await expect(page.getByText(followUpReply, { exact: true })).toHaveCount(0);
    const parent = await page.evaluate(
      ({ sessionId, rowId }) =>
        window.electronAPI.oriaCore.getAnchoredHistory!({ sessionId, rowId }),
      { sessionId: session.sessionId, rowId }
    );
    expect(parent.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'assistant', content: followUpReply }),
      ])
    );

    const python = path.resolve(
      'runtime/python',
      `${process.platform}-${process.arch}`,
      'python',
      process.platform === 'win32' ? 'python.exe' : 'bin/python3.14'
    );
    await promisify(execFile)(
      python,
      [
        '-I',
        '-B',
        '-c',
        [
          'import sys',
          'sys.path.insert(0, sys.argv[1])',
          'from oria_core_state import SessionDB',
          'from pathlib import Path',
          'db = SessionDB(db_path=Path(sys.argv[2]))',
          'db.append_messages_batch(sys.argv[3], [{"role":"user" if i % 2 == 0 else "assistant", "content":f"Paged history row {i:03}"} for i in range(120)])',
          'db.close()',
          'proof = SessionDB(db_path=Path(sys.argv[2]).with_name("window-proof.db"))',
          'proof.create_session("window-proof", source="desktop")',
          'proof.append_messages_batch("window-proof", [{"role":"user" if i % 2 == 0 else "assistant", "content":f"Proof row {i}", "timestamp":100 + i} for i in range(220)])',
          'full = proof.get_messages_as_conversation("window-proof", include_ancestors=True, include_row_ids=True)',
          'total, latest, more = proof.get_plain_conversation_window("window-proof", 100, None)',
          'assert total == 220 and latest == full[-100:] and more',
          '_, earlier, more = proof.get_plain_conversation_window("window-proof", 100, latest[0]["_row_id"])',
          'assert earlier == full[-200:-100] and more',
          'proof.append_messages_batch("window-proof", [{"role":"tool", "content":"Tool output", "tool_call_id":"proof"}])',
          'assert proof.get_plain_conversation_window("window-proof", 100, None) is None',
          'proof.close()',
        ].join('\n'),
        path.resolve('runtime/oria-engine'),
        path.join(isolated, 'oria-core', 'state.db'),
        session.storedSessionId,
      ],
      { timeout: 25_000, env: { ...process.env, ORIA_CORE_HOME: path.join(isolated, 'oria-core') } }
    );
    await page
      .locator(`[data-sidebar-thread-row][data-sidebar-session-id="${session.sessionId}"]`)
      .click();
    await expect(branch).toHaveAttribute('data-oria-core-active-session-id', session.sessionId);
    const recentWindow = await page.evaluate(
      (sessionId) => window.electronAPI.oriaCore.getHistoryWindow!({ sessionId }),
      session.sessionId
    );
    expect(recentWindow.messages.length).toBeLessThanOrEqual(100);
    expect(recentWindow.previousCursor).toEqual(expect.any(Number));
    expect(recentWindow.messages.some(({ content }) => content === 'Paged history row 000')).toBe(
      false
    );
    const olderWindow = await page.evaluate(
      (input) => window.electronAPI.oriaCore.getHistoryWindow!(input),
      { sessionId: session.sessionId, beforeRowId: recentWindow.previousCursor! }
    );
    expect(olderWindow.messages.some(({ content }) => content === 'Paged history row 000')).toBe(
      true
    );
    const scroller = page.locator('[data-message-scroll]');
    expect(recentWindow.messages[0]).toMatchObject({ content: 'Paged history row 020' });
    // The virtual list only mounts rows near the viewport. Bring the first
    // row into its 960px overscan without crossing the 800px prepend trigger.
    await expect(scroller.getByText(/^Paged history row \d{3}$/u).first()).toBeVisible();
    await scroller.evaluate((element) => {
      element.scrollTop = 880;
    });
    await expect(scroller.getByText('Paged history row 020', { exact: true })).toBeVisible();
    await expect(scroller.getByText('Paged history row 000', { exact: true })).toHaveCount(0);
    await expect
      .poll(async () => {
        await scroller.evaluate((element) => {
          element.scrollTop = 0;
          element.dispatchEvent(new Event('scroll'));
        });
        return scroller.getByText('Paged history row 000', { exact: true }).count();
      })
      .toBe(1);

    const attachmentPath = path.join(isolated, 'composer-source.txt');
    const pdfPath = path.join(isolated, 'composer-source.pdf');
    const pdfStream = 'BT /F1 12 Tf 20 40 Td (Hermes PDF attachment receipt) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      `<< /Length ${pdfStream.length} >>\nstream\n${pdfStream}\nendstream`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = objects.map((object, index) => {
      const offset = pdf.length;
      pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
      return String(offset).padStart(10, '0') + ' 00000 n \n';
    });
    const xref = pdf.length;
    pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    await writeFile(attachmentPath, 'Hermes text attachment receipt');
    await writeFile(pdfPath, pdf);
    await launched.app.evaluate(
      ({ dialog }, filePaths) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
      },
      [attachmentPath, pdfPath]
    );
    await page.locator('[data-composer-action="attach"]').click();
    await page.getByRole('menuitem', { name: /^(?:Files and folders|文件和文件夹)$/u }).click();
    await expect(page.getByText('composer-source.txt', { exact: true })).toBeVisible();
    await expect(page.getByText('composer-source.pdf', { exact: true })).toBeVisible();
    await composer.fill('Review these source attachments');
    await composer.press('Enter');
    await expect.poll(() => JSON.stringify(prompts)).toContain('Hermes PDF attachment receipt');
    expect(JSON.stringify(prompts)).toContain('Hermes text attachment receipt');
  } catch (cause) {
    const evidence = ['cron/jobs.json', 'logs/gui.log', 'logs/agent.log', 'logs/gateway.log'];
    await Promise.all(
      evidence.map(async (name) => {
        const body = await readFile(path.join(isolated, 'oria-core', name)).catch(() => null);
        if (body) await testInfo.attach(name, { body, contentType: 'text/plain' });
      })
    );
    throw cause;
  } finally {
    followUpGate.resolve();
    await launched?.cleanup();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (usesStandardGatewayForE2E()) {
      await stopIsolatedStandardGateway(
        path.join(isolated, 'oria-core'),
        process.env.NEW_CC_FIRST_MODEL_E2E_EXECUTABLE
      );
    }
    await rm(isolated, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  }
});

test('fires a desktop cron job with its selected model and project', async () => {
  test.skip(
    !usesStandardGatewayForE2E(),
    'The desktop canonical Gateway transport is required for agent jobs.'
  );
  const detachedSoak = process.env.NEW_CC_E2E_DETACHED_CRON_SOAK === '1';
  const verifyApproval = !detachedSoak && process.env.NEW_CC_E2E_CRON_APPROVAL_OVERRIDE === '1';
  // The ticker checks every minute and computes the next slot after completion.
  // A run crossing a minute boundary can legitimately cost a second tick.
  const perScheduledRun = 2 * 60_000 + 15_000;
  test.setTimeout(
    detachedSoak ? 3 * perScheduledRun + 165_000 : verifyApproval ? 240_000 : 120_000
  );
  const isolated = await mkdtemp(path.join(await realpath(tmpdir()), 'newcc-desktop-cron-'));
  const prompts: Array<{ model?: string; messages?: Array<{ role?: string; content?: unknown }> }> =
    [];
  const terminalMarker = 'NEWCC_CRON_LOCAL_TERMINAL_OK';
  let terminalCommand = 'echo ' + terminalMarker;
  const completedRunsAt: number[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    prompts.push(body);
    const base = { id: 'cron-fixture', created: 1, model: body.model };
    const terminalResult = body.messages?.some(({ role }: { role?: string }) => role === 'tool');
    if (terminalResult && body.model === 'fixture-cron-model') completedRunsAt.push(Date.now());
    const tool =
      !terminalResult && body.model === 'fixture-cron-model'
        ? {
            id: 'cron-terminal-fixture',
            type: 'function',
            function: {
              name: 'terminal',
              arguments: JSON.stringify({ command: terminalCommand }),
            },
          }
        : null;
    const message = tool
      ? { role: 'assistant', content: null, tool_calls: [tool] }
      : { role: 'assistant', content: 'Scheduled fixture completed.' };
    const finishReason = tool ? 'tool_calls' : 'stop';
    if (!body.stream) {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          ...base,
          object: 'chat.completion',
          choices: [{ index: 0, message, finish_reason: finishReason }],
        })
      );
      return;
    }
    response.setHeader('Content-Type', 'text/event-stream');
    for (const delta of [
      {
        delta: tool ? { ...message, tool_calls: [{ index: 0, ...tool }] } : message,
        finish_reason: null,
      },
      { delta: {}, finish_reason: finishReason },
    ]) {
      response.write(
        'data: ' +
          JSON.stringify({
            ...base,
            object: 'chat.completion.chunk',
            choices: [{ index: 0, ...delta }],
          }) +
          '\n\n'
      );
    }
    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  let launched: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing local address');
    if (verifyApproval) {
      const home = path.join(isolated, 'oria-core');
      await mkdir(home);
      await writeFile(
        path.join(home, 'config.yaml'),
        JSON.stringify({ approvals: { cron_mode: 'approve' } })
      );
      await writeFile(
        path.join(home, '.newcc-initialized.json'),
        JSON.stringify({ formatVersion: 1, transactionId: randomUUID(), mode: 'fresh' })
      );
    }
    launched = await launchRealOriaCore(isolated);
    const { page } = launched;
    await completeOriaCoreFirstRun(page, { waitReady: true });
    const provider = await page.evaluate(
      (baseUrl) =>
        window.electronAPI.oriaCore.upsertCustomModelProvider({
          profile: null,
          name: 'Loopback Fixture',
          baseUrl,
          apiMode: 'chat_completions',
          defaultModel: 'fixture-model',
          models: ['fixture-model', 'fixture-cron-model'],
          discovery: false,
        }),
      `http://127.0.0.1:${address.port}/v1`
    );
    expect(provider.slug).toBe('loopback-fixture');
    const workspace = path.join(isolated, 'cron-workspace');
    await mkdir(workspace);
    const workspaceMarker = 'New CC desktop cron workspace fixture';
    await writeFile(path.join(workspace, 'AGENTS.md'), '# ' + workspaceMarker);
    await page.evaluate(
      (rootPath) =>
        window.electronAPI.oriaCore.upsertProjectPath({
          path: rootPath,
          profile: null,
          name: 'Cron fixture workspace',
        }),
      workspace
    );
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.oriaCore.listProjects(null)))
      .toEqual(
        expect.arrayContaining([expect.objectContaining({ path: workspace, profile: null })])
      );
    await page.reload();
    const sidebar = page.locator('[data-shell-sidebar-row]');
    await expect(sidebar).toBeAttached();
    if ((await sidebar.getAttribute('data-shell-sidebar-open')) !== 'true') {
      await page.locator('[data-shell-toggle-sidebar]').click();
    }
    await sidebar.getByRole('button', { name: /^(Automations|自动化)$/u }).click();
    const hub = page.locator('[data-settings-view="automations"] [data-oria-core-hub-panel]');
    await expect(
      hub.getByRole('button', { name: /^(Refresh cron jobs|刷新定时任务)$/u })
    ).toBeEnabled({ timeout: 35_000 });
    await hub.locator('[data-oria-core-cron-create-toggle]').click();
    const catalog = hub.locator('[data-oria-core-cron-model-catalog]');
    await expect(catalog).toHaveValue('');
    const selectedModel = JSON.stringify(['loopback-fixture', 'fixture-cron-model']);
    await catalog.selectOption(selectedModel);
    await expect(catalog).toHaveValue(selectedModel);
    await expect(catalog.locator('option:checked')).toContainText(
      'Loopback Fixture · fixture-cron-model'
    );
    await expect(hub.locator('[data-oria-core-cron-field-model]')).toHaveCount(0);
    await expect(hub.locator('[data-oria-core-cron-field-provider]')).toHaveCount(0);
    const workdir = hub.locator('[data-oria-core-cron-field-workdir]');
    const project = hub.locator('datalist option[label="Cron fixture workspace"]');
    await expect
      .poll(async () => path.normalize((await project.getAttribute('value')) ?? ''))
      .toBe(path.normalize(workspace));
    const selectedProjectPath = await project.getAttribute('value');
    await workdir.fill(selectedProjectPath!);
    const approval = hub.locator('[data-oria-core-cron-field-approval]');
    await approval.selectOption('deny');
    const terminal = hub.locator('[data-oria-core-cron-field-terminal-backend]');
    const local = terminal.locator('option[value="local"]');
    const retry = hub
      .getByRole('status')
      .filter({ hasText: /Could not load execution environments|暂时无法加载执行环境/u })
      .getByRole('button', { name: /^(Retry|重试)$/u });
    // A cold gateway can reject the initial catalog read. Exercise the visible recovery
    // exactly once and require the real local backend and the existing draft to survive.
    await expect(local.or(retry)).toHaveCount(1, { timeout: 30_000 });
    if (await retry.isVisible()) {
      await test.step('recover the execution environment catalog without losing the draft', async () => {
        await retry.click();
        await expect(local).toHaveCount(1, { timeout: 30_000 });
        await expect(retry).toBeHidden();
        await expect(catalog).toHaveValue(selectedModel);
        await expect(workdir).toHaveValue(selectedProjectPath!);
        await expect(approval).toHaveValue('deny');
      });
    }
    await terminal.selectOption('local');
    await expect(terminal).toHaveValue('local');
    await hub.locator('[data-oria-core-cron-field-name]').fill('Catalog selection fixture');
    await hub.locator('[data-oria-core-cron-field-prompt]').fill('Return fixture.');
    if (detachedSoak) {
      await hub.locator('[data-cron-schedule-mode="custom"]').click();
      await hub.locator('[data-cron-schedule-expression]').fill('* * * * *');
    } else {
      await hub.locator('[data-cron-schedule-mode="daily"]').click();
      await hub.locator('[data-cron-schedule-time]').fill('09:00');
    }
    await hub.locator('[data-oria-core-cron-save]').click();
    const readJob = () =>
      page.evaluate(async () =>
        (await window.electronAPI.oriaCore.listHubCronJobs({ profile: null })).find(
          (job) => job.name === 'Catalog selection fixture'
        )
      );
    await expect.poll(readJob).toMatchObject({
      model: 'fixture-cron-model',
      provider: 'loopback-fixture',
      approvalPolicy: 'deny',
      terminalBackend: 'local',
    });
    expect(path.normalize((await readJob())?.workdir ?? '')).toBe(path.normalize(workspace));
    if (detachedSoak) {
      await test.step('observe three scheduled terminal runs with the desktop closed', async () => {
        await launched!.cleanup();
        launched = undefined;
        const start = Date.now();
        const headlessRuns = () => completedRunsAt.filter((time) => time >= start);
        for (const expected of [1, 2, 3]) {
          await expect
            .poll(() => headlessRuns().length, {
              timeout: perScheduledRun,
              intervals: [2_000],
              message: `Waiting for scheduled terminal run ${expected} with the desktop closed`,
            })
            .toBe(expected);
        }
        const runs = headlessRuns();
        expect(runs).toHaveLength(3);
        expect(runs[2] - runs[0]).toBeGreaterThanOrEqual(90_000);
        expect(new Set(runs.map((time) => Math.floor(time / 60_000))).size).toBe(3);
        launched = await launchRealOriaCore(isolated);
        await completeOriaCoreFirstRun(launched.page, { waitReady: true });
        await expect
          .poll(() =>
            launched!.page.evaluate(async () =>
              (await window.electronAPI.oriaCore.listHubCronJobs({ profile: null })).find(
                (job) => job.name === 'Catalog selection fixture'
              )
            )
          )
          .toMatchObject({ lastRunAt: expect.any(String), lastError: null });
      });
    } else {
      await hub.locator('[data-oria-core-cron-trigger]').click();
    }
    if (!detachedSoak) {
      await expect
        .poll(async () => (await readJob())?.lastRunAt, { timeout: 45_000 })
        .toEqual(expect.any(String));
      expect((await readJob())?.lastError).toBeNull();
    }
    expect(prompts.find((request) => request.model === 'fixture-cron-model')?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: expect.stringContaining('Return fixture.'),
        }),
        expect.objectContaining({
          role: 'system',
          content: expect.stringContaining(workspaceMarker),
        }),
      ])
    );
    const toolResults = prompts
      .flatMap(({ messages }) => messages ?? [])
      .filter(({ role }) => role === 'tool')
      .map(({ content }) => content);
    expect(toolResults, 'Terminal tool results received by the fixture').toEqual(
      expect.arrayContaining([expect.stringContaining(terminalMarker)])
    );
    const toolResult = toolResults.find(
      (content): content is string =>
        typeof content === 'string' && content.includes(terminalMarker)
    );
    expect(JSON.parse(toolResult!)).toMatchObject({
      exit_code: 0,
      output: expect.stringContaining(terminalMarker),
    });
    if (verifyApproval) {
      await test.step('enforce and clear the job override against an approving profile', async () => {
        const marker = path.join(workspace, 'approval-only-fixture');
        await mkdir(marker);
        await writeFile(path.join(marker, 'sentinel.txt'), 'preserved by cron policy');
        terminalCommand = 'rm -rf approval-only-fixture';
        const trigger = hub.locator('[data-oria-core-cron-trigger]');
        const run = async (expected: RegExp) => {
          const before = prompts.length;
          const lastRun = (await readJob())?.lastRunAt;
          await trigger.click();
          await expect
            .poll(
              () =>
                prompts
                  .slice(before)
                  .flatMap(({ messages }) => messages ?? [])
                  .filter(({ role }) => role === 'tool')
                  .map(({ content }) => content),
              { timeout: 60_000 }
            )
            .toEqual(expect.arrayContaining([expect.stringMatching(expected)]));
          await expect.poll(async () => (await readJob())?.lastRunAt).not.toBe(lastRun);
        };
        await run(/cron jobs run without a user present to approve/i);
        expect(await readFile(path.join(marker, 'sentinel.txt'), 'utf8')).toBe(
          'preserved by cron policy'
        );
        await hub.locator('[data-oria-core-cron-edit]').click();
        await hub.locator('[data-oria-core-cron-field-approval]').selectOption('inherit');
        await hub.locator('[data-oria-core-cron-save]').click();
        await expect.poll(async () => (await readJob())?.approvalPolicy === 'deny').toBe(false);
        await run(/"exit_code"\s*:\s*0/);
        await expect(readFile(path.join(marker, 'sentinel.txt'), 'utf8')).rejects.toMatchObject({
          code: 'ENOENT',
        });
      });
    }
  } finally {
    try {
      // The standard owner can outlive the Electron client when the profile has cron jobs.
      // Drain this test's isolated home before the Windows lock file is removed.
      if (launched || detachedSoak) {
        const home = path.join(isolated, 'oria-core');
        const python = path.resolve(
          'runtime/python',
          `${process.platform}-${process.arch}`,
          'python',
          process.platform === 'win32' ? 'python.exe' : 'bin/python3.14'
        );
        await promisify(execFile)(
          python,
          [
            '-I',
            '-B',
            '-c',
            'import sys; sys.path.insert(0, sys.argv[1]); from pathlib import Path; ' +
              'from gateway.control_socket import pause_gateway_for_update; ' +
              'pause_gateway_for_update(Path(sys.argv[2]), timeout=5)',
            path.resolve('runtime/oria-engine'),
            home,
          ],
          { env: { ...process.env, ORIA_CORE_HOME: home }, timeout: 12_000 }
        );
      }
    } finally {
      await launched?.cleanup();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(isolated, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
    }
  }
});

test('upgrades a populated Hermes home on startup and restores a separate backup', async () => {
  test.setTimeout(180_000);
  const isolated = await mkdtemp(path.join(await realpath(tmpdir()), 'newcc-existing-instance-'));
  const home = path.join(isolated, 'oria-core');
  const marker = path.join(home, '.newcc-compatibility.json');
  const preserved = 'Existing instance fixture before upgrade';
  const freshContent = 'Active instance kept after restore';
  const fixtureFile = 'upgrade-fixture.md';
  let launched: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    launched = await launchRealOriaCore(isolated);
    await completeOriaCoreFirstRun(launched.page, { waitReady: true });
    const initial = await launched.page.evaluate(() =>
      window.electronAPI.oriaCoreInitialization.status()
    );
    const existingBackupIds = new Set(initial.backups?.map(({ id }) => id));
    await launched.cleanup();
    launched = undefined;

    const identity = JSON.parse(await readFile(marker, 'utf8'));
    const prior = { ...identity, commit: 'previous-runtime-fixture' };
    await writeFile(marker, JSON.stringify(prior));
    await writeFile(path.join(home, fixtureFile), preserved);
    const backupRoot = path.join(isolated, 'oria-core-backups');
    const [baselineId, obsoleteId, pinnedId] = await Promise.all(
      [false, false, true].map(async (pinned, index) => {
        const id = randomUUID();
        const dir = path.join(backupRoot, `upgrade-${id}`);
        await mkdir(dir, { recursive: true });
        await writeFile(
          path.join(dir, '.newcc-backup.json'),
          JSON.stringify({ formatVersion: 1, id, createdAt: 100 + index, schema: 0, pinned })
        );
        existingBackupIds.add(id);
        return id;
      })
    );

    launched = await launchRealOriaCore(isolated);
    const { page } = launched;
    await expect
      .poll(
        () =>
          page.evaluate(() => window.electronAPI.oriaCore.getStatus().then(({ state }) => state)),
        {
          timeout: 60_000,
        }
      )
      .toBe('ready');
    const status = await page.evaluate(() => window.electronAPI.oriaCoreInitialization.status());
    expect(status.initialized).toBe(true);
    expect(status.backups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: baselineId }),
        expect.objectContaining({ id: pinnedId, pinned: true }),
      ])
    );
    expect(status.backups?.some(({ id }) => id === obsoleteId)).toBe(false);
    await expect(
      readFile(path.join(backupRoot, `upgrade-${obsoleteId}`, '.newcc-backup.json'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
    const newBackups = status.backups?.filter(({ id }) => !existingBackupIds.has(id));
    expect(newBackups).toEqual([expect.objectContaining({ id: expect.any(String) })]);
    expect(JSON.parse(await readFile(marker, 'utf8'))).toEqual(identity);
    expect(await readFile(path.join(home, fixtureFile), 'utf8')).toBe(preserved);

    const backupId = newBackups![0].id;
    const backup = path.join(isolated, 'oria-core-backups', `upgrade-${backupId}`);
    const metadataPath = path.join(backup, '.newcc-backup.json');
    const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
    expect(metadata).toMatchObject({
      id: backupId,
      identity: prior,
      files: { [fixtureFile]: expect.any(String) },
      pinned: false,
    });
    for (const pinned of [true, false]) {
      const pin = await page.evaluate(
        (input) => window.electronAPI.oriaCoreInitialization.setBackupPinned(input),
        { backupId, pinned }
      );
      expect(pin).toEqual({ ok: true });
      expect(JSON.parse(await readFile(metadataPath, 'utf8'))).toEqual({ ...metadata, pinned });
      const snapshotStatus = await page.evaluate(() =>
        window.electronAPI.oriaCoreInitialization.status()
      );
      expect(snapshotStatus.backups?.find(({ id }) => id === backupId)?.pinned).toBe(pinned);
      expect(
        await page.evaluate(() =>
          window.electronAPI.oriaCore.getStatus().then(({ state }) => state)
        )
      ).toBe('ready');
    }
    await writeFile(path.join(home, fixtureFile), freshContent);
    const restore = await page.evaluate(
      (id) =>
        window.electronAPI.oriaCoreInitialization.initialize({ mode: 'restore', backupId: id }),
      backupId
    );
    expect(restore).toMatchObject({ ok: true });
    const recovered = await page.evaluate(() => window.electronAPI.oriaCoreInitialization.status());
    expect(recovered.recoveredName).toMatch(/^oria-core-recovered-/u);
    expect(await readFile(path.join(isolated, recovered.recoveredName!, fixtureFile), 'utf8')).toBe(
      preserved
    );
    expect(await readFile(path.join(home, fixtureFile), 'utf8')).toBe(freshContent);
  } finally {
    await launched?.cleanup();
    if (usesStandardGatewayForE2E()) {
      await stopIsolatedStandardGateway(
        path.join(isolated, 'oria-core'),
        process.env.NEW_CC_FIRST_MODEL_E2E_EXECUTABLE
      );
    }
    await rm(isolated, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  }
});
