import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ElectronApplication } from 'playwright';
import { launchInitializedApp } from './electron-launch';
import { resizeWorkbench } from './oria-core-accessibility';

interface TurnState {
  rpcCalls: Array<{ method: string; params: { text?: string; session_id?: string } }>;
  turnStarts: Array<{ storedSessionId: string; text: string }>;
}
interface TurnFixture {
  app: ElectronApplication;
  page: Page;
  state(): Promise<TurnState>;
  releaseInterrupt(): Promise<void>;
}

export const test = base.extend<{ turn: TurnFixture; gatewayMode: 'turn-queue' | 'ready' }>({
  gatewayMode: ['turn-queue', { option: true }],
  turn: async ({ gatewayMode }, runTest) => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-turn-controls-'));
    const workspace = path.join(root, 'workspace');
    const statePath = path.join(root, 'state.json');
    try {
      await mkdir(workspace);
      const { app, page, rendererErrors, cleanup } = await launchInitializedApp({
        userDataDir: path.join(root, 'user-data'),
        env: {
          NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
          NEW_CC_E2E_ORIA_CORE_MODE: gatewayMode,
          NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
          NEW_CC_E2E_ORIA_CORE_PROJECT_REPO_ROOT: workspace,
          NEW_CC_E2E_ORIA_CORE_PROJECT_PROFILE: 'queue-profile',
        },
      });
      try {
        await app.evaluate(() => {
          const errors: string[] = [];
          Object.assign(globalThis, { turnControlErrors: errors });
          process.on('uncaughtExceptionMonitor', (error) => errors.push(error.message));
        });
        await page
          .locator('[data-sidebar-thread-row]')
          .filter({ hasText: 'Fixture conversation' })
          .click();
        await expect(page.locator('[data-shell-header-title]')).toContainText(
          'Fixture conversation'
        );
        await expect(page.locator('[data-composer-input]')).toBeEnabled();
        await runTest({
          page,
          app,
          state: async () => JSON.parse(await readFile(statePath, 'utf8')) as TurnState,
          releaseInterrupt: () => writeFile(`${statePath}.release-interrupt`, '1'),
        });
        expect(rendererErrors).toEqual([]);
        expect(
          await app.evaluate(
            () =>
              (globalThis as typeof globalThis & { turnControlErrors: string[] }).turnControlErrors
          )
        ).toEqual([]);
      } finally {
        await cleanup();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
});

export async function viewport({ app, page }: TurnFixture, width: number, height: number) {
  await resizeWorkbench(app, page, width, height);
}

export async function assertAccessible(page: Page, scope?: string) {
  const builder = new AxeBuilder({ page }).setLegacyMode();
  if (scope) builder.include(scope);
  const result = await builder.analyze();
  expect(
    result.violations
      .filter(({ impact }) => impact === 'serious' || impact === 'critical')
      .map(({ id, nodes }) => ({
        id,
        nodes: nodes.map(({ html, failureSummary }) => ({ html, failureSummary })),
      }))
  ).toEqual([]);
}

export async function setTheme(page: Page, theme: 'dark' | 'light') {
  await page.evaluate((mode) => {
    document.documentElement.setAttribute('data-mode', mode);
    document.documentElement.style.colorScheme = mode;
  }, theme);
}
