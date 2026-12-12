import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { launchPackagedRenderer, stopIsolatedStandardGateway } from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';
import { packagedSkipReason, resolvePackagedExecutable } from './packaged-test-gate';

type Thread = { sessionId: string; title: string };

async function createThread(main: Page, title: string): Promise<Thread> {
  // A durable session needs a model identity. No provider credentials or turns are needed.
  const { sessionId } = await main.evaluate(
    (title) =>
      window.electronAPI.oriaCore.createSession({
        workspaceKind: 'projectless',
        model: 'offline-lifecycle-fixture',
        title,
      }),
    title
  );
  return { sessionId, title };
}

async function openThread(main: Page, thread: Thread) {
  const [page, result] = await Promise.all([
    main.context().waitForEvent('page', { timeout: 15_000 }),
    main.evaluate((id) => window.electronAPI.openThreadWindow?.(id), thread.sessionId),
  ]);
  expect(result).toEqual({ ok: true });
  await expect(page).toHaveURL((url) => url.searchParams.get('sessionId') === thread.sessionId);
  await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
    'data-oria-core-active-session-id',
    thread.sessionId
  );
  await expect(page.locator('[data-shell-header-title]')).toContainText(thread.title);
  return page;
}

async function expectScopedAccess(page: Page, own: Thread, other: Thread) {
  // A dedicated window must never warm up a sibling's history or queue.
  await expect(page.getByRole('button', { name: other.title, exact: true })).toHaveCount(0);
  await expect(page.getByText(/not authorized for Oria Core session/)).toHaveCount(0);
  expect(
    await page.evaluate((id) => window.electronAPI.oriaCore.getHistory(id), own.sessionId)
  ).toEqual([]);
  await expect(
    page.evaluate((id) => window.electronAPI.oriaCore.activateSession(id), other.sessionId)
  ).rejects.toThrow(/not authorized for Oria Core session/);
  await expect(
    page.evaluate((id) => window.electronAPI.oriaCore.getHistory(id), other.sessionId)
  ).rejects.toThrow(/does not own Oria session/);
}

async function expectThreads(page: Page, ...threads: Thread[]) {
  const rows = await page.evaluate(() =>
    window.electronAPI.oriaCore.listSessions({ archived: 'exclude' })
  );
  for (const thread of threads) {
    expect(rows.filter((row) => row.sessionId === thread.sessionId)).toEqual([
      expect.objectContaining(thread),
    ]);
  }
}

async function renameThread(page: Page, thread: Thread, title: string): Promise<Thread> {
  const renamed = { ...thread, title };
  await page.evaluate(
    ({ sessionId, title }) =>
      window.electronAPI.oriaCore.updateSessionMetadata(sessionId, { title }),
    renamed
  );
  return renamed;
}

test('packaged Oria Core isolates thread windows and persists session updates across a cold restart', async () => {
  test.setTimeout(210_000);
  const executablePath = resolvePackagedExecutable();
  const skipReason = packagedSkipReason({ executablePath });
  test.skip(Boolean(skipReason), skipReason ?? 'Packaged Electron E2E is enabled.');

  // Managed projectless workspaces reject symlink ancestors, including /var on macOS.
  const root = await mkdtemp(join(await realpath(tmpdir()), 'oria-th-'));
  const home = join(root, 'oria-core');
  const launch = () =>
    launchPackagedRenderer(executablePath, root, {
      ...Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined])),
      PATH: process.env.PATH,
      ORIA_CORE_GIT_BASH_PATH: process.env.ORIA_CORE_GIT_BASH_PATH,
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      SYSTEMROOT: process.env.SYSTEMROOT,
      HOME: root,
      USERPROFILE: root,
      ORIA_CORE_HOME: home,
      NEW_CC_PROJECTLESS_ROOT: join(root, 'managed'),
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E: '0',
      NEW_CC_ORIA_CORE_REQUIRE_REAL: '1',
      NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: 'canonical',
    });
  let launched: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    launched = await launch();
    const { page } = launched;
    await completeOriaCoreFirstRun(page, { waitReady: true });
    const firstStatus = await page.evaluate(() => window.electronAPI.oriaCore.getStatus());
    expect(firstStatus.pid).toBeGreaterThan(0);
    // A fresh profile has no default or claimed trial. Refuse before writing
    // an unresumable session, then allow creation with an explicit model.
    const missingModelTitle = 'Session without a model';
    await expect(
      page.evaluate(
        (title) =>
          window.electronAPI.oriaCore.createSession({ workspaceKind: 'projectless', title }),
        missingModelTitle
      )
    ).rejects.toThrow(/invalid_params|select a model/i);
    const afterRefusal = await page.evaluate(() =>
      window.electronAPI.oriaCore.listSessions({ archived: 'exclude' })
    );
    expect(afterRefusal.some((row) => row.title === missingModelTitle)).toBe(false);
    const primary = await createThread(page, 'First dedicated thread');
    const sibling = await createThread(page, 'Second dedicated thread');
    expect(primary.sessionId).not.toBe(sibling.sessionId);
    await expectThreads(page, primary, sibling);

    const first = await openThread(page, primary);
    const second = await openThread(page, sibling);
    const count = page.context().pages().length;
    expect(
      await page.evaluate((id) => window.electronAPI.openThreadWindow?.(id), primary.sessionId)
    ).toEqual({ ok: true });
    await expectScopedAccess(first, primary, sibling);
    await expectScopedAccess(second, sibling, primary);
    const renamed = await renameThread(page, primary, 'Persisted thread title');
    await expectThreads(first, renamed);
    await expectThreads(page, renamed, sibling);
    await expect(second.locator('[data-shell-header-title]')).toContainText(sibling.title);
    expect(page.context().pages()).toHaveLength(count);
    await first.close();
    await second.close();

    // The standard gateway outlives Electron. Stop both to test recovery from disk.
    await launched.cleanup();
    launched = undefined;
    await stopIsolatedStandardGateway(home, executablePath);
    launched = await launch();
    const restarted = launched.page;
    expect(
      await restarted.evaluate(() => window.electronAPI.oriaCoreInitialization.status())
    ).toMatchObject({ initialized: true });
    await completeOriaCoreFirstRun(restarted, { waitReady: true });
    const secondStatus = await restarted.evaluate(() => window.electronAPI.oriaCore.getStatus());
    expect(secondStatus.pid).toBeGreaterThan(0);
    expect(secondStatus.pid).not.toBe(firstStatus.pid);
    await expectThreads(restarted, renamed, sibling);
    const reopened = await openThread(restarted, renamed);
    await expectScopedAccess(reopened, renamed, sibling);
    const updated = await renameThread(reopened, renamed, 'Updated after relaunch');
    await expectThreads(restarted, updated, sibling);
  } finally {
    await launched?.cleanup();
    await stopIsolatedStandardGateway(home, executablePath);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
