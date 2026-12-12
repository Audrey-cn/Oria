import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import type { ElectronApplication, Page } from 'playwright';
import { launchElectronApp } from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';

type AppProtocolEnvelope = Awaited<
  ReturnType<NonNullable<NonNullable<Window['electronAPI']>['appProtocol']>['getSnapshot']>
>;
type AppProtocolThread = AppProtocolEnvelope['snapshot']['threads'][number];
type AppProtocolCursor = Pick<AppProtocolEnvelope, 'epoch' | 'revision'>;
type AppProtocolReplay = {
  reset: boolean;
  cursor: AppProtocolCursor;
  events: AppProtocolEnvelope[];
};
type AppProtocolApiWithReconnect = NonNullable<
  NonNullable<Window['electronAPI']>['appProtocol']
> & {
  reconnect?: (cursor: AppProtocolCursor) => Promise<AppProtocolReplay>;
};

async function waitForElectronApi(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(
    () => typeof (window as Window & { electronAPI?: unknown }).electronAPI === 'object'
  );
}

async function openThreadWindow(
  app: ElectronApplication,
  mainPage: Page,
  sessionId: string
): Promise<Page> {
  const opened = app.waitForEvent('window');
  const result = await mainPage.evaluate(async (targetSessionId) => {
    return window.electronAPI.openThreadWindow?.(targetSessionId);
  }, sessionId);
  expect(result).toEqual({ ok: true });

  const threadPage = await opened;
  await waitForElectronApi(threadPage);
  await threadPage.waitForFunction(
    (targetSessionId) =>
      new URL(window.location.href).searchParams.get('sessionId') === targetSessionId,
    sessionId
  );
  return threadPage;
}

async function initializePublisher(page: Page): Promise<AppProtocolEnvelope> {
  return page.evaluate(async () => {
    const protocol = window.electronAPI.appProtocol;
    if (!protocol) throw new Error('App Protocol API unavailable.');
    return protocol.getSnapshot();
  });
}

// hermes 权限（打包）下窗口 header 标题取 Hermes 会话标题，不反映 DB 会话
// （见 src/modules/oria-shell/components/OriaCoreChatShell.tsx 的 header 逻辑），
// 因此线程标题一律经 App Protocol 快照断言，保证两种运行权限下语义一致。
async function readSnapshotThread(
  page: Page,
  sessionId: string
): Promise<AppProtocolThread | undefined> {
  return page.evaluate(async (targetSessionId) => {
    const protocol = window.electronAPI.appProtocol;
    if (!protocol) throw new Error('App Protocol API unavailable.');
    const envelope = await protocol.getSnapshot();
    return envelope.snapshot.threads.find((thread) => thread.id === targetSessionId);
  }, sessionId);
}

async function reconnect(page: Page, cursor: AppProtocolCursor): Promise<AppProtocolReplay> {
  return page.evaluate(async (targetCursor) => {
    const protocol = window.electronAPI.appProtocol as AppProtocolApiWithReconnect | undefined;
    if (typeof protocol?.reconnect !== 'function') {
      throw new Error('App Protocol reconnect API unavailable.');
    }
    return protocol.reconnect(targetCursor);
  }, cursor);
}

async function createSessionAndWaitForPush(
  page: Page,
  session: { id: string; title: string }
): Promise<{ before: AppProtocolEnvelope; pushed: AppProtocolEnvelope }> {
  return page.evaluate(async (fixture) => {
    const { appProtocol, database } = window.electronAPI;
    if (!appProtocol || !database) {
      throw new Error(
        `Required desktop APIs unavailable: appProtocol=${Boolean(appProtocol)}, database=${Boolean(database)}.`
      );
    }

    const before = await appProtocol.getSnapshot();
    let unsubscribe = () => undefined;
    const pushedPromise = new Promise<AppProtocolEnvelope>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        unsubscribe();
        reject(new Error('Timed out waiting for an App Protocol invalidation push.'));
      }, 10_000);
      unsubscribe = appProtocol.onSnapshotChanged((envelope) => {
        if (!envelope.snapshot.threads.some((thread) => thread.id === fixture.id)) return;
        window.clearTimeout(timeout);
        unsubscribe();
        resolve(envelope);
      });
    });

    await database.createSession({
      id: fixture.id,
      title: fixture.title,
      description: '',
      mode: 'chat',
    });
    return { before, pushed: await pushedPromise };
  }, session);
}

