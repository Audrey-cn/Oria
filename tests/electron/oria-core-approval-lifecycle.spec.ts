import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startSemanticArchiveProvider } from '../fixtures/oria-core/semantic-archive-provider';
import { launchInitializedApp, stopIsolatedStandardGateway } from './electron-launch';

async function selectMode(page: Page, mode: 'accept_edits' | 'default' | 'dont_ask') {
  const trigger = page.locator('[data-oria-core-permission-mode-trigger]');
  await trigger.click();
  const option = page.locator(`[data-oria-core-permission-mode="${mode}"]`);
  if ((await option.getAttribute('aria-checked')) === 'true') {
    await trigger.click();
  } else {
    await option.click();
    if (mode === 'dont_ask')
      await page.locator('[data-oria-core-full-access-confirm-submit]').click();
  }
  await expect(option).toHaveCount(0);
  await expect(trigger).toContainText(
    {
      accept_edits: /Approve for me|帮我批准/u,
      default: /Ask for approval|请求批准/u,
      dont_ask: /Full access|完全访问/u,
    }[mode]
  );
}

async function submit(page: Page, name: string) {
  await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
  await page.locator('[data-composer-input]').fill('Run the guarded fixture ' + name);
  await page.locator('[data-composer-input]').press('Enter');
  await expect(page.locator('[data-message-role="user"]').last()).toContainText(
    'Run the guarded fixture ' + name,
    { timeout: 30000 }
  );
}

function pending(page: Page) {
  return page.locator('[data-oria-core-approval-card][data-oria-core-approval-status="pending"]');
}

async function exactApproval(page: Page, command: string) {
  const card = pending(page);
  await expect(card).toBeVisible({ timeout: 45_000 });
  await expect(card).toHaveCount(1);
  await expect(card.locator('[data-approval-command]')).toHaveText(command);
  const id = await card.getAttribute('data-oria-core-approval-card');
  const sessionId = await page
    .locator('[data-oria-core-chat-shell]')
    .getAttribute('data-oria-core-active-session-id');
  if (!id || !sessionId) throw new Error('Expected an approval and its owner');
  await expect
    .poll(() =>
      page.evaluate((owner) => window.electronAPI.oriaCore.listApprovals(owner), sessionId)
    )
    .toEqual([expect.objectContaining({ approvalId: id, command })]);
  return { sessionId, approvalId: id };
}

async function expectFinished(page: Page, count: number) {
  await expect(
    page.getByRole('paragraph').filter({ hasText: /^Guarded fixture finished$/u })
  ).toHaveCount(count, { timeout: 45_000 });
  await expect(pending(page)).toHaveCount(0);
  await expect(page.locator('[data-live-assistant-turn]')).toHaveCount(0);
}

test('balanced and strict approvals execute once, and Full access cannot replay a denial', async () => {
  test.setTimeout(180_000);
  await withApprovalFixture(async ({ launch, root, setCommand }) => {
    const page = await launch();
    // Balanced permits ordinary workspace writes. Cross the workspace boundary
    // into the disposable profile to exercise a real, mandatory approval.
    const journal = path.join(root, 'append-only-fixture');
    await writeFile(journal, '');
    const command = `printf 'approved\\n' >> '${journal.replaceAll('\\', '/')}'`;
    setCommand(command);
    await selectMode(page, 'accept_edits');
    await submit(page, 'once');
    const first = await exactApproval(page, command);
    const waiting = page.locator('[data-approval-gate="pending"]');
    await expect(waiting).toContainText(/等待批准，尚未执行|Awaiting approval · Not yet run/);
    await expect(waiting).not.toContainText(/正在运行|Running command/);
    expect(await readFile(journal, 'utf8')).toBe('');
    await pending(page)
      .getByRole('button', { name: /^(Allow once|批准一次)$/u })
      .click();
    await expectFinished(page, 1);
    await expect(waiting).toHaveCount(0);
    expect(await readFile(journal, 'utf8')).toBe('approved\n');
    const stale = await page.evaluate(
      (input) => window.electronAPI.oriaCore.respondApproval({ ...input, choice: 'once' }),
      first
    );
    expect(stale.resolved).toBe(0);

    await selectMode(page, 'default');
    await submit(page, 'strict');
    const second = await exactApproval(page, command);
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.approvalId).not.toBe(first.approvalId);
    expect(await readFile(journal, 'utf8')).toBe('approved\n');
    await pending(page)
      .getByRole('button', { name: /^(Allow once|批准一次)$/u })
      .click();
    await expectFinished(page, 2);
    expect(await readFile(journal, 'utf8')).toBe('approved\napproved\n');

    await submit(page, 'denied');
    const denied = await exactApproval(page, command);
    await pending(page)
      .getByRole('button', { name: /^(Deny|拒绝)$/u })
      .click();
    await expectFinished(page, 3);
    await expect(page.locator('[data-oria-core-process-block] > summary').last()).toContainText(
      /已拒绝，未执行|Denied · Not run/
    );
    await selectMode(page, 'dont_ask');
    const rejected = await page.evaluate(
      (input) => window.electronAPI.oriaCore.respondApproval({ ...input, choice: 'once' }),
      denied
    );
    expect(rejected.resolved).toBe(0);
    expect(await readFile(journal, 'utf8')).toBe('approved\napproved\n');
  });
});

