import AxeBuilder from '@axe-core/playwright';
import { expect, type ElectronApplication, type Page } from '@playwright/test';

export async function resizeWorkbench(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number
) {
  const window = await app.browserWindow(page);
  try {
    await window.evaluate(
      (win, size) => {
        win.setMinimumSize(0, 0);
        win.setContentSize(size.width, size.height, false);
        win.webContents.setZoomFactor(1);
      },
      { width, height }
    );
  } finally {
    await window.dispose();
  }
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
}

export async function assertAccessible(page: Page, selector: string) {
  await expect(page.locator(selector)).toBeInViewport();
  const { violations } = await new AxeBuilder({ page }).include(selector).setLegacyMode().analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map((v) => ({
      id: v.id,
      help: v.help,
      nodes: v.nodes.map((n) => ({ target: n.target, failure: n.failureSummary })),
    })),
    selector
  ).toEqual([]);
}
