import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CronPanel } from '../../src/modules/oria-shell/components/CronPanel';
import { useOriaCoreCapabilityHubs } from '../../src/modules/oria-shell/hooks/useOriaCoreCapabilityHubs';
import type { HubCronJob } from '../../src/modules/oria-shell/hooks/useOriaCoreCapabilityHubs.types';

vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreModelCatalog', () => ({
  useOriaCoreModelCatalog: () => ({ catalog: null }),
}));

afterEach(() => {
  cleanup();
  delete window.electronAPI;
});

const copy = {
  en: {
    tab: 'Templates',
    names: [
      'Morning Workspace Brief',
      'Priority Email Watch',
      'Weekly Dependency & Security Audit',
      'Web Watch Digest',
      'Nightly Memory Distill',
      'Companion Node Health Check',
    ],
    schedules: [
      'Weekdays 09:00',
      'Daily 09:00 & 18:00',
      'Mondays 10:00',
      'Weekdays 10:00',
      'Daily 22:00',
      'Daily 21:00',
    ],
    gmail: 'Requires Gmail connector',
    enable: 'Enable',
  },
  zh: {
    tab: '自动化模板',
    names: [
      '晨间工作区简报',
      '重要邮件追踪',
      '依赖与安全周检',
      '行业与竞品网页简报',
      '每日对话灵感归档',
      '远端伴侣健康巡检',
    ],
    schedules: [
      '工作日 09:00',
      '每天 09:00、18:00',
      '周一 10:00',
      '工作日 10:00',
      '每天 22:00',
      '每天 21:00',
    ],
    gmail: '需 Gmail 连接器',
    enable: '一键启用',
  },
} as const;

async function mountMarket(
  language: 'zh' | 'en',
  projects: Array<{ name: string; rootPath: string }> = []
) {
  const jobs: HubCronJob[] = [];
  const createHubCronJob = vi.fn<Window['electronAPI']['oriaCore']['createHubCronJob']>(
    async ({ payload }) => {
      const job: HubCronJob = {
        id: 'recipe-job',
        name: payload.name ?? null,
        prompt: payload.prompt,
        schedule: { kind: 'cron', expr: payload.schedule, display: payload.schedule },
        scheduleDisplay: payload.schedule,
        enabled: true,
        deliver: payload.deliver ?? null,
        model: null,
        provider: null,
        workdir: payload.workdir ?? null,
        lastRunAt: null,
        nextRunAt: null,
        lastError: null,
        state: null,
      };
      jobs.push(job);
      return job;
    }
  );
  const oriaCore = {
    listProfiles: vi.fn(async () => ['research']),
    listHubCronJobs: vi.fn(async () => [...jobs]),
    createHubCronJob,
    getCronDeliveryTargets: vi.fn(async () => [
      { id: 'local', name: 'Local (save only)', homeTargetSet: true, homeEnvVar: null },
      {
        id: 'telegram',
        name: 'Telegram',
        homeTargetSet: true,
        homeEnvVar: 'TELEGRAM_HOME_CHANNEL',
      },
      { id: 'slack', name: 'Slack', homeTargetSet: false, homeEnvVar: 'SLACK_HOME_CHANNEL' },
    ]),
    getAutomationBlueprints: vi.fn(async () => ({
      blueprints: [
        {
          key: 'morning-brief',
          title: 'Morning briefing',
          description: 'Calendar, weather and urgent items.',
          category: 'daily',
          tags: ['daily', 'briefing'],
          fields: [
            {
              name: 'time',
              type: 'time',
              label: 'What time?',
              default: '08:00',
              optional: false,
              strict: true,
              options: [],
              help: '24h local time',
            },
            {
              name: 'deliver',
              type: 'enum',
              label: 'Where to deliver?',
              default: 'origin',
              optional: false,
              strict: false,
              options: ['origin', 'local'],
              help: 'local = save only',
            },
          ],
          command: '',
          appUrl: '',
        },
        {
          key: 'custom-report',
          title: 'Custom report',
          description: 'Send a report on your schedule.',
          category: 'Reports',
          tags: [],
          fields: [],
          command: '',
          appUrl: '',
        },
      ],
    })),
    instantiateAutomationBlueprint: vi.fn(async () => ({})),
  };
  window.electronAPI = { oriaCore } as unknown as Window['electronAPI'];

  function Panel() {
    const controller = useOriaCoreCapabilityHubs();
    const { activateHub } = controller;
    useEffect(() => activateHub('cron'), [activateHub]);
    return (
      <CronPanel
        controller={controller}
        language={language}
        onClose={() => {}}
        projects={projects}
      />
    );
  }

  render(<Panel />);
  await screen.findByText(
    language === 'zh'
      ? '默认助手（Chief）暂未配置定时任务'
      : 'No scheduled tasks configured for Default (Chief).'
  );
  fireEvent.click(await screen.findByRole('radio', { name: copy[language].tab }));
  return oriaCore;
}

