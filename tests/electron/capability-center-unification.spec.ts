import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { launchElectronApp } from './electron-launch';
import { openDesktopSettings } from './desktop-settings';
import { completeOriaCoreFirstRun } from './oria-core-first-run';

async function openSettings(page: Page) {
  await completeOriaCoreFirstRun(page);
  return openDesktopSettings(page);
}

async function startCronFixture() {
  let job: Record<string, unknown> | undefined;
  const updates: unknown[] = [];
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    response.setHeader('content-type', 'application/json');
    if (request.method === 'GET' && pathname === '/api/cron/jobs') {
      response.end(JSON.stringify(job ? [job] : []));
      return;
    }
    const creating = request.method === 'POST' && pathname === '/api/cron/jobs';
    const editing = request.method === 'PUT' && pathname === '/api/cron/jobs/cron-approval-fixture';
    if (creating || (editing && job)) {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      const fields = editing ? (body.updates as Record<string, unknown>) : body;
      updates.push(fields.approval_policy);
      job = {
        ...job,
        ...fields,
        id: 'cron-approval-fixture',
        schedule: { kind: 'cron', expr: fields.schedule, display: 'Daily at 09:00' },
        enabled: true,
      };
      response.end(JSON.stringify(job));
      return;
    }
    response.writeHead(404).end(JSON.stringify({ detail: 'Unimplemented fixture route' }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    updates,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('sidebar opens scheduled tasks with per-job approval choices', async ({}, testInfo) => {
  const cron = await startCronFixture();
  try {
    const launched = await launchElectronApp({
      env: {
        NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
        NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
        NEW_CC_E2E_ORIA_CORE_STATE_PATH: testInfo.outputPath('sidebar-capability-state.json'),
        NEW_CC_E2E_ORIA_CORE_REST_BASE_URL: cron.baseUrl,
        NEW_CC_E2E_ORIA_CORE_REST_TOKEN: 'cron-approval-fixture',
      },
    });
    try {
      const page = launched.page;
      await completeOriaCoreFirstRun(page);
      const sidebarRow = page.locator('[data-shell-sidebar-row]');
      if ((await sidebarRow.getAttribute('data-shell-sidebar-open')) !== 'true') {
        await page.locator('[data-shell-toggle-sidebar]').click();
      }
      await sidebarRow.getByRole('button', { name: /^(Automations|自动化)$/u }).click();
      const settings = page.locator('[data-settings-shell][data-settings-layout="page"]');
      await expect(settings.locator('[data-settings-view="automations"]')).toBeVisible();
      const hub = settings.locator('[data-oria-core-hub-panel]');
      await expect(hub).toHaveAccessibleName(/Cron|Scheduled|定时/u);
      await hub.locator('[data-oria-core-cron-create-toggle]').click();
      const policy = hub.locator('[data-oria-core-cron-field-approval]');
      await expect(policy).toHaveValue('inherit');
      await policy.selectOption('deny');
      await expect(policy).toHaveValue('deny');
      await hub.locator('[data-oria-core-cron-field-name]').fill('Approval fixture');
      await hub.locator('[data-oria-core-cron-field-prompt]').fill('Summarize fixture');
      await hub.locator('[data-cron-schedule-mode="daily"]').click();
      await hub.locator('[data-cron-schedule-time]').fill('09:00');
      await hub.locator('[data-oria-core-cron-save]').click();
      await expect.poll(() => cron.updates).toEqual(['deny']);
      await hub.locator('[data-oria-core-cron-edit]').click();
      await expect(policy).toHaveValue('deny');
      await policy.selectOption('inherit');
      await hub.locator('[data-oria-core-cron-save]').click();
      await expect.poll(() => cron.updates).toEqual(['deny', null]);
      await expect(policy).toHaveCount(0);
      await hub.locator('[data-oria-core-cron-edit]').click();
      await expect(policy).toHaveValue('inherit');
    } finally {
      await launched.cleanup();
    }
  } finally {
    await cron.close();
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('Settings Skills and Plugins embeds the shared skill hub', async ({}, testInfo) => {
  const launched = await launchElectronApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: testInfo.outputPath('capability-center-state.json'),
    },
  });
  try {
    const page = launched.page;
    const settings = await openSettings(page);
    await settings.locator('[data-settings-nav-item="skills-plugins"]').click();
    await expect(settings).toBeVisible();
    await expect(settings.locator('[data-settings-view="skills-plugins"]')).toBeVisible();
    const extensions = settings.locator('[data-settings-extensions]');
    await expect(extensions).toBeVisible();
    await expect(extensions.getByRole('radio', { name: /^(Skills|技能)$/u })).toBeChecked();
    await expect(extensions.getByRole('radio', { name: /^(Plugins|插件)$/u })).toBeVisible();
    await expect(extensions.locator('[data-oria-core-hub-panel-mode="embedded"]')).toBeVisible();
    await expect(extensions).toContainText(
      /Failed to load the skills inventory|capability hub inventory is not available|技能清单加载失败/u
    );
  } finally {
    await launched.cleanup();
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('Settings MCP tab embeds the profile server catalog', async ({}, testInfo) => {
  const launched = await launchElectronApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: testInfo.outputPath('mcp-center-state.json'),
    },
  });
  try {
    const page = launched.page;
    const settings = await openSettings(page);
    await settings.locator('[data-settings-nav-item="skills-plugins"]').click();
    await settings.locator('[data-settings-tab="mcp"]').click();
    const panel = settings.getByRole('tabpanel', { name: /MCP/u });
    const catalog = panel.locator('[data-connector-storefront]');
    await expect(catalog).toBeVisible();
    await expect(catalog.getByRole('radio', { name: /^(Discover|发现)$/u })).toBeChecked();
    await expect(catalog.getByRole('alert')).toContainText(
      /Some capability statuses could not be loaded|部分能力状态加载失败/u
    );
    await expect(catalog.getByRole('button', { name: /^(Retry|重试)$/u })).toBeEnabled();
    await catalog.getByRole('radio', { name: /^(Installed|已安装) /u }).click();
    await expect(catalog.getByRole('radio', { name: /^(Installed|已安装) /u })).toBeChecked();
  } finally {
    await launched.cleanup();
  }
});
