import { randomUUID } from 'node:crypto';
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

test('hands off a real desktop conversation to a served profile', async () => {
  test.skip(!usesStandardGatewayForE2E(), 'requires standard Gateway');
  test.setTimeout(150_000);
  const temporary = process.platform === 'darwin' ? '/private/tmp' : await realpath(tmpdir());
  const root = await mkdtemp(path.join(temporary, 'nc-handoff-'));
  const home = path.join(root, 'oria-core');
  const review = path.join(home, 'profiles', 'review');
  await mkdir(review, { recursive: true });
  const movedProject = path.join(root, 'moved-project');
  await mkdir(movedProject);
  const prompts: string[] = [];
  const targetTurns: string[] = [];
  const workspaceToolResults: string[] = [];
  const releaseTarget = Promise.withResolvers<void>();
  const peer = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.end(JSON.stringify({ data: [{ id: 'target-fixture' }] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const text = JSON.stringify(body.messages);
    prompts.push(text);
    const last = body.messages?.at(-1);
    const latest = last?.content;
    const workspaceProbe = body.messages
      ?.at(-2)
      ?.tool_calls?.some((call: { id?: string }) => call.id === 'workspace-cwd-fixture');
    if (last?.role === 'tool' && workspaceProbe) workspaceToolResults.push(String(latest));
    const tool =
      latest === 'Verify moved execution directory'
        ? {
            id: 'workspace-cwd-fixture',
            type: 'function',
            function: { name: 'terminal', arguments: JSON.stringify({ command: 'pwd' }) },
          }
        : null;
    if (latest === 'Continue on Review' || latest === 'Queued Review follow-up') {
      targetTurns.push(latest);
    }
    if (latest === 'Continue on Review') await releaseTarget.promise;
    const content = workspaceProbe
      ? 'Moved workspace checked.'
      : latest === 'Queued Review follow-up'
        ? 'Reply from queued Review follow-up'
        : latest === 'Continue on Review'
          ? 'Reply from Review fixture'
          : text.includes('Return one JSON object')
            ? JSON.stringify({
                objective: 'Review source work',
                original_request: 'Source request fixture',
                completed: [],
                remaining: [],
                decisions: [],
                facts: [],
                risks: [],
              })
            : 'Reply from source fixture';
    const base = { id: 'fixture', created: 1, model: body.model };
    const message = tool
      ? { role: 'assistant', content: null, tool_calls: [tool] }
      : { role: 'assistant', content };
    const finalReason = tool ? 'tool_calls' : 'stop';
    if (body.stream) {
      response.setHeader('Content-Type', 'text/event-stream');
      for (const [delta, finish_reason] of [
        [tool ? { ...message, tool_calls: [{ index: 0, ...tool }] } : message, null],
        [{}, finalReason],
      ]) {
        response.write(
          'data: ' +
            JSON.stringify({
              ...base,
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            '\n\n'
        );
      }
      response.end('data: [DONE]\n\n');
    } else {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          ...base,
          object: 'chat.completion',
          choices: [{ index: 0, message, finish_reason: finalReason }],
        })
      );
    }
  });
  await new Promise<void>((resolve) => peer.listen(0, '127.0.0.1', resolve));
  const address = peer.address();
  if (!address || typeof address === 'string') throw new Error('fixture unavailable');
  const url = 'http://127.0.0.1:' + address.port + '/v1';
  const config = {
    model: { provider: 'custom', default: 'target-fixture', base_url: url },
    model_catalog: { enabled: false },
  };
  await writeFile(
    path.join(home, '.newcc-initialized.json'),
    JSON.stringify({
      formatVersion: 1,
      transactionId: randomUUID(),
      mode: 'fresh',
    })
  );
  await writeFile(
    path.join(home, 'config.yaml'),
    JSON.stringify({ ...config, gateway: { multiplex_profiles: true } })
  );
  await writeFile(path.join(review, 'config.yaml'), JSON.stringify(config));
  await writeFile(path.join(home, '.env'), 'OPENAI_API_KEY=local-fixture\n');
  await writeFile(path.join(review, '.env'), 'OPENAI_API_KEY=local-fixture\n');
  let launched: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  let passed = false;
  try {
    launched = await launchElectronApp({
      userDataDir: root,
      executablePath: process.env.NEW_CC_FIRST_MODEL_E2E_EXECUTABLE,
      env: {
        ...Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined])),
        PATH: process.env.PATH,
        ORIA_CORE_GIT_BASH_PATH: process.env.ORIA_CORE_GIT_BASH_PATH,
        DISPLAY: process.env.DISPLAY,
        XAUTHORITY: process.env.XAUTHORITY,
        SYSTEMROOT: process.env.SYSTEMROOT,
        HOME: root,
        USERPROFILE: root,
        ORIA_CORE_HOME: home,
        NEW_CC_PROJECTLESS_ROOT: path.join(root, 'managed'),
        NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
        NEW_CC_E2E: '0',
        NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
        NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: process.env.NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT,
      },
    });
    const { page } = launched;
    await completeOriaCoreFirstRun(page, { waitReady: true, timeoutMs: 85_000 });
    const detachedOwner = JSON.parse(await readFile(path.join(home, 'gateway.pid'), 'utf8')) as {
      pid: number;
      kind: string;
    };
    const bridge = await page.evaluate(() => window.electronAPI.oriaCore.getStatus());
    expect(detachedOwner.kind).toBe('oria-core-gateway');
    expect(bridge.state).toBe('ready');
    expect(bridge.pid).toBe(detachedOwner.pid);
    expect(() => process.kill(detachedOwner.pid, 0)).not.toThrow();
    const composer = page.locator('[data-composer-input]');
    await composer.fill('Source request fixture');
    await composer.press('Enter');
    await expect(
      page.getByRole('paragraph').filter({ hasText: /^Reply from source fixture$/ })
    ).toBeVisible({
      timeout: 45_000,
    });
    await composer.fill('/profile review');
    await composer.press('Enter');
    const dialog = page.locator('[data-oria-core-profile-handoff-dialog]');
    await expect(dialog).toBeVisible({ timeout: 35_000 });
    await dialog.getByRole('button', { name: /^(Confirm handoff|确认转交)$/ }).click();
    await expect(page.locator('[data-oria-core-handoff-context]')).toBeVisible({ timeout: 35_000 });
    await expect(page.locator('[data-oria-core-model-trigger]')).toBeEnabled({ timeout: 35_000 });
    await expect(page.locator('[data-oria-core-model-trigger]')).toContainText('target-fixture');
    await composer.fill('Continue on Review');
    await composer.press('Enter');
    await expect.poll(() => targetTurns, { timeout: 35_000 }).toEqual(['Continue on Review']);
    await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
    await composer.fill('Queued Review follow-up');
    await composer.press('Enter');
    const queued = page.locator('[data-oria-core-turn-queue-panel]').getByRole('listitem');
    await expect(queued).toContainText('Queued Review follow-up');
    expect(targetTurns).toEqual(['Continue on Review']);
    releaseTarget.resolve();
    await expect(
      page.getByRole('paragraph').filter({ hasText: /^Reply from Review fixture$/ })
    ).toBeVisible({
      timeout: 40_000,
    });
    expect(
      prompts.some(
        (turn) => turn.includes('Continue on Review') && turn.includes('PROFILE HANDOFF CONTEXT')
      )
    ).toBe(true);
    await expect(
      page.getByRole('paragraph').filter({ hasText: /^Reply from queued Review follow-up$/ })
    ).toBeVisible({ timeout: 40_000 });
    await expect(queued).toHaveCount(0);
    expect(targetTurns).toEqual(['Continue on Review', 'Queued Review follow-up']);
    const workspace = await page.evaluate(async (projectPath) => {
      const api = window.electronAPI.oriaCore;
      const [target] = await api.listSessions({ profile: 'review' });
      const project = await api.upsertProjectPath({ path: projectPath, profile: 'review' });
      const moved = await api.reassignSessionWorkspace({
        sessionId: target.sessionId,
        target: { workspaceKind: 'project', project },
      });
      const [inProject] = await api.listSessions({ profile: 'review' });
      return { moved, inProject, projectId: project.id };
    }, movedProject);
    expect(workspace.moved).toMatchObject({
      workspaceKind: 'project',
      projectId: workspace.projectId,
      cwd: movedProject,
    });
    expect(workspace.inProject).toMatchObject({
      workspaceKind: 'project',
      projectId: workspace.projectId,
      cwd: movedProject,
    });
    await composer.fill('Verify moved execution directory');
    await composer.press('Enter');
    await expect(page.getByText('Moved workspace checked.', { exact: true })).toBeVisible({
      timeout: 40_000,
    });
    expect(workspaceToolResults).toHaveLength(1);
    const terminal = JSON.parse(workspaceToolResults[0]) as { output: string; exit_code: number };
    const normalizeCwd = (value: string) => {
      const normalized = value
        .trim()
        .replaceAll('\\', '/')
        .replace(/^\/([a-z])\//i, '$1:/');
      return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    };
    expect(terminal.exit_code).toBe(0);
    expect(normalizeCwd(terminal.output)).toBe(normalizeCwd(movedProject));
    await expect(page.locator('[data-composer-action="stop"]')).toHaveCount(0);
    const projectless = await page.evaluate(async () => {
      const api = window.electronAPI.oriaCore;
      const [target] = await api.listSessions({ profile: 'review' });
      const moved = await api.reassignSessionWorkspace({
        sessionId: target.sessionId,
        target: { workspaceKind: 'projectless' },
      });
      const [listed] = await api.listSessions({ profile: 'review' });
      return { moved, listed };
    });
    expect(projectless.moved).toMatchObject({ workspaceKind: 'projectless', projectId: null });
    expect(projectless.listed).toMatchObject({
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
    });
    const closed = await page.evaluate(async () => {
      const sessions = await window.electronAPI.oriaCore.listSessions({ profile: 'review' });
      if (sessions.length !== 1)
        throw new Error('Expected one session in the isolated Review profile');
      await window.electronAPI.oriaCore.closeSession(sessions[0].sessionId);
      return sessions[0].storedSessionId;
    });
    expect(closed).toEqual(expect.any(String));
    const stored = await page.evaluate(async () =>
      (await window.electronAPI.oriaCore.listSessions({ profile: 'review' })).map(
        (session) => session.storedSessionId
      )
    );
    expect(stored).toContain(closed);
    const archive = await page.evaluate(async (storedId) => {
      const api = window.electronAPI.oriaCore;
      const [visible] = await api.listSessions({ profile: 'review' });
      await api.setSessionArchived(visible.sessionId, true);
      const hidden = await api.listSessions({ profile: 'review' });
      const archived = await api.listSessions({ profile: 'review', archived: 'only' });
      const target = archived.find((session) => session.storedSessionId === storedId);
      if (!target) throw new Error('Expected the archived Review conversation');
      await api.setSessionArchived(target.sessionId, false);
      const restored = await api.listSessions({ profile: 'review' });
      return { hidden, archived: target, restored };
    }, closed);
    expect(archive.hidden).toHaveLength(0);
    expect(archive.archived).toMatchObject({ archived: true, storedSessionId: closed });
    expect(archive.restored).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ archived: false, storedSessionId: closed }),
      ])
    );

    await page.evaluate(async (storedId) => {
      const target = (await window.electronAPI.oriaCore.listSessions({ profile: 'review' })).find(
        (session) => session.storedSessionId === storedId
      );
      if (!target) throw new Error('Expected the stored Review conversation');
      await window.electronAPI.oriaCore.deleteSession(target.sessionId);
    }, closed);
    const remaining = await page.evaluate(async () => ({
      review: await window.electronAPI.oriaCore.listSessions({ profile: 'review' }),
      default: await window.electronAPI.oriaCore.listSessions({ profile: 'default' }),
    }));
    expect(remaining.review).toHaveLength(0);
    expect(remaining.default).toHaveLength(1);
    passed = true;
  } finally {
    releaseTarget.resolve();
    try {
      if (launched) {
        await stopIsolatedStandardGateway(home, process.env.NEW_CC_FIRST_MODEL_E2E_EXECUTABLE);
      }
    } finally {
      await launched?.cleanup();
      peer.closeAllConnections();
      await new Promise<void>((resolve) => peer.close(() => resolve()));
      if (passed) await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
      else console.log('Isolated handoff fixture retained at', root);
    }
  }
});