async function updateSessionAndWaitForPush(
  page: Page,
  sessionId: string,
  title: string
): Promise<AppProtocolEnvelope> {
  return page.evaluate(
    async ({ targetSessionId, nextTitle }) => {
      const { appProtocol, database } = window.electronAPI;
      if (!appProtocol || !database) {
        throw new Error(
          `Required desktop APIs unavailable: appProtocol=${Boolean(appProtocol)}, database=${Boolean(database)}.`
        );
      }

      let unsubscribe = () => undefined;
      const pushedPromise = new Promise<AppProtocolEnvelope>((resolve, reject) => {
        const timeout = window.setTimeout(() => {
          unsubscribe();
          reject(new Error('Timed out waiting for the updated App Protocol thread.'));
        }, 10_000);
        unsubscribe = appProtocol.onSnapshotChanged((envelope) => {
          const thread = envelope.snapshot.threads.find(
            (candidate) => candidate.id === targetSessionId
          );
          if (thread?.title !== nextTitle) return;
          window.clearTimeout(timeout);
          unsubscribe();
          resolve(envelope);
        });
      });

      await database.updateSession(targetSessionId, { title: nextTitle });
      return pushedPromise;
    },
    { targetSessionId: sessionId, nextTitle: title }
  );
}

async function waitForScopedThreadPush(
  page: Page,
  sessionId: string,
  title: string
): Promise<AppProtocolEnvelope> {
  return page.evaluate(
    ({ targetSessionId, nextTitle }) => {
      const protocol = window.electronAPI.appProtocol;
      if (!protocol) throw new Error('App Protocol API unavailable in thread window.');
      return new Promise<AppProtocolEnvelope>((resolve, reject) => {
        let unsubscribe = () => undefined;
        const timeout = window.setTimeout(() => {
          unsubscribe();
          reject(new Error('Timed out waiting for the scoped thread-window push.'));
        }, 10_000);
        unsubscribe = protocol.onSnapshotChanged((envelope) => {
          const thread = envelope.snapshot.threads.find(
            (candidate) => candidate.id === targetSessionId
          );
          if (thread?.title !== nextTitle) return;
          window.clearTimeout(timeout);
          unsubscribe();
          resolve(envelope);
        });
      });
    },
    { targetSessionId: sessionId, nextTitle: title }
  );
}

