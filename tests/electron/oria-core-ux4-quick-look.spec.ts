import { expect, test } from '@playwright/test';
import { launchInitializedApp } from './electron-launch';

test('UX-4 quick look, default-app IPC stub, and turn-grouped files rail', async () => {
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'artifacts-inline-preview',
    },
  });
  try {
    const { page, app } = launched;

    // Stub system open so Linux CI can assert the IPC without a desktop handler.
    await app.evaluate(({ ipcMain }) => {
      const channel = 'app:open-file-path';
      ipcMain.removeHandler(channel);
      const store = process as NodeJS.Process & { __ux4OpenCalls?: Array<Record<string, unknown>> };
      store.__ux4OpenCalls = [];
      ipcMain.handle(channel, (_event, filePath: string, sessionId?: string) => {
        store.__ux4OpenCalls?.push({
          filePath,
          sessionId: sessionId ?? null,
        });
        return { ok: true };
      });
    });

    await page
      .getByRole('complementary')
      .getByRole('button', { name: /^(New chat|新对话)$/u })
      .filter({ hasText: /New chat|新对话/u })
      .click();
    await page.locator('[data-composer-input]').fill('Produce demo files');
    await page.locator('[data-composer-input]').press('Enter');

    // Compact layouts route previews to Quick Look. Wide layouts use the workspace.
    const resize = async (width: number) => {
      await app.evaluate(({ BrowserWindow }, w) => {
        const win =
          BrowserWindow.getAllWindows().find((candidate) => candidate.isVisible()) ??
          BrowserWindow.getAllWindows()[0];
        win.setMinimumSize(0, 0);
        win.setContentSize(w, 800, false);
        win.webContents.setZoomFactor(1);
      }, width);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    };

    const assistant = page.locator('[data-message-role="assistant"]');
    const chip = (name: string) => assistant.locator(`[data-inline-file-chip][title$="${name}"]`);
    await expect(chip('demo-note.md')).toBeVisible({ timeout: 15000 });
    await resize(540);
    const overlay = page.locator('[data-artifact-quick-look]');
    const close = async () => {
      await overlay.locator('[data-quick-look-close]').click();
      await expect(overlay).toHaveCount(0);
    };
    await chip('demo-note.md').click();
    await expect(overlay).toHaveAttribute('data-quick-look-kind', 'markdown');
    await expect(overlay.locator('[data-quick-look-markdown="true"]')).toContainText('Demo note');
    await overlay.locator('[data-quick-look-open-default]').click();
    const id = await page
      .locator('[data-oria-core-chat-shell]')
      .getAttribute('data-oria-core-active-session-id');
    expect(id).toBeTruthy();
    await expect
      .poll(() =>
        app.evaluate(
          () => (process as NodeJS.Process & { __ux4OpenCalls?: unknown[] }).__ux4OpenCalls ?? []
        )
      )
      .toEqual([{ filePath: expect.stringMatching(/demo-note\.md$/u), sessionId: id }]);
    await close();

    await chip('demo.html').click();
    const frame = overlay.locator('[data-quick-look-html]');
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    await close();
    await chip('demo.pdf').click();
    const canvas = overlay.locator('canvas[data-pdf-preview-canvas]');
    await expect(canvas).toBeVisible();
    // The center pixel comes from the JPEG 2000 image in the fixture.
    expect(
      await canvas.evaluate((element: HTMLCanvasElement) => {
        const { data } = element
          .getContext('2d')!
          .getImageData(element.width / 2, element.height / 2, 1, 1);
        return [...data];
      })
    ).toEqual([255, 0, 0, 255]);
    await close();

    await resize(1440);
    await page
      .locator('[data-session-overview-surface]')
      .getByRole('button', { name: /^(文件|Files)$/u })
      .click();
    const files = page.locator('[data-session-turn-artifacts]');
    await expect(files).toBeVisible({ timeout: 10_000 });
    await expect(files.locator('[data-session-turn-group]')).toHaveCount(1);
    await expect(files.locator('[data-session-turn-file]')).toHaveCount(5);
    for (const name of ['demo-note.md', 'demo.png', 'demo.html', 'demo.pdf', 'demo.bin']) {
      await expect(files.locator(`[data-session-turn-file$="${name}"]`)).toBeVisible();
    }
  } finally {
    await launched.cleanup();
  }
});