describe('automation recipes market', () => {
  it.each(['zh', 'en'] as const)('renders all six localized recipes in %s', async (language) => {
    const labels = copy[language];
    await mountMarket(language);
    await screen.findByRole('heading', { name: labels.names[0] });

    expect(screen.getAllByRole('article')).toHaveLength(6);
    for (const [index, name] of labels.names.entries()) {
      const card = within(screen.getByRole('article', { name }));
      expect(card.getByRole('heading', { name })).toBeTruthy();
      expect(card.getByText(labels.schedules[index])).toBeTruthy();
      expect(card.getByRole('button', { name: labels.enable })).toBeTruthy();
      expect((card.getByRole('combobox') as HTMLSelectElement).value).toBe('local');
    }
    expect(screen.getByText(labels.gmail)).toBeTruthy();
  });

  it.each(['zh', 'en'] as const)(
    'sends a Gmail-only prompt when enabled in %s',
    async (language) => {
      const labels = copy[language];
      const api = await mountMarket(language);
      const card = within(await screen.findByRole('article', { name: labels.names[1] }));
      fireEvent.click(card.getByRole('button', { name: labels.enable }));

      await waitFor(() => expect(api.createHubCronJob).toHaveBeenCalledTimes(1));
      const { payload } = api.createHubCronJob.mock.calls[0][0];
      expect(payload.schedule).toBe('0 9,18 * * *');
      expect(payload.deliver).toBe('local');
      expect(payload.prompt).toMatch(/Connector-First/);
      expect(payload.prompt).toMatch(
        /authorized Google Gmail connector exclusively|仅使用已授权的 Google Gmail 连接器/
      );
      expect(payload.prompt).toMatch(
        /unauthorized[^.]*stop[^.]*Settings → Connections & Channels → MCP servers|未授权[^。]*停止[^。]*设置 → 连接与频道 → MCP 服务/
      );
      expect(payload.prompt).toMatch(/no other tool or fallback|禁止使用任何其他工具或备用途径/);
      expect(payload.prompt).not.toMatch(/Mail\.app|osascript/i);
      await card.findByRole('button', { name: /^(已启用|Enabled) ✓$/ });
    }
  );

  it('creates a recipe with the chosen configured target and confirms the saved job', async () => {
    const api = await mountMarket('en', [{ name: 'Oria', rootPath: '/work/oria' }]);
    const selector = screen.getByRole('combobox', { name: 'Profile' });
    await screen.findByRole('option', { name: 'research' });
    fireEvent.change(selector, { target: { value: 'research' } });

    const card = within(await screen.findByRole('article', { name: 'Morning Workspace Brief' }));
    const delivery = card.getByRole('combobox', { name: 'Delivery target' });
    await card.findByRole('option', { name: 'Telegram' });
    expect(card.queryByRole('option', { name: 'Slack' })).toBeNull();
    fireEvent.change(delivery, { target: { value: 'telegram' } });
    expect(delivery.parentElement?.querySelector('[data-brand-icon="telegram"]')).toBeTruthy();
    // Keep the post-save inventory refresh pending to verify immediate confirmation.
    api.listHubCronJobs.mockImplementationOnce(() => new Promise<HubCronJob[]>(() => {}));
    fireEvent.click(card.getByRole('button', { name: 'Enable' }));

    await card.findByRole('button', { name: 'Enabled ✓' });
    expect(api.getCronDeliveryTargets).toHaveBeenLastCalledWith({ profile: 'research' });
    expect(api.createHubCronJob).toHaveBeenCalledExactlyOnceWith({
      profile: 'research',
      payload: {
        name: 'Morning Workspace Brief',
        schedule: '0 9 * * 1-5',
        prompt:
          'Use read-only Git commands with --no-optional-locks and file reads in the configured local workspace. Summarize recent commits, the working tree, and actionable TODOs with file references. If no workspace is available, report that and stop. Do not access the network or change the host. Write in English.',
        deliver: 'telegram',
        workdir: '/work/oria',
      },
    });
    expect(delivery).toHaveProperty('value', 'telegram');
    fireEvent.click(screen.getByRole('radio', { name: 'Jobs' }));
    expect(await screen.findByText('Morning Workspace Brief')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Templates' }));
    expect(
      within(screen.getByRole('article', { name: 'Morning Workspace Brief' })).getByRole('button', {
        name: 'Enabled ✓',
      })
    ).toHaveProperty('disabled', true);
  });

  it('allows retry when creation fails and confirms only a successful save', async () => {
    const api = await mountMarket('en');
    api.createHubCronJob.mockRejectedValueOnce(new Error('Temporary create failure'));
    const card = within(await screen.findByRole('article', { name: 'Nightly Memory Distill' }));
    fireEvent.click(card.getByRole('button', { name: 'Enable' }));

    await screen.findByText('Temporary create failure');
    expect(card.queryByRole('button', { name: 'Enabled ✓' })).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'Enable' }));
    await card.findByRole('button', { name: 'Enabled ✓' });
    expect(api.createHubCronJob).toHaveBeenCalledTimes(2);
  });

  it('lets users configure the daily briefing without creating anything until they confirm', async () => {
    const api = await mountMarket('zh');
    expect(await screen.findByText('晨间简报')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '设置晨间简报' }));
    const time = screen.getByLabelText(/运行时间/);
    expect(time).toHaveProperty('value', '08:00');
    expect(screen.getByLabelText(/投递目标.*必填/)).toHaveProperty('value', 'local');
    fireEvent.change(time, { target: { value: '07:35' } });
    fireEvent.change(screen.getByLabelText(/投递目标.*必填/), { target: { value: 'telegram' } });
    expect(api.instantiateAutomationBlueprint).not.toHaveBeenCalled();
    expect(api.createHubCronJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));
    await waitFor(() =>
      expect(api.instantiateAutomationBlueprint).toHaveBeenCalledExactlyOnceWith({
        profile: null,
        blueprint: 'morning-brief',
        values: { time: '07:35', deliver: 'telegram' },
      })
    );
  });

  it('keeps runtime blueprints available through their existing gallery and form', async () => {
    const api = await mountMarket('en');
    await screen.findByText('Custom report');
    fireEvent.click(screen.getByRole('button', { name: 'Set up morning briefing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.instantiateAutomationBlueprint).not.toHaveBeenCalled();

    const gallery = document.querySelector<HTMLElement>('[data-oria-core-blueprint-gallery]')!;
    fireEvent.click(within(gallery).getByRole('button', { name: 'Instantiate' }));
    expect(document.querySelector('[data-oria-core-blueprint-form]')).toBeTruthy();
    expect(document.querySelector('[data-oria-core-blueprint-instantiate]')).toBeTruthy();
  });
});
