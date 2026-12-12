import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ElectronApplication } from 'playwright';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { launchInitializedApp } from './electron-launch';

/** Pin the content size through Electron so display-scaling hosts cannot
    inflate the CSS viewport (innerWidth/innerHeight) past the requested size. */
async function setElectronViewport(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number
) {
  await app.evaluate(
    ({ BrowserWindow }, requested) => {
      const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
      if (!window) throw new Error('Renderer window is unavailable');
      window.setMinimumSize(0, 0);
      window.setContentSize(requested.width, requested.height, false);
      window.webContents.setZoomFactor(1);
    },
    { width, height }
  );
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
}

interface FixtureQueueItem {
  queue_item_id: string;
  text: string;
  status: 'queued' | 'dispatching' | 'consumed';
  dispatch_token: string | null;
  turn_id: string | null;
  terminal_status?: string | null;
}

interface FixtureQueueController {
  profile: string | null;
  stored_session_id: string;
  state: 'active' | 'paused-by-stop' | 'paused-by-error';
  pause_reason: string | null;
  revision: number;
  items: FixtureQueueItem[];
}

interface FixtureState {
  processStarts: number;
  crashRequests: number;
  recoveryPending: boolean;
  sessions: Array<{
    session_id: string;
    stored_session_id?: string;
    profile: string | null;
  }>;
  queueControllers: FixtureQueueController[];
  idempotencyLedgers: Array<{
    profile: string | null;
    stored_session_id: string;
    idempotency_key: string;
    original_text: string;
    queue_item_id: string;
  }>;
  rpcCalls: Array<{ sequence: number; method: string; params: Record<string, unknown> }>;
  turnStarts: Array<{
    sequence: number;
    source: string;
    profile: string | null;
    storedSessionId: string;
    queueItemId: string | null;
    dispatchToken: string | null;
    turnId: string;
    text: string;
  }>;
  reconciliations: Array<{ storedSessionId: string; verdict: string }>;
  staleTokenRejections: Array<{
    code: number;
    kind: string;
    message: string;
    storedSessionId: string;
  }>;
}

const queuePanel = (page: Page) => page.locator('[data-oria-core-turn-queue-panel]');
const threadRow = (page: Page, title: string) =>
  page.locator('[data-sidebar-thread-row]').filter({
    has: page.getByText(title, { exact: true }),
  });
const queueRow = (page: Page, text: string) =>
  queuePanel(page).getByRole('listitem').filter({ hasText: text });

async function selectThread(page: Page, title: string): Promise<Locator> {
  const row = threadRow(page, title);
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(page.locator('[data-shell-header-title]')).toContainText(title);
  return row;
}

async function readState(statePath: string): Promise<FixtureState> {
  return JSON.parse(await readFile(statePath, 'utf8')) as FixtureState;
}

function controller(state: FixtureState, storedSessionId: string): FixtureQueueController {
  const match = state.queueControllers.find(
    (candidate) => candidate.stored_session_id === storedSessionId
  );
  if (!match) throw new Error(`Missing fixture queue controller for ${storedSessionId}`);
  return match;
}

function rpcCount(state: FixtureState, method: string): number {
  return state.rpcCalls.filter((call) => call.method === method).length;
}

async function enqueueVisible(page: Page, text: string): Promise<void> {
  const composer = page.locator('[data-composer-input]');
  await composer.fill(text);
  await composer.press('Enter');
  await expect(queueRow(page, text)).toBeVisible();
  await expect(composer).toHaveValue('');
  await expect(composer).toBeFocused();
}

function watchPageErrors(page: Page, errors: string[]): void {
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`renderer console: ${message.text()}`);
  });
}