test('a cold restart retains an approved rule and discards an unanswered request', async () => {
  test.setTimeout(200_000);
  await withApprovalFixture(async ({ launch, root, setCommand }) => {
    const page = await launch();
    await selectMode(page, 'accept_edits');
    // This reversible permission change is confined to a file in the private
    // managed workspace. Unlike a forced boundary prompt, its rule can be saved.
    const persistent = "printf 'grant\\n' >> grant-receipt && chmod 666 grant-receipt";
    setCommand(persistent);
    await submit(page, 'permanent');
    await exactApproval(page, persistent);
    await pending(page)
      .getByRole('button', { name: /^(Always allow|始终允许)$/u })
      .click();
    await expectFinished(page, 1);
    const readGrants = async () => {
      const managed = path.join(root, 'managed');
      const receipts = (await readdir(managed, { recursive: true })).filter(
        (file) => path.basename(file) === 'grant-receipt'
      );
      return Promise.all(receipts.map((file) => readFile(path.join(managed, file), 'utf8')));
    };
    expect(await readGrants()).toEqual(['grant\n']);

    const untouched = path.join(root, 'untouched');
    await writeFile(untouched, 'safe');
    const other = `printf 'unexpected' >> '${untouched.replaceAll('\\', '/')}'`;
    setCommand(other);
    await submit(page, 'pending');
    const unanswered = await exactApproval(page, other);
    const restarted = await launch();
    const row = restarted.locator(
      `[data-sidebar-session-id=${JSON.stringify(unanswered.sessionId)}]`
    );
    if (
      (await restarted
        .locator('[data-shell-sidebar-row]')
        .getAttribute('data-shell-sidebar-open')) !== 'true'
    )
      await restarted.locator('[data-shell-toggle-sidebar]').click();
    await row.getByRole('button').first().click();
    await expect(restarted.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      unanswered.sessionId
    );
    // The shell selects a row before the renderer owns its live session.
    // Wait for the transcript fetched by the ownership-checked history IPC.
    await expect(restarted.locator('[data-message-role="user"]').last()).toContainText(
      'Run the guarded fixture pending',
      { timeout: 35_000 }
    );
    await expect(restarted.locator('[data-composer-input]')).toBeEditable();
    await expect(restarted.locator('[data-oria-core-model-trigger]')).toContainText(
      'archive-fixture'
    );
    const after = await restarted.evaluate(async (input) => {
      const api = window.electronAPI.oriaCore;
      return {
        approvals: await api.listApprovals(input.sessionId),
        late: await api.respondApproval({ ...input, choice: 'once' }),
      };
    }, unanswered);
    expect(after.approvals).toEqual([]);
    expect(after.late.resolved).toBe(0);
    await expect(pending(restarted)).toHaveCount(0);
    setCommand(persistent);
    await selectMode(restarted, 'accept_edits');
    await submit(restarted, 'permanent again');
    await expect.poll(readGrants, { timeout: 45_000 }).toEqual(['grant\ngrant\n']);
    await expectFinished(restarted, 2);
    expect(await readFile(untouched, 'utf8')).toBe('safe');
  });
});

async function withApprovalFixture(
  run: (fixture: {
    launch(): Promise<Page>;
    root: string;
    setCommand(command: string): void;
  }) => Promise<void>
) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'oria-approval-'));
  const home = path.join(root, 'oria-core');
  let command = '';
  const peer = await startSemanticArchiveProvider(() => command);
  let desktop: Awaited<ReturnType<typeof launchInitializedApp>> | undefined;
  const close = async () => {
    if (!desktop) return;
    await desktop.cleanup();
    desktop = undefined;
    await stopIsolatedStandardGateway(home);
  };
  try {
    await mkdir(home);
    await writeFile(
      path.join(home, '.newcc-initialized.json'),
      JSON.stringify({ formatVersion: 1, transactionId: randomUUID(), mode: 'fresh' })
    );
    await writeFile(path.join(home, '.env'), 'OPENAI_API_KEY=local-fixture\n');
    await writeFile(
      path.join(home, 'config.yaml'),
      JSON.stringify({
        model: { ...peer.provider, default: peer.provider.model },
        auxiliary: { compression: peer.provider, title_generation: { enabled: false } },
        approvals: { mode: 'manual', timeout: 90 },
        model_catalog: { enabled: false },
      })
    );
    const launch = async () => {
      await close();
      desktop = await launchInitializedApp({
        userDataDir: root,
        env: {
          HOME: root,
          USERPROFILE: root,
          ORIA_CORE_HOME: home,
          NEW_CC_PROJECTLESS_ROOT: path.join(root, 'managed'),
          NEW_CC_E2E: '0',
          NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
          NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
          // The owner must restart too. A detached Gateway intentionally
          // keeps live approvals when only a viewer is closed.
          NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: 'canonical',
        },
      });
      const page = desktop.page;
      await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
      if (
        (await page.locator('[data-shell-sidebar-row]').getAttribute('data-shell-sidebar-open')) !==
        'true'
      )
        await page.locator('[data-shell-toggle-sidebar]').click();
      await page
        .locator('[data-shell-sidebar]')
        .getByRole('button', { name: /^(New chat|新对话)$/u })
        .first()
        .click();
      await expect(page.locator('[data-oria-core-workspace-trigger]')).toBeEnabled();
      return page;
    };
    await run({
      launch,
      root,
      setCommand(value) {
        command = value;
      },
    });
  } finally {
    try {
      await close();
    } finally {
      await peer.close();
    }
    await rm(root, { force: true, recursive: true, maxRetries: 10, retryDelay: 250 });
  }
}
