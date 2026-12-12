import { selectDraftProfile } from './oria-core-first-run';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import {
  launchElectronApp,
  stopIsolatedStandardGateway,
  usesStandardGatewayForE2E,
} from './electron-launch';

const goal = 'Run the local team lineage fixture';
const tasks = ['lineage-worker-alpha', 'lineage-worker-beta'];
const reply = 'Team fixture completed';
const queuedPrompt = 'Keep this pending until I resume the queue';
const queuedReply = 'Queued follow-up completed';
const takeoverPrompt = 'Continue without delegation';
const takeoverReply = 'Manual follow-up completed';

test('runs two delegated children, denies the child approval, and persists lineage', () =>
  verifyTeamDelegation('deny'));

test('stops a delegated approval and resumes the parent under human control', () =>
  verifyTeamDelegation('stop'));

test('recovers a partially completed background delegation after the detached owner dies', () =>
  verifyTeamDelegation('crash'));

async function verifyTeamDelegation(action: 'deny' | 'stop' | 'crash') {
  test.skip(!usesStandardGatewayForE2E(), 'Requires the standard Gateway.');
  test.setTimeout(200_000);
  const isolated = await mkdtemp(path.join(await realpath(tmpdir()), 'newcc-team-lineage-'));
  const home = path.join(isolated, 'oria-core');
  const marker = path.join(isolated, 'team-approval-fixture');
  const command = `rm -rf '${marker.replaceAll('\\', '/')}'`;
  const workspaces = path.join(isolated, 'managed');
  const journalName = 'completed-child-action';
  const journal = action === 'crash' ? journalName : path.join(isolated, journalName);
  const readJournal = async () => {
    if (action !== 'crash') return readFile(journal, 'utf8');
    // Detached workers cannot ask the viewer to approve out-of-workspace writes.
    // Keep their append-only receipt inside the disposable task workspace.
    const matches = (await readdir(workspaces, { recursive: true })).filter(
      (file) => path.basename(file) === journalName
    );
    expect(matches).toHaveLength(1);
    return readFile(path.join(workspaces, matches[0]), 'utf8');
  };
  const journalCommand = `printf 'completed\\n' >> '${journal.replaceAll('\\', '/')}'`;
  await mkdir(marker);
  await writeFile(path.join(marker, 'sentinel'), 'preserved');
  const entered = new Set<string>();
  const returned = new Set<string>();
  const completed = new Map<string, string>();
  let peakWorkers = 0;
  let childToolReceipt: string | undefined;
  let childCommandRequests = 0;
  let queuedRequests = 0;
  let interruptedChildRequests = 0;
  let releaseWorkers!: () => void;
  const bothEntered = new Promise<void>((resolve) => {
    releaseWorkers = resolve;
  });
  let offered = false;
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'team-fixture' }] }));
      return;
    }
    if (request.url !== '/v1/chat/completions' || request.method !== 'POST') {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString()) as {
      stream?: boolean;
      tools?: Array<{ function?: { name?: string } }>;
      messages: Array<{ role: string; content: unknown }>;
    };
    const user = JSON.stringify(input.messages.filter(({ role }) => role === 'user'));
    const worker = tasks.find((task) => user.includes(task));
    const toolResult = input.messages.some(({ role }) => role === 'tool');
    const lastUser = JSON.stringify(input.messages.filter(({ role }) => role === 'user').at(-1));
    const queuedFollowUp = lastUser?.includes(queuedPrompt);
    const manualFollowUp = user.includes(takeoverPrompt);
    if (queuedFollowUp) queuedRequests += 1;
    const delegate =
      !queuedFollowUp && !manualFollowUp && !worker && !toolResult && user.includes(goal);
    let content = 'Fixture helper';
    if (action === 'crash' && worker === tasks[1]) {
      interruptedChildRequests += 1;
      entered.add(worker);
      if (entered.size === tasks.length) releaseWorkers();
      return;
    }
    if (worker) {
      entered.add(worker);
      peakWorkers = Math.max(peakWorkers, entered.size - returned.size);
      if (entered.size === tasks.length) releaseWorkers();
      const deadline = AbortSignal.timeout(10_000);
      await Promise.race([
        bothEntered,
        new Promise<void>((resolve) =>
          deadline.addEventListener('abort', () => resolve(), { once: true })
        ),
      ]);
      returned.add(worker);
      content = 'Finished ' + worker;
    } else if (queuedFollowUp) {
      content = queuedReply;
    } else if (manualFollowUp) {
      content = takeoverReply;
    } else if (toolResult && user.includes(goal)) {
      content = reply;
    }
    if (delegate)
      offered = Boolean(input.tools?.some((tool) => tool.function?.name === 'delegate_task'));
    if (worker === tasks[1] && toolResult) {
      const message = input.messages.find(({ role }) => role === 'tool');
      if (typeof message?.content === 'string') childToolReceipt = message.content;
    }
    if (worker === tasks[1] && !toolResult) childCommandRequests += 1;
    const terminalCommand =
      !toolResult && worker === tasks[1]
        ? command
        : !toolResult && action !== 'deny' && worker === tasks[0]
          ? journalCommand
          : null;
    const tool = terminalCommand
      ? {
          id: worker === tasks[1] ? 'child-terminal-control' : 'completed-child-action',
          type: 'function',
          function: { name: 'terminal', arguments: JSON.stringify({ command: terminalCommand }) },
        }
      : delegate
        ? {
            id: 'call-team-fixture',
            type: 'function',
            function: {
              name: 'delegate_task',
              arguments: JSON.stringify({ tasks: tasks.map((goal) => ({ goal })) }),
            },
          }
        : undefined;
    const base = { id: 'team-fixture', model: 'team-fixture', created: 1 };
    const finish_reason = tool ? 'tool_calls' : 'stop';
    const message = tool
      ? { role: 'assistant', content: null, tool_calls: [tool] }
      : { role: 'assistant', content };
    if (!input.stream) {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          ...base,
          object: 'chat.completion',
          choices: [{ index: 0, message, finish_reason }],
        })
      );
      return;
    }
    response.setHeader('Content-Type', 'text/event-stream');
    const delta = tool ? { ...message, tool_calls: [{ index: 0, ...tool }] } : message;
    for (const choice of [
      { index: 0, delta, finish_reason: null },
      { index: 0, delta: {}, finish_reason },
    ]) {
      response.write(
        'data: ' +
          JSON.stringify({
            ...base,
            object: 'chat.completion.chunk',
            choices: [choice],
          }) +
          '\n\n'
      );
    }
    response.end('data: [DONE]\n\n');
  });
  let desktop: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing team fixture address');
    const base_url = `http://127.0.0.1:${address.port}/v1`;
    const model = {
      provider: 'custom',
      model: 'team-fixture',
      base_url,
      api_mode: 'chat_completions',
    };
    const review = path.join(home, 'profiles', 'review');
    await mkdir(review, { recursive: true });
    await writeFile(
      path.join(home, '.newcc-initialized.json'),
      JSON.stringify({
        formatVersion: 1,
        transactionId: randomUUID(),
        mode: 'fresh',
      })
    );
    await writeFile(path.join(home, '.env'), 'OPENAI_API_KEY=team-fixture-key\n');
    await writeFile(path.join(review, '.env'), 'OPENAI_API_KEY=team-fixture-key\n');
    await writeFile(
      path.join(review, 'config.yaml'),
      JSON.stringify({
        model: { ...model, default: model.model },
        model_catalog: { enabled: false },
      })
    );
    await writeFile(
      path.join(home, 'config.yaml'),
      JSON.stringify({
        model: { ...model, default: model.model },
        auxiliary: { title_generation: { enabled: false }, compression: model },
        delegation: {
          ...model,
          gateway_mode: action === 'crash' ? 'background' : 'inline',
          max_concurrent_children: 2,
        },
        gateway: { multiplex_profiles: true },
        approvals: { mode: 'manual', timeout: 60 },
        model_catalog: { enabled: false },
      })
    );
    const startDesktop = () =>
      launchElectronApp({
        executablePath: process.env.NEW_CC_FIRST_MODEL_E2E_EXECUTABLE,
        userDataDir: isolated,
        env: {
          NEW_CC_E2E: '0',
          NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
          NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
          ORIA_CORE_HOME: home,
          NEW_CC_PROJECTLESS_ROOT: workspaces,
          HOME: isolated,
          USERPROFILE: isolated,
        },
      });
    desktop = await startDesktop();
    const { page } = desktop;
    await page.exposeFunction(
      'observeNewCCTeamCompletion',
      (taskId: string, childSession: string) => {
        completed.set(taskId, childSession);
      }
    );
    await page.evaluate(() => {
      const report = (
        window as Window & {
          observeNewCCTeamCompletion(taskId: string, childSession: string): Promise<void>;
        }
      ).observeNewCCTeamCompletion;
      window.electronAPI.oriaCore.onEvent((event) => {
        if (event.type !== 'subagent.complete') return;
        const payload = event.payload as { subagent_id?: string; child_session_id?: string };
        if (payload.subagent_id && payload.child_session_id) {
          void report(payload.subagent_id, payload.child_session_id);
        }
      });
    });
    await expect
      .poll(
        () => page.evaluate(async () => (await window.electronAPI.oriaCore.getStatus()).state),
        {
          timeout: 60_000,
        }
      )
      .toBe('ready');
    const shell = page.locator('[data-oria-core-chat-shell]');
    const sidebarRow = page.locator('[data-shell-sidebar-row]');
    if ((await sidebarRow.getAttribute('data-shell-sidebar-open')) !== 'true') {
      await page.locator('[data-shell-toggle-sidebar]').click();
    }
    const sidebar = page.locator('[data-shell-sidebar]');
    const newChat = sidebar.getByRole('button', { name: /^(New chat|新对话)$/iu }).first();
    const chooseProfile = (profile: string) => selectDraftProfile(page, profile);
    const send = async (text: string) => {
      await page.locator('[data-composer-input]').fill(text);
      await page.locator('[data-composer-action="send"]').click();
    };
    await newChat.click();
    await chooseProfile('review');
    await send('Unrelated review fixture');
    await expect(page.getByRole('paragraph').filter({ hasText: 'Fixture helper' })).toBeVisible({
      timeout: 35_000,
    });
    const reviewSessionId = await shell.getAttribute('data-oria-core-active-session-id');
    expect(reviewSessionId).toBeTruthy();
    await expect
      .poll(() =>
        page.evaluate(() => window.electronAPI.oriaCore.listSessions({ profile: 'review' }))
      )
      .toEqual(expect.arrayContaining([expect.objectContaining({ sessionId: reviewSessionId })]));
    await expect(sidebar.getByRole('button', { name: /Unrelated review fixture/u })).toBeVisible();
    await newChat.click();
    await chooseProfile('default');
    await send(goal);
    if (action === 'stop') {
      // Manual policy also guards the sibling's journal write. The children
      // can request approval in either order. Authorize just this one write
      // and leave the deletion pending for the stop/deny assertions.
      await expect(shell).toHaveAttribute('data-oria-core-active-session-id', /.+/u);
      const sessionId = (await shell.getAttribute('data-oria-core-active-session-id'))!;
      expect(sessionId).not.toBe(reviewSessionId);
      const journalApproval = () =>
        page.evaluate(
          async ({ sessionId, journalCommand }) =>
            (await window.electronAPI.oriaCore.listApprovals(sessionId)).find(
              (approval) => approval.command === journalCommand
            ),
          { sessionId, journalCommand }
        );
      await expect.poll(journalApproval, { timeout: 35_000 }).toMatchObject({
        command: journalCommand,
        choices: expect.arrayContaining(['once']),
      });
      const { approvalId } = (await journalApproval())!;
      const receipt = await page.evaluate(
        ({ sessionId, approvalId }) =>
          window.electronAPI.oriaCore.respondApproval({
            sessionId,
            approvalId,
            choice: 'once',
          }),
        { sessionId, approvalId }
      );
      expect(receipt).toEqual({ resolved: 1, approvalId, choice: 'once' });
    }
    if (action === 'crash') {
      await expect(shell).toHaveAttribute('data-oria-core-active-session-id', /.+/u);
      const python = path.resolve(
        'runtime/python',
        `${process.platform}-${process.arch}`,
        'python',
        process.platform === 'win32' ? 'python.exe' : 'bin/python3.14'
      );
      const query = `
import json, sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name = 'async_delegations'").fetchone():
        print("null")
        sys.exit()
    row = db.execute(
        "SELECT parent_session_id, state, result_json FROM async_delegations "
        "ORDER BY dispatched_at DESC LIMIT 1"
    ).fetchone()
print(json.dumps([row[0], row[1], json.loads(row[2] or '{}')] if row else None))
`;
      const readDelegation = async () => {
        const result = await promisify(execFile)(python, [
          '-I',
          '-B',
          '-c',
          query,
          path.join(home, 'state.db'),
        ]);
        return JSON.parse(result.stdout);
      };
      const completedChild = expect.objectContaining({ task_index: 0, status: 'completed' });
      await expect
        .poll(readDelegation, { timeout: 40_000 })
        .toEqual([
          expect.stringMatching(/.+/u),
          'running',
          expect.objectContaining({ results: expect.arrayContaining([completedChild]) }),
        ]);
      expect(interruptedChildRequests).toBe(1);
      const [parent] = await readDelegation();
      expect(await readJournal()).toBe('completed\n');
      const owner = JSON.parse(await readFile(path.join(home, 'gateway.pid'), 'utf8')) as {
        pid: number;
        kind: string;
      };
      expect(owner.kind).toBe('oria-core-gateway');
      const bridge = await page.evaluate(() => window.electronAPI.oriaCore.getStatus());
      expect(bridge.state).toBe('ready');
      expect(owner.pid).toBe(bridge.pid);
      // Verify the private test socket independently of the PID file before
      // crashing the owner. Never signal a process from an unverified PID.
      const identity = await promisify(execFile)(
        python,
        [
          '-I',
          '-B',
          '-c',
          'import sys; sys.path.insert(0, sys.argv[1]); from pathlib import Path; ' +
            'from gateway.control_socket import identify_gateway; ' +
            'print(identify_gateway(Path(sys.argv[2]), timeout=2)["pid"])',
          path.resolve('runtime/oria-engine'),
          home,
        ],
        { env: { ...process.env, ORIA_CORE_HOME: home } }
      );
      expect(Number(identity.stdout.trim())).toBe(owner.pid);
      // Kill the ledger owner first. Closing the viewer or using taskkill /T can settle
      // its workers before the owner dies, exercising normal error delivery instead of recovery.
      process.kill(owner.pid, 'SIGKILL');
      await desktop.cleanup();
      desktop = await startDesktop();
      const recovered = desktop.page;
      await expect
        .poll(
          () =>
            recovered.evaluate(async () => (await window.electronAPI.oriaCore.getStatus()).state),
          { timeout: 60_000 }
        )
        .toBe('ready');
      await expect.poll(readDelegation, { timeout: 40_000 }).toEqual([
        parent,
        'unknown',
        expect.objectContaining({
          results: [completedChild, expect.objectContaining({ task_index: 1, status: 'unknown' })],
        }),
      ]);
      expect(await readJournal()).toBe('completed\n');
      expect(interruptedChildRequests).toBe(1);
      return;
    }
    const pending = page.locator(
      '[data-oria-core-approval-card][data-oria-core-approval-status="pending"]'
    );
    await expect(pending).toContainText('team-approval-fixture', { timeout: 28_000 });
    const parentSessionId = await shell.getAttribute('data-oria-core-active-session-id');
    const approvalId = await pending.getAttribute('data-oria-core-approval-card');
    expect(parentSessionId).toBeTruthy();
    expect(approvalId).toBeTruthy();
    const isolation = await page.evaluate(
      async ({ reviewSessionId, parentSessionId, approvalId }) => {
        const api = window.electronAPI.oriaCore;
        const unrelated = await api.listApprovals(reviewSessionId);
        const response = await api.respondApproval({
          sessionId: reviewSessionId,
          approvalId,
          choice: 'deny',
        });
        const parent = await api.listApprovals(parentSessionId);
        return { unrelated, response, parent };
      },
      {
        reviewSessionId: reviewSessionId!,
        parentSessionId: parentSessionId!,
        approvalId: approvalId!,
      }
    );
    expect(isolation.unrelated).toEqual([]);
    expect(isolation.response.resolved).toBe(0);
    expect(isolation.parent).toEqual(
      expect.arrayContaining([expect.objectContaining({ approvalId })])
    );
    if (action === 'stop') {
      const permission = page.locator('[data-oria-core-permission-mode-trigger]');
      await expect(permission).toBeEnabled();
      await permission.click();
      const stricter = page.locator(
        '[data-oria-core-permission-mode="default"][aria-checked="false"]'
      );
      const choice = (await stricter.count())
        ? stricter
        : page.locator('[data-oria-core-permission-mode="accept_edits"]');
      await choice.click();
      await expect(choice).toHaveCount(0);
      await expect(
        page.locator('[data-oria-core-recovered-approvals]').locator(pending)
      ).toBeVisible();
      await expect
        .poll(async () => {
          try {
            return await readJournal();
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw error;
          }
        })
        .toBe('completed\n');
      const readQueue = () =>
        page.evaluate(
          (sessionId) => window.electronAPI.oriaCore.listTurnQueue(sessionId),
          parentSessionId!
        );
      await page.locator('[data-composer-input]').fill(queuedPrompt);
      await page.locator('[data-composer-action="queue"]').click();
      const queuedItem = expect.objectContaining({ text: queuedPrompt, status: 'queued' });
      await expect.poll(readQueue).toMatchObject({
        ok: true,
        value: { state: 'active', items: expect.arrayContaining([queuedItem]) },
      });
      const stop = page.locator('[data-composer-action="stop"]');
      await stop.click();
      await expect(stop).toHaveCount(0);
      const pausedQueue = {
        ok: true,
        value: {
          state: 'paused-by-stop',
          pauseReason: 'interrupted',
          items: expect.arrayContaining([queuedItem]),
        },
      };
      await expect.poll(readQueue).toMatchObject(pausedQueue);
      await expect(page.locator('[data-oria-core-turn-queue-panel]')).toHaveAttribute(
        'data-oria-core-turn-queue-state',
        'paused-by-stop'
      );
      await expect(pending).toHaveCount(0);
      await expect
        .poll(() =>
          page.evaluate(
            (sessionId) => window.electronAPI.oriaCore.listApprovals(sessionId),
            parentSessionId!
          )
        )
        .toEqual([]);
      const stale = await page.evaluate(
        ({ sessionId, approvalId }) =>
          window.electronAPI.oriaCore.respondApproval({ sessionId, approvalId, choice: 'deny' }),
        { sessionId: parentSessionId!, approvalId: approvalId! }
      );
      expect(stale.resolved).toBe(0);
      expect(await readFile(path.join(marker, 'sentinel'), 'utf8')).toBe('preserved');
      await send(takeoverPrompt);
      await expect(page.getByRole('paragraph').filter({ hasText: takeoverReply })).toBeVisible({
        timeout: 45_000,
      });
      await expect.poll(readQueue).toMatchObject(pausedQueue);
      expect(childCommandRequests).toBe(1);
      expect(await readFile(path.join(marker, 'sentinel'), 'utf8')).toBe('preserved');
      expect(await readJournal()).toBe('completed\n');
      expect(queuedRequests).toBe(0);
      const queuePanel = page.locator('[data-oria-core-turn-queue-panel]');
      await queuePanel.getByRole('button', { name: /^(Resume|继续)$/u }).click();
      await expect(page.getByRole('paragraph').filter({ hasText: queuedReply })).toBeVisible({
        timeout: 45_000,
      });
      await expect
        .poll(readQueue)
        .toMatchObject({ ok: true, value: { state: 'active', items: [] } });
      await expect(queuePanel).toHaveCount(0);
      expect(queuedRequests).toBe(1);
      return;
    }
    const openConversation = async (id: string) => {
      await page
        .locator(`[data-sidebar-session-id=${JSON.stringify(id)}]`)
        .getByRole('button')
        .first()
        .click();
      await expect(shell).toHaveAttribute('data-oria-core-active-session-id', id);
    };
    const chips = page.locator('[data-subagent-activity-chip]');
    await expect(chips).toHaveCount(tasks.length);
    const liveTaskIds = await chips.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-subagent-activity-chip')).sort()
    );
    // Inactive named Profiles are hidden in the workbench sidebar, while
    // the per-window back stack retains the conversation we just left.
    await page.keyboard.press('ControlOrMeta+[');
    await expect(shell).toHaveAttribute('data-oria-core-active-session-id', reviewSessionId!);
    await expect(pending).toHaveCount(0);
    await openConversation(parentSessionId!);
    await expect(pending).toHaveAttribute('data-oria-core-approval-card', approvalId!);
    await expect(
      page.locator('[data-oria-core-recovered-approvals]').locator(pending)
    ).toBeVisible();
    await pending.getByRole('button', { name: /^(?:Deny|拒绝)$/u }).click();
    await expect(page.getByRole('paragraph').filter({ hasText: reply })).toBeVisible({
      timeout: 45_000,
    });
    expect(JSON.parse(childToolReceipt ?? '{}')).toMatchObject({
      status: 'blocked',
      exit_code: -1,
      error: expect.stringContaining('BLOCKED: Action denied by user. The user has NOT consented'),
    });
    expect(await readFile(path.join(marker, 'sentinel'), 'utf8')).toBe('preserved');

    expect(offered).toBe(true);
    expect([...entered].sort()).toEqual(tasks);
    expect([...returned].sort()).toEqual(tasks);
    expect(peakWorkers).toBe(2);
    const python = path.resolve(
      'runtime/python',
      `${process.platform}-${process.arch}`,
      'python',
      process.platform === 'win32' ? 'python.exe' : 'bin/python3.14'
    );
    const query = `
import json, sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    print(json.dumps(db.execute(
        "SELECT DISTINCT child.id, child.parent_session_id FROM sessions child "
        "JOIN messages source ON source.session_id = child.parent_session_id "
        "WHERE child.source = 'subagent' AND source.role = 'user' AND source.content = ?",
        (sys.argv[2],),
    ).fetchall()))
`;
    let rows: [string, string][] = [];
    await expect
      .poll(async () => {
        const result = await promisify(execFile)(python, [
          '-I',
          '-B',
          '-c',
          query,
          path.join(home, 'state.db'),
          goal,
        ]);
        rows = JSON.parse(result.stdout) as [string, string][];
        return rows;
      })
      .toEqual([
        [expect.any(String), expect.any(String)],
        [expect.any(String), expect.any(String)],
      ]);
    expect(new Set(rows.map(([, parent]) => parent)).size).toBe(1);
    await expect
      .poll(() => [...completed.values()].sort())
      .toEqual(rows.map(([child]) => child).sort());
    expect(liveTaskIds).toEqual([...completed.keys()].sort());
    // Completed steps collapse under the process summary. Their details stay
    // available in the overview, without duplicate chips below the answer.
    await expect(chips).toHaveCount(0);
    const overview = page.locator('[data-session-overview-surface]');
    const agents = overview.getByRole('button', { name: /^(?:子智能体|Subagents) 2$/u });
    if ((await agents.getAttribute('aria-expanded')) !== 'true') await agents.click();
    for (const name of tasks)
      await expect(overview.getByRole('button', { name, exact: true })).toHaveCount(1);
  } finally {
    try {
      await desktop?.cleanup();
      if (desktop)
        await stopIsolatedStandardGateway(home, process.env.NEW_CC_FIRST_MODEL_E2E_EXECUTABLE);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(isolated, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  }
}