export async function exercisePublisherLifecycle(executablePath?: string): Promise<void> {
  const userDataDir = await mkdtemp(join(tmpdir(), 'new-cc-backend-lifecycle-'));
  const suffix = `${process.pid}-${Date.now().toString(36)}`;
  const sessionId = `backend-lifecycle-${suffix}`;
  const initialTitle = `Backend lifecycle ${suffix}`;
  const updatedTitle = `Backend lifecycle restarted ${suffix}`;
  let firstCleanup: (() => Promise<void>) | undefined;
  let restartedCleanup: (() => Promise<void>) | undefined;

  try {
    const first = await launchElectronApp({ executablePath, userDataDir });
    firstCleanup = first.cleanup;
    expect(await first.app.evaluate(({ app }) => app.isPackaged)).toBe(Boolean(executablePath));
    // 全新 userData 缺 Hermes 首启标记时整个应用壳被首启 UI 替换；先走真实首启 IPC。
    // 冷重启后 initialized 已持久化，无需再做。
    await completeOriaCoreFirstRun(first.page);

    const firstDelivery = await createSessionAndWaitForPush(first.page, {
      id: sessionId,
      title: initialTitle,
    });
    expect(firstDelivery.pushed.epoch).toBe(firstDelivery.before.epoch);
    expect(firstDelivery.pushed.revision).toBeGreaterThan(firstDelivery.before.revision);
    expect(firstDelivery.pushed.snapshot.threads).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: sessionId, title: initialTitle })])
    );

    const threadPage = await openThreadWindow(first.app, first.page, sessionId);
    // 标题断言走 App Protocol 快照而非窗口 header：hermes 权限下 header 显示
    // 「新对话」等 Hermes 会话标题，DB 会话标题只在协议快照里可断言。
    await expect
      .poll(() => readSnapshotThread(threadPage, sessionId), {
        timeout: 15_000,
        message: `thread 窗口 App Protocol 快照未收敛到线程标题 ${initialTitle}`,
      })
      .toMatchObject({ id: sessionId, title: initialTitle });
    const scopedSnapshot = await initializePublisher(threadPage);
    expect(scopedSnapshot.epoch).toBe(firstDelivery.pushed.epoch);
    expect(scopedSnapshot.revision).toBeGreaterThanOrEqual(firstDelivery.pushed.revision);
    expect(scopedSnapshot.snapshot.threads.map((thread) => thread.id)).toEqual([sessionId]);
    const windowCount = first.app.windows().length;
    expect(
      await first.page.evaluate(async (targetSessionId) => {
        return window.electronAPI.openThreadWindow?.(targetSessionId);
      }, sessionId)
    ).toEqual({ ok: true });
    await expect.poll(() => first.app.windows().length).toBe(windowCount);

    const scopedPushPromise = waitForScopedThreadPush(threadPage, sessionId, updatedTitle);
    const afterWindowPush = await updateSessionAndWaitForPush(first.page, sessionId, updatedTitle);
    const scopedPush = await scopedPushPromise;
    expect(scopedPush).toMatchObject({
      epoch: afterWindowPush.epoch,
      revision: afterWindowPush.revision,
    });
    expect(scopedPush.snapshot.threads.map((thread) => thread.id)).toEqual([sessionId]);
    expect(afterWindowPush.epoch).toBe(firstDelivery.before.epoch);
    expect(afterWindowPush.revision).toBeGreaterThan(firstDelivery.pushed.revision);

    const replayCursor = {
      epoch: scopedSnapshot.epoch,
      revision: scopedSnapshot.revision,
    };
    const [replayed, scopedReplay] = await Promise.all([
      reconnect(first.page, replayCursor),
      reconnect(threadPage, replayCursor),
    ]);
    expect(replayed.reset).toBe(false);
    expect(replayed.cursor.epoch).toBe(afterWindowPush.epoch);
    expect(replayed.cursor.revision).toBeGreaterThanOrEqual(afterWindowPush.revision);
    expect(replayed.events.length).toBeGreaterThan(0);
    expect(replayed.events.map((event) => event.revision)).toEqual(
      Array.from(
        { length: replayed.cursor.revision - replayCursor.revision },
        (_, index) => replayCursor.revision + index + 1
      )
    );
    expect(replayed.events.at(-1)?.revision).toBe(replayed.cursor.revision);
    expect(replayed.events.some((event) => event.revision === afterWindowPush.revision)).toBe(true);
    expect(scopedReplay.reset).toBe(false);
    expect(scopedReplay.cursor.epoch).toBe(afterWindowPush.epoch);
    expect(scopedReplay.events.map((event) => event.revision)).toEqual(
      Array.from(
        { length: scopedReplay.cursor.revision - replayCursor.revision },
        (_, index) => replayCursor.revision + index + 1
      )
    );
    expect(
      scopedReplay.events.every(
        (event) =>
          event.snapshot.threads.length === 1 && event.snapshot.threads[0]?.id === sessionId
      )
    ).toBe(true);
    const caughtUp = await reconnect(first.page, replayed.cursor);
    expect(caughtUp).toEqual({ reset: false, cursor: replayed.cursor, events: [] });

    await threadPage.close();
    await expect.poll(() => threadPage.isClosed()).toBe(true);

    await first.cleanup();
    firstCleanup = undefined;

    const restarted = await launchElectronApp({ executablePath, userDataDir });
    restartedCleanup = restarted.cleanup;
    expect(await restarted.app.evaluate(({ app }) => app.isPackaged)).toBe(Boolean(executablePath));

    const restartedEnvelope = await initializePublisher(restarted.page);
    expect(restartedEnvelope.epoch).not.toBe(afterWindowPush.epoch);
    expect(restartedEnvelope.revision).toBeGreaterThan(0);
    // 冷重启后同样经协议快照断言更新后的线程标题（hermes 权限下 header 不反映 DB 标题）。
    await expect
      .poll(() => readSnapshotThread(restarted.page, sessionId), {
        timeout: 15_000,
        message: `冷重启后 App Protocol 快照未收敛到线程标题 ${updatedTitle}`,
      })
      .toMatchObject({ id: sessionId, title: updatedTitle });
    const resetReplay = await reconnect(restarted.page, replayed.cursor);
    expect(resetReplay.reset).toBe(true);
    expect(resetReplay.cursor.epoch).toBe(restartedEnvelope.epoch);
    expect(resetReplay.cursor.revision).toBeGreaterThanOrEqual(restartedEnvelope.revision);
    expect(resetReplay.events).toHaveLength(1);
    expect(resetReplay.events[0]).toMatchObject({
      epoch: resetReplay.cursor.epoch,
      revision: resetReplay.cursor.revision,
    });

    const postRestartTitle = `${updatedTitle} pushed`;
    const postRestartPush = await updateSessionAndWaitForPush(
      restarted.page,
      sessionId,
      postRestartTitle
    );
    expect(postRestartPush.epoch).toBe(restartedEnvelope.epoch);
    expect(postRestartPush.revision).toBeGreaterThan(restartedEnvelope.revision);
  } finally {
    await restartedCleanup?.();
    await firstCleanup?.();
    await rm(userDataDir, { recursive: true, force: true });
  }
}
