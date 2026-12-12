import { expect, test } from '@playwright/test';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ElectronApplication, Page } from 'playwright';
import { launchInitializedApp } from './electron-launch';

type ElectronTestWindow = Window & { electronAPI: NonNullable<Window['electronAPI']> };
type TerminalReconnectResponse = Awaited<
  ReturnType<NonNullable<NonNullable<Window['electronAPI']>['terminal']>['reconnect']>
>;

function countOccurrences(text: string, marker: string): number {
  if (!marker) return 0;
  return text.split(marker).length - 1;
}

function joinSnapshotData(response: TerminalReconnectResponse, ptyId: string): string {
  return (
    response.sessions
      .find((session) => session.sessionId === ptyId)
      ?.events.filter((event) => event.kind === 'data')
      .map((event) => event.data)
      .join('') ?? ''
  );
}

function posixOctal(value: string): string {
  return Buffer.from(value, 'utf8')
    .toString('hex')
    .match(/../g)!
    .map((byte) => `\\${Number.parseInt(byte, 16).toString(8).padStart(3, '0')}`)
    .join('');
}

function shellLiteral(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function powershellLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function encodedPrint(marker: string): string {
  if (process.platform === 'win32') {
    return `[Console]::Write([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(marker, 'utf8').toString('base64')}')))`;
  }
  return `printf '${posixOctal(marker)}'`;
}

function gatedMarkerCommand(
  markerA: string,
  markerB: string,
  releaseFile: string,
  pidFile: string
): string {
  if (process.platform === 'win32') {
    return `${[
      `[IO.File]::WriteAllText(${powershellLiteral(pidFile)}, [string]$PID)`,
      encodedPrint(markerA),
      `while (-not (Test-Path -LiteralPath ${powershellLiteral(releaseFile)})) { Start-Sleep -Milliseconds 50 }`,
      encodedPrint(markerB),
    ].join('; ')}\r`;
  }
  return `printf '%s' "$$" > ${shellLiteral(pidFile)}; ${encodedPrint(markerA)}; while [ ! -f ${shellLiteral(releaseFile)} ]; do sleep 0.05; done; ${encodedPrint(markerB)}\n`;
}

function markerCommand(marker: string): string {
  return `${encodedPrint(marker)}${process.platform === 'win32' ? ';\r' : '\n'}`;
}

async function waitForElectronApi(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(
    () => typeof (window as Window & { electronAPI?: unknown }).electronAPI === 'object'
  );
}

async function openThreadWindow(
  app: ElectronApplication,
  mainPage: Page,
  taskSessionId: string,
  expectedTitle: string,
  rendererErrors?: string[]
): Promise<Page> {
  const opened = app.waitForEvent('window');
  const result = await mainPage.evaluate(async (sessionId) => {
    const api = (window as ElectronTestWindow).electronAPI;
    return api.openThreadWindow?.(sessionId);
  }, taskSessionId);
  expect(result).toEqual({ ok: true });

  const page = await opened;
  if (rendererErrors) {
    page.on('console', (message) => {
      if (message.type() === 'error') {
        rendererErrors.push(`[console] ${taskSessionId}: ${message.text()}`);
      }
    });
    page.on('pageerror', (error) => {
      rendererErrors.push(`[pageerror] ${taskSessionId}: ${error.message}`);
    });
  }
  await waitForElectronApi(page);
  await page.waitForFunction(
    (sessionId) => new URL(window.location.href).searchParams.get('sessionId') === sessionId,
    taskSessionId
  );
  await expect(page.locator('[data-shell-header-title]')).toContainText(expectedTitle);
  return page;
}

async function closeThreadWindow(page: Page): Promise<void> {
  await page.close();
  await expect.poll(() => page.isClosed()).toBe(true);
}

async function getThreadWindowWebContentsId(
  app: ElectronApplication,
  taskSessionId: string
): Promise<number> {
  const id = await app.evaluate(({ BrowserWindow }, sessionId) => {
    return BrowserWindow.getAllWindows().find((window) => {
      const url = new URL(window.webContents.getURL());
      return url.searchParams.get('sessionId') === sessionId;
    })?.webContents.id;
  }, taskSessionId);
  expect(id).toBeGreaterThan(0);
  return id!;
}

async function closeNativeThreadWindow(
  app: ElectronApplication,
  page: Page,
  taskSessionId: string
): Promise<number> {
  const id = await app.evaluate(({ BrowserWindow }, sessionId) => {
    const target = BrowserWindow.getAllWindows().find((window) => {
      const url = new URL(window.webContents.getURL());
      return url.searchParams.get('sessionId') === sessionId;
    });
    if (!target) return undefined;
    const webContentsId = target.webContents.id;
    target.close();
    return webContentsId;
  }, taskSessionId);
  expect(id).toBeGreaterThan(0);
  await expect.poll(() => page.isClosed()).toBe(true);
  return id!;
}

async function openTerminalTab(page: Page) {
  const toggle = page.locator('[data-shell-toggle-right-panel]');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  const workspace = page.locator('[data-oria-core-desktop-workspace]');
  await expect(workspace).toBeVisible();
  const tab = page.locator('[data-oria-core-workspace-tab="terminal"]');
  if (await tab.isVisible()) {
    await tab.click();
  } else {
    const action = page.locator('[data-oria-core-new-tab-action="terminal"]');
    if (!(await action.isVisible()))
      await page.locator('[data-oria-core-workspace-add-tab]').click();
    await action.click();
  }
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

async function openTerminal(page: Page, create = false): Promise<string> {
  await openTerminalTab(page);
  if (create) await page.locator('[data-oria-core-new-terminal]').click();
  const view = page.locator('[data-terminal-view]:not([data-terminal-loading])');
  await expect(view.locator('.xterm-helper-textarea')).toBeAttached();
  const ptyId = await view.getAttribute('data-terminal-view');
  expect(ptyId).toBeTruthy();
  return ptyId!;
}

async function reconnect(page: Page, taskSessionId: string): Promise<TerminalReconnectResponse> {
  return page.evaluate(async (sessionId) => {
    const terminal = (window as ElectronTestWindow).electronAPI.terminal;
    if (!terminal) throw new Error('Terminal API unavailable.');
    return terminal.reconnect({ taskSessionId: sessionId });
  }, taskSessionId);
}

async function terminalWrite(page: Page, ptyId: string, data: string) {
  return page.evaluate(
    async ({ sessionId, input }) => {
      const terminal = (window as ElectronTestWindow).electronAPI.terminal;
      if (!terminal) throw new Error('Terminal API unavailable.');
      return terminal.write(sessionId, input);
    },
    { sessionId: ptyId, input: data }
  );
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

test.describe.configure({ mode: 'serial' });

test('reconnects a live PTY in-process and restores only an interrupted tombstone after app restart', async () => {
  test.setTimeout(120_000);

  const userDataDir = await mkdtemp(join(tmpdir(), 'new-cc-terminal-reconnect-profile-'));
  const workspaceRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'new-cc-terminal-reconnect-workspace-'))
  );
  const releaseFile = join(workspaceRoot, '.release-terminal-marker');
  const shellPidFile = join(workspaceRoot, '.terminal-shell-pid');
  const suffix = Date.now().toString(36);
  const statePath = join(userDataDir, 'gateway-state.json');
  await writeFile(statePath, '{}');
  const env = { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore', NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath };
  const taskATitle = `Terminal reconnect A ${suffix}`;
  const taskBTitle = `Terminal reconnect B ${suffix}`;
  const markerA = `A-${suffix}-terminal`;
  const markerB = `B-${suffix}-terminal`;
  const markerC = `C-${suffix}-terminal`;
  const markerD = `D-${suffix}-terminal`;
  let firstCleanup: (() => Promise<void>) | undefined;
  let secondCleanup: (() => Promise<void>) | undefined;
  const rendererErrors: string[] = [];

  try {
    const first = await launchInitializedApp({ userDataDir, env });
    firstCleanup = first.cleanup;
    const [taskA, taskB] = await first.page.evaluate(
      async ({ cwd, titles }) => {
        const api = window.electronAPI.oriaCore;
        const project = await api.upsertProjectPath({ path: cwd, profile: null });

        for (const title of titles) {
          const { sessionId } = await api.createSession({
            workspaceKind: 'project',
            projectId: project.id,
            cwd,
            title,
          });
          await api.submitPrompt({ sessionId, text: 'persist fixture' });
          await api.closeSession(sessionId);
        }
        // A closed gateway turn is reopened by its durable history ID.
        const history = await api.listSessions();
        return titles.map((title) => {
          const session = history.find((row) => row.title === title);
          if (!session) throw new Error('Missing terminal history fixture');
          return session.sessionId;
        });
      },
      { cwd: workspaceRoot, titles: [taskATitle, taskBTitle] }
    );
    expect(taskA).not.toBe(taskB);

    let taskAPage = await openThreadWindow(
      first.app,
      first.page,
      taskA,
      taskATitle,
      rendererErrors
    );
    const ptyId = await openTerminal(taskAPage, true);
    const mainPid = await first.app.evaluate(() => process.pid);
    expect(mainPid).toBeGreaterThan(0);
    const createdSnapshot = await reconnect(taskAPage, taskA);
    expect(createdSnapshot.sessions.find((session) => session.sessionId === ptyId)?.cwd).toBe(
      workspaceRoot
    );
    await expect(taskAPage.locator('.xterm-rows')).toBeVisible();

    const gatedWrite = await terminalWrite(
      taskAPage,
      ptyId,
      gatedMarkerCommand(markerA, markerB, releaseFile, shellPidFile)
    );
    expect(gatedWrite).toEqual({ ok: true });
    await expect
      .poll(async () =>
        countOccurrences(joinSnapshotData(await reconnect(taskAPage, taskA), ptyId), markerA)
      )
      .toBe(1);
    const oldShellPid = Number.parseInt(await readFile(shellPidFile, 'utf8'), 10);
    expect(oldShellPid).toBeGreaterThan(0);
    expect(isProcessAlive(oldShellPid)).toBe(true);

    await taskAPage.reload();
    await waitForElectronApi(taskAPage);
    expect(await first.app.evaluate(() => process.pid)).toBe(mainPid);
    expect(await openTerminal(taskAPage)).toBe(ptyId);
    await expect(taskAPage.locator('[data-shell-header-title]')).toContainText(taskATitle);
    await expect(taskAPage.getByText(/not authorized for Oria Core session/)).toHaveCount(0);

    await reconnect(taskAPage, taskA);
    await writeFile(releaseFile, 'release', 'utf8');
    await expect
      .poll(async () => {
        const data = joinSnapshotData(await reconnect(taskAPage, taskA), ptyId);
        return {
          markerA: countOccurrences(data, markerA),
          markerB: countOccurrences(data, markerB),
        };
      })
      .toEqual({ markerA: 1, markerB: 1 });
    await expect(taskAPage.locator('.xterm-rows')).toContainText(markerA);
    await expect(taskAPage.locator('.xterm-rows')).toContainText(markerB);

    expect(await terminalWrite(taskAPage, ptyId, markerCommand(markerC))).toEqual({ ok: true });
    await expect
      .poll(async () =>
        countOccurrences(joinSnapshotData(await reconnect(taskAPage, taskA), ptyId), markerC)
      )
      .toBe(1);
    await expect(taskAPage.locator('.xterm-rows')).toContainText(markerC);

    const oldWebContentsId = await closeNativeThreadWindow(first.app, taskAPage, taskA);
    taskAPage = await openThreadWindow(first.app, first.page, taskA, taskATitle, rendererErrors);
    expect(await getThreadWindowWebContentsId(first.app, taskA)).not.toBe(oldWebContentsId);
    expect(await first.app.evaluate(() => process.pid)).toBe(mainPid);
    expect(await openTerminal(taskAPage)).toBe(ptyId);
    await expect(taskAPage.locator('[data-shell-header-title]')).toContainText(taskATitle);
    await expect(taskAPage.getByText(/not authorized for Oria Core session/)).toHaveCount(0);
    const reopenedData = joinSnapshotData(await reconnect(taskAPage, taskA), ptyId);
    expect(countOccurrences(reopenedData, markerA)).toBe(1);
    expect(countOccurrences(reopenedData, markerB)).toBe(1);
    expect(countOccurrences(reopenedData, markerC)).toBe(1);
    await expect(taskAPage.locator('.xterm-rows')).toContainText(markerA);
    await expect(taskAPage.locator('.xterm-rows')).toContainText(markerB);
    await expect(taskAPage.locator('.xterm-rows')).toContainText(markerC);

    const taskBPage = await openThreadWindow(
      first.app,
      first.page,
      taskB,
      taskBTitle,
      rendererErrors
    );
    const unauthorizedReconnect = await taskBPage.evaluate(async (sessionId) => {
      const terminal = (window as ElectronTestWindow).electronAPI.terminal;
      if (!terminal) throw new Error('Terminal API unavailable.');
      try {
        await terminal.reconnect({ taskSessionId: sessionId });
        return { rejected: false, error: '' };
      } catch (error) {
        return { rejected: true, error: error instanceof Error ? error.message : String(error) };
      }
    }, taskA);
    expect(unauthorizedReconnect.rejected).toBe(true);
    expect(unauthorizedReconnect.error).toMatch(/not authorized|unauthorized/i);

    const taskBWrite = await terminalWrite(taskBPage, ptyId, markerCommand('blocked'));
    expect(taskBWrite.ok).toBe(false);
    expect(taskBWrite.error).toMatch(/not attached|authoriz/i);
    expect(await reconnect(taskBPage, taskB)).toEqual({ sessions: [] });
    await closeThreadWindow(taskBPage);

    const firstProcess = first.app.process();
    await first.cleanup();
    await expect
      .poll(() => firstProcess.exitCode !== null || firstProcess.signalCode !== null)
      .toBe(true);
    await expect.poll(() => isProcessAlive(oldShellPid), { timeout: 10_000 }).toBe(false);
    firstCleanup = undefined;

    const second = await launchInitializedApp({ userDataDir, env });
    secondCleanup = second.cleanup;
    expect(await second.app.evaluate(() => process.pid)).not.toBe(mainPid);
    const relaunchedTaskAPage = await openThreadWindow(
      second.app,
      second.page,
      taskA,
      taskATitle,
      rendererErrors
    );
    const interrupted = await reconnect(relaunchedTaskAPage, taskA);
    expect(interrupted.sessions).toHaveLength(1);
    expect(interrupted.sessions[0]).toMatchObject({
      sessionId: ptyId,
      taskSessionId: taskA,
      status: 'exited',
      cwd: workspaceRoot,
    });
    const interruptionData = joinSnapshotData(interrupted, ptyId);
    expect(interruptionData).toMatch(/interrupted.*restart|restart.*interrupted/i);
    expect(interruptionData).not.toContain(markerA);
    expect(interruptionData).not.toContain(markerB);
    expect(interruptionData).not.toContain(markerC);
    const staleWrite = await terminalWrite(relaunchedTaskAPage, ptyId, markerCommand('stale'));
    expect(staleWrite).toEqual({ ok: false, error: 'Terminal session not found.' });
    await openTerminalTab(relaunchedTaskAPage);
    await relaunchedTaskAPage.locator('[data-terminal-action="restart"]').click();
    const restartedTerminalView = relaunchedTaskAPage.locator(
      '[data-terminal-view]:not([data-terminal-loading])'
    );
    await expect(restartedTerminalView).toBeVisible();
    await expect
      .poll(async () => {
        const snapshot = await reconnect(relaunchedTaskAPage, taskA);
        return snapshot.sessions.filter((session) => session.status === 'running').length;
      })
      .toBe(1);
    const restartedPtyId = (await reconnect(relaunchedTaskAPage, taskA)).sessions.find(
      (session) => session.status === 'running'
    )?.sessionId;
    expect(restartedPtyId).toBeTruthy();
    expect(restartedPtyId).not.toBe(ptyId);
    await expect(restartedTerminalView).toHaveAttribute('data-terminal-view', restartedPtyId!);
    expect(
      await terminalWrite(relaunchedTaskAPage, restartedPtyId!, markerCommand(markerD))
    ).toEqual({
      ok: true,
    });
    await expect
      .poll(async () =>
        countOccurrences(
          joinSnapshotData(await reconnect(relaunchedTaskAPage, taskA), restartedPtyId!),
          markerD
        )
      )
      .toBe(1);
    await expect(relaunchedTaskAPage.locator('.xterm-rows')).toContainText(markerD);

    const relaunchedTaskBPage = await openThreadWindow(
      second.app,
      second.page,
      taskB,
      taskBTitle,
      rendererErrors
    );
    expect(await reconnect(relaunchedTaskBPage, taskB)).toEqual({ sessions: [] });
    const taskBRestartWrite = await terminalWrite(
      relaunchedTaskBPage,
      restartedPtyId!,
      markerCommand('blocked-after-restart')
    );
    expect(taskBRestartWrite.ok).toBe(false);
    expect(taskBRestartWrite.error).toMatch(/not attached|authoriz/i);
    await closeThreadWindow(relaunchedTaskBPage);
    expect(rendererErrors).toEqual([]);
  } finally {
    await secondCleanup?.();
    await firstCleanup?.();
    await rm(userDataDir, { recursive: true, force: true });
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