// Playwright's trace transform requires object destructuring for the fixture argument.
// eslint-disable-next-line no-empty-pattern
test('visibly preserves Hermes queue authority across turn controls, windows and recovery', async ({}) => {
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'new-cc-turn-queue-'));
  const workspace = path.join(fixtureRoot, 'workspace');
  const userDataDir = path.join(fixtureRoot, 'user-data');
  const statePath = path.join(fixtureRoot, 'gateway-state.json');
  const fixtureProfile = 'queue-profile';
  await mkdir(workspace, { recursive: true });
  await mkdir(userDataDir, { recursive: true });

  const env = {
    NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
    NEW_CC_E2E_ORIA_CORE_MODE: 'turn-queue',
    NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    NEW_CC_E2E_ORIA_CORE_PROJECT_REPO_ROOT: workspace,
    NEW_CC_E2E_ORIA_CORE_PROJECT_PROFILE: fixtureProfile,
  };
  const pageErrors: string[] = [];
  let launched = await launchInitializedApp({ userDataDir, env });
  watchPageErrors(launched.page, pageErrors);

  try {
    let { page } = launched;
    const composer = page.locator('[data-composer-input]');

    await test.step('0. inactive sidebar queue hydrates without activation or dispatch', async () => {
      const cold = threadRow(page, 'Cold queue hydration');
      await expect(cold).toHaveCount(1);
      await expect(cold.locator('[data-sidebar-turn-queue-count]')).toHaveAttribute(
        'data-sidebar-turn-queue-count',
        '2'
      );
      await expect(cold.locator('[data-sidebar-turn-queue-count]')).toHaveAttribute(
        'data-sidebar-turn-queue-paused',
        'true'
      );

      const hydrated = await readState(statePath);
      const durableLists = hydrated.rpcCalls.filter(
        (call) =>
          call.method === 'session.queue.list' &&
          call.params.stored_session_id === 'fixture-cold-sidebar'
      );
      expect(durableLists.length).toBeGreaterThan(0);
      expect(durableLists.every((call) => (call.params.profile ?? 'default') === 'default')).toBe(
        true
      );
      expect(
        hydrated.rpcCalls.filter(
          (call) =>
            call.method === 'session.queue.list' &&
            call.params.session_id === 'fixture-cold-sidebar'
        )
      ).toHaveLength(0);
      expect(
        hydrated.rpcCalls.filter(
          (call) =>
            ['session.resume', 'prompt.submit', 'session.queue.send_now'].includes(call.method) &&
            (call.params.session_id === 'fixture-cold-sidebar' ||
              call.params.stored_session_id === 'fixture-cold-sidebar')
        )
      ).toHaveLength(0);
      expect(
        hydrated.turnStarts.filter((start) => start.storedSessionId === 'fixture-cold-sidebar')
      ).toHaveLength(0);
      expect(controller(hydrated, 'fixture-cold-sidebar').items).toEqual([
        expect.objectContaining({ status: 'queued', dispatch_token: null, turn_id: null }),
        expect.objectContaining({ status: 'queued', dispatch_token: null, turn_id: null }),
      ]);
    });

    await test.step('1. running Enter visibly queues without steering', async () => {
      await selectThread(page, 'Fixture conversation');
      await composer.fill('hold current interrupt');
      await composer.press('Enter');
      await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();

      const before = await readState(statePath);
      await enqueueVisible(page, 'First queued follow-up');
      await expect(queuePanel(page)).toHaveAttribute('data-oria-core-turn-queue-state', 'active');
      const after = await readState(statePath);
      expect(rpcCount(after, 'session.queue.enqueue')).toBe(
        rpcCount(before, 'session.queue.enqueue') + 1
      );
      expect(rpcCount(after, 'session.steer')).toBe(rpcCount(before, 'session.steer'));
    });

    await test.step('2. Meta+Enter steers exactly once without adding a queue item', async () => {
      const before = await readState(statePath);
      const itemCount = controller(before, 'fixture-stored-root').items.length;
      await composer.fill('Accepted steer');
      await composer.press('Meta+Enter');
      await expect(composer).toHaveValue('');
      await expect
        .poll(async () => rpcCount(await readState(statePath), 'session.steer'))
        .toBe(rpcCount(before, 'session.steer') + 1);
      const after = await readState(statePath);
      expect(controller(after, 'fixture-stored-root').items).toHaveLength(itemCount);
    });

    await test.step('3. rejected Steer keeps the draft and shows the rejection', async () => {
      const text = '[reject-steer] keep this draft';
      const before = await readState(statePath);
      await composer.fill(text);
      await composer.press('Meta+Enter');
      await expect(composer).toHaveValue(text);
      await expect(page.locator('[data-oria-shell-error]')).toContainText('Fixture rejected steer');
      await expect
        .poll(async () => rpcCount(await readState(statePath), 'session.steer'))
        .toBe(rpcCount(before, 'session.steer') + 1);
    });

    await test.step('4. edit, reorder and remove remain distinct across renderer reload', async () => {
      await composer.fill('');
      await enqueueVisible(page, 'Second queued [hold]');
      await enqueueVisible(page, 'Removed queued turn');
      await queueRow(page, 'Second queued [hold]')
        .getByRole('button', { name: /^(Edit message|编辑消息)$/ })
        .click();
      const edit = page.getByRole('textbox', {
        name: /^(Edit queued turn text|编辑排队消息内容)$/,
      });
      await edit.fill('Edited dispatch [hold]');
      await edit.press('Enter');
      await expect(queueRow(page, 'Edited dispatch [hold]')).toBeVisible();
      await queueRow(page, 'Edited dispatch [hold]')
        .getByRole('button', { name: /^(Move queued turn up|上移排队消息)$/ })
        .click();
      await queueRow(page, 'Removed queued turn')
        .getByRole('button', { name: /^(Delete queued message|删除排队的消息)$/ })
        .click();
      await expect(queuePanel(page).getByRole('listitem')).toHaveCount(2);
      await expect(queuePanel(page).getByRole('listitem').nth(0)).toContainText(
        'Edited dispatch [hold]'
      );
      await expect(queuePanel(page).getByRole('listitem').nth(1)).toContainText(
        'First queued follow-up'
      );
      const afterMutations = await readState(statePath);
      const removedLedger = afterMutations.idempotencyLedgers.find(
        (entry) => entry.original_text === 'Removed queued turn'
      );
      const editedLedger = afterMutations.idempotencyLedgers.find(
        (entry) => entry.original_text === 'Second queued [hold]'
      );
      expect(removedLedger).toBeDefined();
      expect(editedLedger).toBeDefined();
      expect(controller(afterMutations, 'fixture-stored-root').items).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ queue_item_id: removedLedger!.queue_item_id }),
        ])
      );
      expect(
        controller(afterMutations, 'fixture-stored-root').items.find(
          (item) => item.queue_item_id === editedLedger!.queue_item_id
        )?.text
      ).toBe('Edited dispatch [hold]');

      await page.reload();
      await selectThread(page, 'Fixture conversation');
      await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
      await expect(queuePanel(page).getByRole('listitem')).toHaveCount(2);
      await expect(queuePanel(page).getByRole('listitem').nth(0)).toContainText(
        'Edited dispatch [hold]'
      );
      await expect(queuePanel(page).getByRole('listitem').nth(1)).toContainText(
        'First queued follow-up'
      );
    });

    await test.step('5. Stop pauses and preserves both queued rows without dispatch', async () => {
      const starts = (await readState(statePath)).turnStarts.length;
      await page.locator('[data-composer-action="stop"]').click();
      await expect(queuePanel(page)).toHaveAttribute(
        'data-oria-core-turn-queue-state',
        'paused-by-stop'
      );
      await expect(queuePanel(page).getByRole('listitem')).toHaveCount(2);
      const root = threadRow(page, 'Fixture conversation');
      await expect(root.locator('[data-sidebar-turn-queue-count]')).toHaveAttribute(
        'data-sidebar-turn-queue-count',
        '2'
      );
      await expect(root.locator('[data-sidebar-turn-queue-count]')).toHaveAttribute(
        'data-sidebar-turn-queue-paused',
        'true'
      );
      const paused = await readState(statePath);
      expect(paused.turnStarts).toHaveLength(starts);
      expect(controller(paused, 'fixture-stored-root').pause_reason).toBe('interrupted');
    });

    await test.step('6. send-now starts only the chosen row and leaves the head paused', async () => {
      const before = await readState(statePath);
      await queueRow(page, 'First queued follow-up')
        .getByRole('button', { name: /^(Send queued turn now|立即发送排队消息)$/ })
        .click();
      await expect(queueRow(page, 'First queued follow-up')).toHaveCount(0);
      await expect(queuePanel(page)).toHaveAttribute(
        'data-oria-core-turn-queue-state',
        'paused-by-stop'
      );
      await expect(queuePanel(page).getByRole('listitem')).toHaveCount(1);
      await expect(queuePanel(page)).toContainText('Edited dispatch [hold]');
      await expect
        .poll(async () => (await readState(statePath)).turnStarts.length)
        .toBe(before.turnStarts.length + 1);
      const after = await readState(statePath);
      expect(after.turnStarts.at(-1)).toMatchObject({
        source: 'queue-send-now',
        text: 'First queued follow-up',
      });
      const consumedLedger = after.idempotencyLedgers.find(
        (entry) => entry.original_text === 'First queued follow-up'
      );
      expect(consumedLedger).toBeDefined();
      expect(controller(after, 'fixture-stored-root').items).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ queue_item_id: consumedLedger!.queue_item_id }),
        ])
      );
    });

    await test.step('7. Continue queue activates and dispatches the current head', async () => {
      await page.getByRole('button', { name: /^(Resume|继续)$/ }).click();
      const head = queueRow(page, 'Edited dispatch [hold]');
      await expect(head).toHaveAttribute('data-oria-core-turn-queue-item-status', 'dispatching');
      await expect(queuePanel(page)).toHaveAttribute('data-oria-core-turn-queue-state', 'active');
      await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
      await expect
        .poll(async () => (await readState(statePath)).turnStarts.at(-1)?.text)
        .toBe('Edited dispatch [hold]');
    });

    await test.step('8. a stale second window refreshes from the CAS winner', async () => {
      await enqueueVisible(page, 'Conflict candidate');
      const newWindow = launched.app.waitForEvent('window');
      await threadRow(page, 'Fixture conversation').click({ button: 'right' });
      await page.getByRole('menuitem', { name: /^(Open with|Open in|打开方式)$/ }).hover();
      await page.getByRole('menuitem', { name: /^(Open in new window|在新窗口中打开)$/ }).click();
      const secondPage = await newWindow;
      watchPageErrors(secondPage, pageErrors);
      await secondPage.waitForLoadState('domcontentloaded');
      await expect(queueRow(secondPage, 'Conflict candidate')).toBeVisible();

      await queueRow(page, 'Conflict candidate')
        .getByRole('button', { name: /^(Edit message|编辑消息)$/ })
        .click();
      const edit = page.getByRole('textbox', {
        name: /^(Edit queued turn text|编辑排队消息内容)$/,
      });
      await edit.fill('Conflict winner [conflict-winner]');
      await edit.press('Enter');
      await expect(queueRow(page, 'Conflict winner [conflict-winner]')).toBeVisible();

      await queueRow(secondPage, 'Conflict candidate')
        .getByRole('button', { name: /^(Delete queued message|删除排队的消息)$/ })
        .click();
      await expect(secondPage.locator('[data-oria-shell-error]')).toContainText(
        'turn queue revision conflict'
      );
      await expect(queueRow(secondPage, 'Conflict winner [conflict-winner]')).toBeVisible();
      await expect(queueRow(secondPage, 'Conflict candidate')).toHaveCount(0);
      await secondPage.close();
    });

    await test.step('9. renderer reload during dispatch keeps the queue live', async () => {
      await page.reload();
      await selectThread(page, 'Fixture conversation');
      await expect(queueRow(page, 'Edited dispatch [hold]')).toHaveAttribute(
        'data-oria-core-turn-queue-item-status',
        'dispatching'
      );
      await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
      await enqueueVisible(page, 'Reload follow-up');
      await page.locator('[data-composer-action="stop"]').click();
      await expect(queuePanel(page)).toHaveAttribute(
        'data-oria-core-turn-queue-state',
        'paused-by-stop'
      );
      await expect(queueRow(page, 'Edited dispatch [hold]')).toHaveCount(0);
      await expect(queuePanel(page).getByRole('listitem')).toHaveCount(2);
    });

    await test.step('10. Gateway relaunch reconciles all dispatch phases without duplicates', async () => {
      const sessionId = await page
        .locator('[data-oria-core-chat-shell]')
        .getAttribute('data-oria-core-active-session-id');
      if (!sessionId) throw new Error('Active Hermes session is unavailable for crash recovery');
      await page.evaluate(async (activeSessionId) => {
        await window.electronAPI.oriaCore.submitPrompt({
          sessionId: activeSessionId,
          text: '[turn-queue] crash-recovery',
        });
      }, sessionId);
      await expect.poll(async () => (await readState(statePath)).crashRequests).toBe(1);
      const recoveryStarts = (await readState(statePath)).turnStarts.filter((start) =>
        start.source.startsWith('recovery-')
      ).length;

      await launched.cleanup();
      launched = await launchInitializedApp({ userDataDir, env });
      page = launched.page;
      watchPageErrors(page, pageErrors);

      await selectThread(page, 'Recovery prepared');
      await expect(queueRow(page, 'Prepared recovery turn')).toHaveAttribute(
        'data-oria-core-turn-queue-item-status',
        'queued'
      );
      await selectThread(page, 'Recovery proven');
      await expect(queuePanel(page)).toHaveCount(0);
      await selectThread(page, 'Recovery uncertain');
      await expect(queuePanel(page)).toHaveAttribute(
        'data-oria-core-turn-queue-state',
        'paused-by-error'
      );
      await expect(queuePanel(page)).toContainText('uncertain-dispatch');
      await expect(queueRow(page, 'Uncertain recovery turn')).toHaveAttribute(
        'data-oria-core-turn-queue-item-status',
        'dispatching'
      );

      const recovered = await readState(statePath);
      expect(recovered.processStarts).toBe(2);
      expect(recovered.reconciliations).toEqual([
        { storedSessionId: 'fixture-recovery-prepared', verdict: 'not-started' },
        { storedSessionId: 'fixture-recovery-proven', verdict: 'turn-exists' },
        { storedSessionId: 'fixture-recovery-uncertain', verdict: 'uncertain' },
      ]);
      expect(
        recovered.turnStarts.filter((start) => start.source.startsWith('recovery-'))
      ).toHaveLength(recoveryStarts);
      expect(recovered.staleTokenRejections).toEqual([
        expect.objectContaining({
          code: 4402,
          kind: 'turn_queue_rejected',
          message: 'stale dispatch token',
          storedSessionId: 'fixture-recovery-uncertain',
        }),
      ]);
      expect(controller(recovered, 'fixture-recovery-prepared').items[0]).toMatchObject({
        status: 'queued',
        dispatch_token: 'fixture-recovery-token-prepared',
        turn_id: 'fixture-recovery-turn-prepared',
        terminal_status: 'not-started',
      });
      expect(recovered.idempotencyLedgers.map((entry) => entry.original_text)).toEqual(
        expect.arrayContaining([
          'First queued follow-up',
          'Second queued [hold]',
          'Removed queued turn',
        ])
      );
    });

    await test.step('11. launch and named-profile owners with one raw ID remain isolated', async () => {
      const root = threadRow(page, 'Fixture conversation');
      await expect(root.locator('[data-sidebar-turn-queue-count]')).toHaveAttribute(
        'data-sidebar-turn-queue-count',
        '2'
      );
      await expect(root.locator('[data-sidebar-turn-queue-count]')).toHaveAttribute(
        'data-sidebar-turn-queue-paused',
        'true'
      );
      // Inactive named Profile sessions are intentionally absent from the
      // workbench. Open this project conversation using its public deep link,
      // keeping the colliding raw Gateway IDs and both workspace owners intact.
      await expect(threadRow(page, 'Named profile conversation')).toHaveCount(0);
      const target = await page.evaluate(
        async (profile) =>
          (await window.electronAPI.oriaCore.listSessions({ profile })).find(
            (session) => session.storedSessionId === 'fixture-stored-named'
          ),
        fixtureProfile
      );
      expect(target).toMatchObject({ profile: fixtureProfile, workspaceKind: 'project' });
      const link = new URL(page.url());
      link.searchParams.set('sessionId', target!.sessionId);
      await page.goto(link.toString());
      await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
        'data-oria-core-active-session-id',
        target!.sessionId
      );
      await expect(page.locator('[data-shell-header-title]')).toContainText(
        'Named profile conversation'
      );
      const named = threadRow(page, 'Named profile conversation');
      await expect(named).toHaveCount(1);
      await expect(named.locator('[data-sidebar-turn-queue-count]')).toHaveCount(0);
      await expect(queuePanel(page)).toHaveCount(0);
      const state = await readState(statePath);
      const launchSession = state.sessions.find(
        (session) => session.stored_session_id === 'fixture-stored-root'
      );
      const namedSession = state.sessions.find(
        (session) => session.stored_session_id === 'fixture-stored-named'
      );
      expect(launchSession?.session_id).toBe('fixture-shared-public');
      expect(namedSession?.session_id).toBe('fixture-shared-public');
      expect(launchSession?.stored_session_id).not.toBe(namedSession?.stored_session_id);
      const sameStoredControllers = state.queueControllers.filter(
        (candidate) => candidate.stored_session_id === 'fixture-shared-stored-pressure'
      );
      expect(sameStoredControllers).toEqual([
        expect.objectContaining({
          profile: null,
          items: [expect.objectContaining({ text: 'Launch shared-stored sentinel' })],
        }),
        expect.objectContaining({
          profile: fixtureProfile,
          items: [expect.objectContaining({ text: 'Named shared-stored sentinel' })],
        }),
      ]);

      const namedComposer = page.locator('[data-composer-input]');
      await namedComposer.fill('named hold interrupt');
      await namedComposer.press('Enter');
      await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
      await enqueueVisible(page, '[hold] Named queued turn');
      await page.locator('[data-composer-action="stop"]').click();
      await expect(named.locator('[data-sidebar-turn-queue-count]')).toHaveAttribute(
        'data-sidebar-turn-queue-count',
        '1'
      );
      await expect(root.locator('[data-sidebar-turn-queue-count]')).toHaveAttribute(
        'data-sidebar-turn-queue-count',
        '2'
      );

      await expect(queuePanel(page)).toHaveAttribute(
        'data-oria-core-turn-queue-state',
        'paused-by-stop'
      );
      await expect(page.locator('[data-composer-action="stop"]')).toHaveCount(0);
      await selectThread(page, 'Fixture conversation');
      await expect(queuePanel(page).getByRole('listitem')).toHaveCount(2);
      await expect(queuePanel(page)).toContainText('Conflict winner [conflict-winner]');
      await expect(queuePanel(page)).toContainText('Reload follow-up');
      await expect(queuePanel(page)).not.toContainText('[hold] Named queued turn');
    });

    await test.step('12. keyboard, focus, labels and compact layout stay operable', async () => {
      await page.keyboard.press('ControlOrMeta+[');
      await expect(page.locator('[data-shell-header-title]')).toContainText(
        'Named profile conversation'
      );
      await page.getByRole('button', { name: /^(Resume|继续)$/ }).click();
      await expect(queueRow(page, '[hold] Named queued turn')).toHaveAttribute(
        'data-oria-core-turn-queue-item-status',
        'dispatching'
      );
      const namedComposer = page.locator('[data-composer-input]');
      const beforeKeys = await readState(statePath);
      await namedComposer.fill('line one');
      await namedComposer.press('Shift+Enter');
      await namedComposer.type('line two');
      await expect(namedComposer).toHaveValue('line one\nline two');

      await namedComposer.fill('输入中');
      await namedComposer.dispatchEvent('compositionstart', { data: '中' });
      await namedComposer.dispatchEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      await namedComposer.dispatchEvent('compositionend', { data: '中' });
      await expect(namedComposer).toHaveValue('输入中');
      await expect(namedComposer).toBeFocused();
      const afterKeys = await readState(statePath);
      for (const method of ['prompt.submit', 'session.queue.enqueue', 'session.steer']) {
        expect(rpcCount(afterKeys, method)).toBe(rpcCount(beforeKeys, method));
      }

      await expect(namedComposer).toHaveAttribute(
        'aria-keyshortcuts',
        'Enter Shift+Enter Meta+Enter Control+Enter'
      );
      await expect(
        page.getByRole('region', { name: /^(Oria Core queued turns|Oria Core 排队消息)$/ })
      ).toBeVisible();
      await expect(page.getByRole('list', { name: /^(Queued turns|等待发送)$/ })).toBeVisible();
      for (const name of [
        /^(Edit message|编辑消息)$/,
        /^(Move queued turn up|上移排队消息)$/,
        /^(Move queued turn down|下移排队消息)$/,
        /^(Send queued turn now|立即发送排队消息)$/,
        /^(Delete queued message|删除排队的消息)$/,
      ]) {
        await expect(page.getByRole('button', { name })).toBeVisible();
      }

      await setElectronViewport(launched.app, page, 800, 700);
      await expect(page.locator('html')).toHaveJSProperty('clientWidth', 800);
      await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 800);
      for (const surface of [
        queuePanel(page),
        page.locator('[data-composer-shell]'),
        page.locator('[data-composer-action="stop"]'),
      ]) {
        await expect(surface).toBeVisible();
        const box = await surface.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(800);
        expect(box!.y + box!.height).toBeLessThanOrEqual(700);
      }
    });

    expect(pageErrors).toEqual([]);
  } finally {
    await launched.cleanup();
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});
