import { expect, test, type Page } from '@playwright/test';
import type { SubAgentDiagnostic } from '../../src/shared/types/advisory';

const sourceSessionId = 'composer-isolation-source';

async function openProjectSession(page: Page) {
  await page.goto('/');
  await page.waitForSelector('[data-composer-shell]');
  await page.evaluate(async (sessionId) => {
    const api = window.electronAPI;
    if (!api?.database) throw new Error('Database API unavailable');
    await api.database.createProject({
      id: 'composer-isolation-project',
      name: 'Composer isolation project',
      rootPath: '/browser-mock-workspace',
      description: '',
    });
    await api.database.createSession({
      id: sessionId,
      title: 'Composer isolation source',
      description: '',
      mode: 'agent',
      projectId: 'composer-isolation-project',
      workspaceRoot: '/browser-mock-workspace',
      workspaceKind: 'project',
    });
  }, sourceSessionId);
  await page.goto(`/?sessionId=${sourceSessionId}`);
  await expect(page.locator('[data-shell-header-title]')).toContainText(
    'Composer isolation source'
  );
  await page.evaluate(() => {
    const bridge = window as unknown as { __composerRequests: unknown[] };
    bridge.__composerRequests = [];
    const core = window.electronAPI?.oriaCore;
    if (!core) throw new Error('Oria Core API unavailable');
    const submitPrompt = core.submitPrompt.bind(core);
    core.submitPrompt = async (request) => {
      bridge.__composerRequests.push(request);
      return submitPrompt(request);
    };
  });
}

async function switchToFreshSession(page: Page) {
  await page
    .locator('[data-shell-sidebar]')
    .getByRole('button', { name: /^(New chat|新对话)$/u })
    .first()
    .click();
  await expect(page.locator('[data-shell-header-title]')).not.toContainText(
    'Composer isolation source'
  );
  await expect(page.locator('[data-composer-shell]')).toBeVisible();
}

async function sendAndReadLastRequest(page: Page) {
  await page.locator('[data-composer-input]').fill('Request from the fresh session');
  await page.locator('[data-composer-input]').press('Enter');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __composerRequests?: unknown[] }).__composerRequests?.length ?? 0
      )
    )
    .toBe(1);
  return page.evaluate(() => {
    const requests = (window as unknown as { __composerRequests: Array<Record<string, unknown>> })
      .__composerRequests;
    return requests.at(-1);
  });
}

test('an attached file is cleared before a fresh session sends', async ({ page }) => {
  await openProjectSession(page);

  await page.locator('[data-composer-action="attach"]').click();
  await page.locator('[data-composer-add-files]').click();
  await expect(page.locator('[data-composer-shell]').getByText('README.md')).toBeVisible();

  await switchToFreshSession(page);

  const composer = page.locator('[data-composer-shell]');
  await expect(composer.getByText('README.md')).toHaveCount(0);
  const request = await sendAndReadLastRequest(page);
  expect(request).toMatchObject({ text: 'Request from the fresh session' });
  expect(request?.sessionId).not.toBe(sourceSessionId);
  expect(request).not.toHaveProperty('attachmentIds');
  expect(request).not.toHaveProperty('attachmentPaths');
});

test('a late file picker result stays with the session that opened it', async ({ page }) => {
  await openProjectSession(page);
  await page.evaluate(() => {
    const filesystem = window.electronAPI?.filesystem;
    if (!filesystem) throw new Error('Filesystem API unavailable');
    let resolveSelection: ((value: Array<{ id: string; filename: string }>) => void) | undefined;
    filesystem.selectFiles = () =>
      new Promise((resolve) => {
        resolveSelection = resolve;
      });
    (
      window as unknown as { __resolveComposerFileSelection: () => void }
    ).__resolveComposerFileSelection = () =>
      resolveSelection?.([{ id: 'sha256:late-file', filename: 'late-source.txt' }]);
  });

  await page.locator('[data-composer-action="attach"]').click();
  await page.locator('[data-composer-add-files]').click();
  await switchToFreshSession(page);
  await page.evaluate(() => {
    (
      window as unknown as { __resolveComposerFileSelection: () => void }
    ).__resolveComposerFileSelection();
  });

  const composer = page.locator('[data-composer-shell]');
  await expect(composer.getByText('late-source.txt')).toHaveCount(0);
  const request = await sendAndReadLastRequest(page);
  expect(request).toMatchObject({ text: 'Request from the fresh session' });
  expect(request?.sessionId).not.toBe(sourceSessionId);
  expect(request).not.toHaveProperty('attachmentIds');
  expect(request).not.toHaveProperty('attachmentPaths');
});

test('compatibility bridge: a late adviser diagnostic cannot create a pending send in a new session', async ({
  page,
}) => {
  await page.goto('/tests/screenshots/fixtures/compatibility-probes.html?adviser');
  await expect(page.locator('[data-session="source"]')).toBeVisible();
  await page.evaluate(() => {
    const agent = window.electronAPI?.agent;
    if (!agent) throw new Error('Agent API unavailable');
    let resolveAdvisers: ((value: { advisers: SubAgentDiagnostic[] }) => void) | undefined;
    agent.listAdvisers = () =>
      new Promise((resolve) => {
        resolveAdvisers = resolve;
      });
    const bridge = window as unknown as {
      __advisersRequested: boolean;
      __resolveComposerAdvisers: () => void;
    };
    bridge.__advisersRequested = false;
    const deferredList = agent.listAdvisers;
    agent.listAdvisers = () => {
      bridge.__advisersRequested = true;
      return deferredList();
    };
    bridge.__resolveComposerAdvisers = () =>
      resolveAdvisers?.({
        advisers: [
          {
            agentId: 'codex',
            displayName: 'Codex CLI',
            health: 'not-found',
            checkedAt: new Date().toISOString(),
            acknowledged: false,
            authCommand: 'codex login',
            candidates: [],
            desktopOnly: true,
            message: 'Deferred diagnostic from the source session.',
          },
        ],
      });
  });

  await page.getByRole('textbox', { name: 'Message' }).fill('@Codex inspect this project');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __advisersRequested?: boolean }).__advisersRequested ?? false
      )
    )
    .toBe(true);
  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(page.locator('[data-session="fresh"]')).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __resolveComposerAdvisers: () => void }).__resolveComposerAdvisers();
  });
  const fresh = page.locator('[data-session="fresh"]');
  await expect(fresh).toHaveAttribute('data-settled', 'true');
  await expect(fresh).toHaveAttribute('data-sent', '0');
  await expect(fresh.locator('output')).toHaveText('none');
});
