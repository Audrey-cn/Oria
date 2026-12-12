import { expect, test, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ElectronApplication } from 'playwright';

import { launchElectronApp } from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';

async function openSettings(page: Page) {
  await completeOriaCoreFirstRun(page);
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  await page.locator('.shell-dock-user-button').click();
  const settings = page.locator('[data-settings-shell]');
  await expect(settings).toBeVisible();
  return settings;
}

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

async function startToolsetsFixture() {
  const token = 'settings-toolsets-rest-token';
  let toolsetEnabled = true;
  let bundledEnabled = true;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    // The suite spends several seconds interacting with each panel. Avoid
    // reusing an idle fixture socket just as Node expires it between actions.
    response.setHeader('connection', 'close');
    response.setHeader('content-type', 'application/json');
    if (request.headers['x-oria-core-session-token'] !== token) {
      response.statusCode = 401;
      response.end(JSON.stringify({ detail: 'Invalid fixture token' }));
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/tools/toolsets') {
      response.end(
        JSON.stringify([
          {
            name: 'browser',
            label: 'Browser fixture toolset',
            description: 'Deterministic toolset for Electron focus restoration.',
            platform: 'cli',
            platform_label: 'Command line',
            enabled: toolsetEnabled,
            available: true,
            configured: true,
            tools: ['browser'],
          },
        ])
      );
      return;
    }
    if (request.method === 'PUT' && url.pathname === '/api/tools/toolsets/browser') {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        const payload = JSON.parse(body) as { enabled: boolean };
        toolsetEnabled = payload.enabled;
        response.end(
          JSON.stringify({
            ok: true,
            name: 'browser',
            platform: 'cli',
            enabled: toolsetEnabled,
          })
        );
      });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/tools/toolsets/browser/config') {
      response.end(
        JSON.stringify({
          name: 'browser',
          has_category: true,
          providers: [],
          active_provider: null,
          active_search_backend: null,
          active_extract_backend: null,
        })
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/tools/toolsets/browser/models') {
      response.end(
        JSON.stringify({
          name: 'browser',
          has_models: false,
          provider: null,
          plugin: null,
          models: [],
          current: null,
          default: null,
        })
      );
      return;
    }
    if (request.method === 'PUT' && url.pathname === '/api/skills/toggle') {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        const { name, enabled } = JSON.parse(body);
        if (name !== 'bundled-review' || typeof enabled !== 'boolean') {
          response.writeHead(400).end();
          return;
        }
        bundledEnabled = enabled;
        response.end(JSON.stringify({ ok: true, name, enabled }));
      });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/skills') {
      response.end(
        JSON.stringify([
          {
            name: 'bundled-review',
            description: '内置代码审查技能。',
            category: 'engineering',
            enabled: bundledEnabled,
            usage: 8,
            provenance: 'bundled',
          },
          {
            name: 'marketplace-release',
            description: '从技能市场安装的发布说明技能。',
            category: 'productivity',
            enabled: true,
            usage: 3,
            provenance: 'hub',
          },
          {
            name: 'learned-check',
            description: 'Hermes 学习生成的发布验证技能。',
            category: 'automation',
            enabled: false,
            usage: 1,
            provenance: 'agent',
          },
        ])
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/skills/hub/sources') {
      response.end(
        JSON.stringify({
          sources: [
            {
              id: 'community',
              label: 'Community fixture',
              available: true,
              rate_limited: false,
              searchable: true,
            },
          ],
          index_available: true,
          featured: [
            {
              name: 'workspace-audit',
              description: '可下载的工作区审查技能。',
              source: 'community',
              identifier: 'workspace-audit@community',
              trust_level: 'trusted',
              repo: null,
              tags: ['workspace'],
            },
          ],
          installed: {
            'marketplace-release': {
              name: 'marketplace-release',
              trust_level: 'trusted',
              scan_verdict: 'safe',
            },
          },
        })
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/mcp/servers') {
      response.end(
        JSON.stringify({
          servers: [
            {
              name: 'filesystem',
              transport: 'stdio',
              command: 'npx',
              args: ['-y', 'fixture-filesystem'],
              url: null,
              enabled: true,
              tools: ['read_file'],
            },
            {
              name: 'project-search',
              transport: 'http',
              command: null,
              args: [],
              url: 'https://fixture.invalid/mcp',
              enabled: false,
              tools: ['search'],
            },
          ],
        })
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/mcp/catalog') {
      response.end(
        JSON.stringify({
          entries: [
            {
              name: 'issue-tracker',
              description: 'Installable issue tracker connector.',
              source: 'fixture-catalog',
              transport: 'http',
              auth_type: 'oauth',
              installed: false,
              enabled: false,
              needs_install: false,
              required_env: [],
            },
          ],
          diagnostics: [],
        })
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/cron/jobs') {
      response.end(
        JSON.stringify([
          {
            id: 'daily-review',
            name: 'Daily project review',
            prompt: 'Summarize project progress.',
            schedule: { kind: 'cron', expr: '0 9 * * *', display: 'daily at 09:00' },
            schedule_display: 'daily at 09:00',
            enabled: true,
            deliver: 'local',
            model: null,
            provider: null,
            last_run_at: null,
            last_error: null,
            next_run_at: null,
            state: null,
          },
          {
            id: 'weekly-digest',
            name: 'Weekly digest',
            prompt: 'Summarize the week.',
            schedule: { kind: 'cron', expr: '0 10 * * 5', display: 'Friday at 10:00' },
            schedule_display: 'Friday at 10:00',
            enabled: false,
            deliver: 'local',
            model: null,
            provider: null,
            last_run_at: null,
            last_error: null,
            next_run_at: null,
            state: null,
          },
        ])
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/cron/delivery-targets') {
      response.end(
        JSON.stringify({
          targets: [{ id: 'local', name: 'Local', home_target_set: true, home_env_var: null }],
        })
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/cron/blueprints') {
      response.end(JSON.stringify({ blueprints: [] }));
      return;
    }
    response.statusCode = 404;
    response.end(
      JSON.stringify({ detail: `Unhandled fixture route: ${request.method} ${url.pathname}` })
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    token,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('Settings skills, toolsets focus, MCP and automations use real Hermes capabilities', async ({}, testInfo) => {
  const toolsets = await startToolsetsFixture();
  let launched: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    launched = await launchElectronApp({
      env: {
        NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
        NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
        NEW_CC_E2E_ORIA_CORE_STATE_PATH: testInfo.outputPath('settings-state.json'),
        NEW_CC_E2E_ORIA_CORE_REST_BASE_URL: toolsets.baseUrl,
        NEW_CC_E2E_ORIA_CORE_REST_TOKEN: toolsets.token,
      },
    });
    const page = launched.page;
    await setElectronViewport(launched.app, page, 1024, 720);
    const settings = await openSettings(page);

    await expect(settings.locator('[data-settings-nav-group="personal"]')).toBeVisible();
    await expect(settings.locator('[data-settings-nav-item="agents"]')).toHaveCount(0);
    await expect(settings.locator('[data-settings-nav-item="models"]')).toBeVisible();

    await settings.locator('[data-settings-nav-item="models"]').click();
    const modelCenter = settings.locator('[data-oria-core-model-center]');
    await expect(modelCenter).toBeVisible();
    const provider = modelCenter.locator('[data-provider-option="fixture"]');
    if ((await provider.getAttribute('aria-expanded')) !== 'true') await provider.click();
    await expect(modelCenter.getByRole('checkbox', { name: 'fixture-model' })).toBeChecked();

    await settings.locator('[data-settings-nav-item="skills-plugins"]').click();
    await expect(settings.locator('[data-settings-view="skills-plugins"]')).toBeVisible();
    const installed = settings.locator('[data-oria-core-skill-installed-stack]');
    await expect(installed.getByText('学习生成的发布验证技能。')).toBeVisible();
    const installedRows = installed.locator(
      ':scope > [data-settings-row-stack] > [data-settings-row="default"]'
    );
    await expect(installedRows).toHaveCount(3);
    for (let index = 0; index < 3; index += 1) {
      await expect(installedRows.nth(index).getByRole('switch')).toHaveCount(1);
    }
    const bundledDelete = installed.locator(
      '[data-oria-core-skill-delete][data-skill-provenance="bundled"]'
    );
    await expect(bundledDelete).toBeDisabled();
    await expect(bundledDelete).toHaveAttribute('title', /Built-in|内置技能/u);
    const agentDelete = installed.locator(
      '[data-oria-core-skill-delete][data-skill-provenance="agent"]'
    );
    await agentDelete.click();
    const skillDeleteDialog = page.getByRole('alertdialog');
    await expect(skillDeleteDialog).toContainText(
      /Agent \/ Oria Core-learned|Agent \/ Oria Core 学习/u
    );
    await page.keyboard.press('Escape');
    await expect(skillDeleteDialog).toHaveCount(0);
    await expect(agentDelete).toBeFocused();

    await settings.getByRole('radio', { name: /^(Skill marketplace|技能市场)$/u }).click();
    await expect(
      settings.getByRole('radio', { name: /^(Skill marketplace|技能市场)$/u })
    ).toBeChecked();
    await expect(
      settings.getByRole('searchbox', { name: /Search the skill hub|搜索技能 Hub/u })
    ).toBeVisible();
    await expect(settings.getByText('Community fixture', { exact: true })).toBeVisible();

    // Toolsets are managed through the desktop bridge. The live Settings
    // list exposes skill actions, so exercise pointer and keyboard there.
    const tools = await page.evaluate(async () => {
      const api = window.electronAPI.oriaCore;
      const browser = { profile: null, name: 'browser' };
      const list = () => api.listToolsets({ profile: null });
      const before = await list();
      const config = await api.getToolsetConfig(browser);
      const models = await api.getToolsetModels(browser);
      await api.setToolsetEnabled({ ...browser, enabled: false });
      const disabled = await list();
      await api.setToolsetEnabled({ ...browser, enabled: true });
      const after = await list();
      return { before, config, models, disabled, after };
    });
    expect(tools.before).toMatchObject([
      { name: 'browser', label: 'Browser fixture toolset', enabled: true },
    ]);
    expect(tools.config).toMatchObject({ name: 'browser', hasCategory: true });
    expect(tools.models).toMatchObject({ name: 'browser', models: [] });
    expect(tools.disabled).toMatchObject([{ name: 'browser', enabled: false }]);
    expect(tools.after).toEqual(tools.before);

    await settings.getByRole('radio', { name: /^(Installed|已安装)$/u }).click();
    await agentDelete.focus();
    await page.keyboard.press('Enter');
    await expect(skillDeleteDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(agentDelete).toBeFocused();
    const toggle = installedRows.first().getByRole('switch');
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(skillDeleteDialog).toHaveCount(0);
    await toggle.press('Space');
    await expect(toggle).toBeChecked();
    await expect(skillDeleteDialog).toHaveCount(0);
    await settings.locator('[data-settings-nav-item="agent-channels"]').click();
    await settings.locator('[data-settings-tab="mcp"]').click();
    const mcpTab = settings.getByRole('tabpanel', { name: /MCP/iu });
    await mcpTab.getByRole('radio', { name: /已安装|Installed/iu }).click();
    const catalog = await page.evaluate(() =>
      window.electronAPI.oriaCore.getHubMcpCatalog({ profile: null })
    );
    expect(catalog.servers).toMatchObject([
      { name: 'filesystem', enabled: true },
      { name: 'project-search', enabled: false },
    ]);
    for (const [name, action] of [
      ['filesystem', /^(Disable|停用)$/u],
      ['project-search', /^(Enable|启用)$/u],
    ] as const) {
      const label = mcpTab.getByText(name, { exact: true });
      const trigger = mcpTab
        .getByRole('button')
        .filter({ has: page.getByText(name, { exact: true }) });
      await expect(label).toBeVisible();
      const detail = page.getByRole('dialog', { name, exact: true });
      await label.click();
      await expect(detail.getByRole('button', { name: action })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(detail).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(detail.getByRole('button', { name: action })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(detail).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }

    await settings.locator('[data-settings-nav-item="skills-plugins"]').click();
    await settings.locator('[data-settings-tab="automations"]').click();
    const cronRows = settings.locator(
      '[data-oria-core-cron-row-stack] > [data-settings-row-stack] > [data-settings-row="default"]'
    );
    await expect(cronRows).toHaveCount(2);
    await expect(cronRows.nth(0).getByRole('switch')).toHaveCount(1);

    await settings.locator('[data-settings-nav-item="models"]').click();
    await expect(settings.locator('[data-oria-core-model-center]')).toBeVisible();

    await settings.getByRole('searchbox', { name: /设置|settings/i }).fill('archive');
    await settings.locator('[data-settings-search-result="archived-chats"]').click();
    await expect(settings.locator('[data-archived-conversation-manager]')).toBeVisible();
  } finally {
    try {
      await launched?.cleanup();
    } finally {
      await toolsets.close();
    }
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('Settings compact back preserves the real directory search query', async ({}, testInfo) => {
  const launched = await launchElectronApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: testInfo.outputPath('compact-settings-state.json'),
    },
  });
  try {
    const page = launched.page;
    const settings = await openSettings(page);
    await setElectronViewport(launched.app, page, 559, 480);
    const directory = settings.locator('[data-settings-directory]');
    const detail = settings.locator('[data-settings-detail]');
    const search = settings.getByRole('searchbox', { name: /设置|settings/i });
    const compactBack = settings.locator('[data-settings-compact-back]');

    await expect(settings).toHaveAttribute('data-settings-pane', 'directory');
    await expect(directory).toBeVisible();
    await expect(detail).toBeHidden();
    await search.fill('archive');
    await settings.locator('[data-settings-search-result="archived-chats"]').click();

    await expect(settings).toHaveAttribute('data-settings-pane', 'detail');
    await expect(directory).toBeHidden();
    await expect(detail).toBeVisible();
    await expect(detail).toBeFocused();
    await compactBack.click();

    await expect(settings).toHaveAttribute('data-settings-pane', 'directory');
    await expect(directory).toBeVisible();
    await expect(detail).toBeHidden();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('archive');
  } finally {
    await launched.cleanup();
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('Settings protects a provider draft while a separate Bot identity draft survives navigation', async ({}, testInfo) => {
  const launched = await launchElectronApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: testInfo.outputPath('dirty-agent-state.json'),
    },
  });
  try {
    const page = launched.page;
    const settings = await openSettings(page);
    await settings.locator('[data-settings-nav-item="models"]').click();
    await settings.locator('[data-model-center-add-provider]').click();
    await settings.locator('[data-model-center-create-custom-provider]').click();
    const provider = settings
      .locator('[data-model-center-custom-form]')
      .getByRole('textbox', { name: /Provider name|服务商名称/iu });
    await provider.fill('Unsaved provider');

    const navigate = async () => {
      // Use a non-text control inside the provider dialog. The page-level
      // Find bar must not take focus from Settings on the next frame.
      await settings.getByRole('button', { name: 'Close', exact: true }).press('ControlOrMeta+f');
      const search = settings.getByRole('searchbox');
      await expect(search).toBeFocused();
      await expect(page.getByRole('search')).toHaveCount(0);
      await search.fill('常规');
      await search.press('Enter');
    };
    await navigate();
    const rejected = page.getByRole('alertdialog');
    await expect(rejected).toContainText(/Discard changes\?|放弃更改？/u);
    await rejected.getByRole('button', { name: /^(Keep editing|继续编辑)$/u }).click();

    await expect(settings.locator('[data-settings-tab="models"]')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(provider).toHaveValue('Unsaved provider');

    await navigate();
    const accepted = page.getByRole('alertdialog');
    await expect(accepted).toContainText(/Discard changes\?|放弃更改？/u);
    await accepted.getByRole('button', { name: /^(Discard changes|放弃更改)$/u }).click();

    await expect(settings.locator('[data-settings-view="general"]')).toBeVisible();
    await expect(settings.locator('[data-model-center-custom-form]')).toHaveCount(0);
    await settings.locator('[data-settings-nav-item="models"]').click();
    await expect(settings.locator('[data-oria-core-model-center]')).toBeVisible();
    await expect(settings.locator('[data-model-center-custom-form]')).toHaveCount(0);
    await page.locator('[data-settings-back-button]').click();
    await page.locator('[data-shell-mode-toggle=bots]:visible').click();
    const work = page.getByRole('button', { name: '选择 Bot work', exact: true });
    await work.click();
    const tab = page.getByRole('tab', { name: '设置', exact: true });
    if (!(await tab.isVisible())) await page.getByRole('button', { name: 'Bot 面板' }).click();
    await tab.click();
    const identity = page.getByLabel('人格设定', { exact: true });
    await expect(identity).toHaveValue('Work fixture identity');
    await identity.fill('Unsaved Settings acceptance identity');
    const activity = page.getByRole('tab', { name: '动态', exact: true });
    await activity.click();
    const leaveBot = page.getByRole('alertdialog', { name: '放弃未保存的修改？' });
    await leaveBot.getByRole('button', { name: '取消', exact: true }).click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(identity).toHaveValue('Unsaved Settings acceptance identity');
    await activity.click();
    await leaveBot.getByRole('button', { name: '放弃修改', exact: true }).click();
    await expect(activity).toHaveAttribute('aria-selected', 'true');
    await tab.click();
    await expect(identity).toHaveValue('Work fixture identity');
    expect(
      await page.evaluate(() => window.electronAPI.oriaCore.getProfileSoul({ profile: 'work' }))
    ).toMatchObject({ content: 'Work fixture identity' });
  } finally {
    await launched.cleanup();
  }
});
