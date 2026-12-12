import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AutomationManagementSection } from '../../src/features/automation-management/ui/AutomationManagementSection';
import { ManualComposerModal } from '../../src/features/automation-management/ui/ManualComposerModal';
import {
  getAutomationLabels,
  type AutomationFormState,
  type AutomationItem,
} from '../../src/features/automation-management';
import type { AppSettings } from '../../src/types';

const labels = getAutomationLabels('en');

const mockAppSettings: AppSettings = {
  theme: 'auto',
  language: 'en',
  modelProvider: 'anthropic',
  modelName: 'claude-sonnet-4-20250514',
  temperature: 0.7,
  maxTokens: 4096,
  modelIntelligence: 'standard',
  modelSpeed: 'standard',
  modelThinkingMode: 'auto',
  userName: 'User',
  userAvatar: 'default',
  reduceMotion: false,
  showProjectsInSidebar: true,
  showChatGroupTitleInSidebar: true,
  inAppNotifications: true,
  systemNotifications: true,
  permissionMode: 'cautious',
  guardianMode: 'standard',
  urlApprovalMode: 'ask-for-new',
  allowedOrigins: [],
  downloadApprovalMode: 'ask-for-new-host',
  shellConfirmation: true,
  fileWriteConfirmation: true,
  telemetryEnabled: false,
  memoryEnabled: true,
  contextSyncEnabled: true,
  autoApproveReadOnly: true,
  worktreeIsolation: false,
  showLineNumbers: true,
  threadDetailLevel: 'normal',
  projectInstructions: '',
  commandExecutorConfig: { maxConcurrent: 3, defaultTimeout: 300000, sandboxMode: true },
  appServerEnabled: false,
  appServerPort: 4193,
  wslPathAutoConvert: false,
};

const todayAtSeven = new Date();
todayAtSeven.setHours(7, 0, 0, 0);

const activeAutomation: AutomationItem = {
  id: 'auto-active',
  name: 'Daily bug scan',
  description: 'Check the workspace for regressions.',
  command: 'echo scan',
  agentPrompt: 'Scan the current project for likely regressions.',
  enabled: true,
  schedule: 'rrule',
  rrule: 'FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH,FR,SA;BYHOUR=9;BYMINUTE=0',
  createdAt: '2026-06-01T08:00:00.000Z',
  updatedAt: '2026-06-01T08:00:00.000Z',
  nextRunAt: '2026-06-01T09:00:00.000Z',
  status: 'success',
  runHistory: [
    {
      id: 'run-1',
      startedAt: todayAtSeven.toISOString(),
      finishedAt: new Date(todayAtSeven.getTime() + 60_000).toISOString(),
      status: 'success',
      output: 'ok',
    },
  ],
};

const pausedAutomation: AutomationItem = {
  id: 'auto-paused',
  name: 'Weekly release notes',
  description: 'Prepare release notes.',
  command: 'echo notes',
  enabled: false,
  schedule: 'rrule',
  rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=9;BYMINUTE=0',
  createdAt: '2026-06-01T08:00:00.000Z',
  updatedAt: '2026-06-01T08:00:00.000Z',
  status: 'pending',
  runHistory: [],
};

const emptyForm: AutomationFormState = {
  id: '',
  name: '',
  description: '',
  command: '',
  agentPrompt: '',
  enabled: true,
  schedule: 'rrule',
  intervalMinutes: '60',
  cronExpression: '',
  rrule: 'FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH,FR,SA;BYHOUR=9;BYMINUTE=0',
  heartbeat: '',
  triggers: [],
};

function renderPanel(overrides: Partial<Parameters<typeof AutomationManagementSection>[0]> = {}) {
  return renderToStaticMarkup(
    <AutomationManagementSection
      t={labels}
      appSettings={mockAppSettings}
      automations={[activeAutomation, pausedAutomation]}
      automationError=""
      isAutomationFormOpen={false}
      setIsAutomationFormOpen={vi.fn()}
      automationForm={emptyForm}
      setAutomationForm={vi.fn()}
      isAutomationActioning={false}
      setAutomationError={vi.fn()}
      openAutomationForm={vi.fn()}
      saveAutomation={vi.fn(async () => undefined)}
      runAutomation={vi.fn(async () => undefined)}
      removeAutomation={vi.fn(async () => undefined)}
      setAutomationEnabled={vi.fn(async () => undefined)}
      isAutomationInitialLoading={false}
      isAutomationStale={false}
      automationReadError=""
      retryAutomations={vi.fn(async () => undefined)}
      {...overrides}
    />
  );
}

describe('Codex-style automation management panel', () => {
  it('renders an explicit initial loading state before the first registry snapshot', () => {
    const html = renderPanel({
      automations: [],
      isAutomationInitialLoading: true,
    });

    expect(html).toContain('data-automation-read-state="initial-loading"');
    expect(html).toContain('Loading automations');
    expect(html).not.toContain('Create your first scheduled task');
  });

  it('keeps the last registry visible when refresh fails and offers retry', () => {
    const html = renderPanel({
      isAutomationStale: true,
      automationReadError: 'Registry temporarily unavailable',
    });

    expect(html).toContain('Daily bug scan');
    expect(html).toContain('data-automation-read-state="stale"');
    expect(html).toContain('Registry temporarily unavailable');
    expect(html).toContain('Retry');
  });

  it('shows a retryable error when the first registry read fails', () => {
    const html = renderPanel({
      automations: [],
      automationReadError: 'Registry could not be loaded',
    });

    expect(html).toContain('data-automation-read-state="error"');
    expect(html).toContain('Registry could not be loaded');
    expect(html).toContain('Retry');
    expect(html).not.toContain('Create your first scheduled task');
  });

  it('keeps manual automation help truthful about standalone ownership', () => {
    const renderHelp = (language: 'en' | 'zh') =>
      renderToStaticMarkup(
        <ManualComposerModal
          t={getAutomationLabels(language)}
          appSettings={{ ...mockAppSettings, language }}
          automationForm={emptyForm}
          setAutomationForm={vi.fn()}
          isAutomationActioning={false}
          canSaveAutomation={false}
          helpAnchor={{ left: 16, bottom: 16 }}
          setHelpAnchor={vi.fn()}
          toolbarMenuId={null}
          setToolbarMenuId={vi.fn()}
          scheduleMenuOpen={false}
          setScheduleMenuOpen={vi.fn()}
          onSave={vi.fn()}
          onClose={vi.fn()}
          onOpenTemplates={vi.fn()}
        />
      );
    const englishHtml = renderHelp('en');
    const chineseHtml = renderHelp('zh');

    expect(englishHtml).toContain('Add a clear title and the task to run on schedule.');
    expect(englishHtml.toLowerCase()).not.toContain('project');
    expect(chineseHtml).toContain('填写一个清晰标题和要按计划执行的任务。');
    expect(chineseHtml).not.toContain('项目');
  });

  it('renders the Codex split list and details rail', () => {
    const html = renderPanel();

    expect(html).toContain('Current');
    expect(html).toContain('Paused');
    expect(html).toContain('Daily bug scan');
    expect(html).toContain('Weekly release notes');
    expect(html).toContain('Daily at');
    expect(html).toContain('Active');
    expect(html).toContain('Local');
    expect(html).not.toContain('Local project');
    expect(html).not.toContain('Worktree');
    expect(html).not.toContain('Select project');
    expect(html).toContain('Previous runs');
    expect(html).toContain('Today at');
    // Inline detail facts (single-column layout, no separate details rail)
    expect(html).toContain('Status');
    expect(html).toContain('Repeats');
    expect(html).toContain('Next run');
    expect(html).toContain('Last run');
    expect(html).toContain('Model');
    expect(html).toContain('Reasoning');
    expect(html).toContain('Scheduled');
    expect(html).toContain('max-w-[760px]');
    expect(html).not.toContain('Success');
    expect(html).not.toContain('>Edit</button>');
    expect(html).not.toContain('Filter');
    // 'Runs in' / 'Project' rail labels only appear in the creation form, not the list view
    expect(html).not.toContain('Runs in');
  });

  it('keeps creation focused on title and prompt with compact bottom controls', () => {
    const html = renderPanel({
      isAutomationFormOpen: true,
      automations: [],
      automationForm: emptyForm,
    });

    expect(html).toContain('Scheduled task name');
    expect(html).toContain('Prompt Oria to do something on a schedule');
    expect(html).toContain('Runs in');
    expect(html).not.toContain('Project');
    expect(html).not.toContain('Local project');
    expect(html).not.toContain('Worktree');
    expect(html).not.toContain('Select project');
    expect(html).toContain('Repeats');
    expect(html).toContain('Daily');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('>Hourly</');
    expect(html).not.toContain('>Weekdays</');
    expect(html).not.toContain('>Weekly</');
    expect(html).not.toContain('>Custom</');
    expect(html).toContain('Model');
    expect(html).toContain('Reasoning');
    expect(html).toContain('flex shrink-0 flex-wrap items-center gap-2 border-t');
    expect(html).toContain('p-5');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('Command');
    expect(html).not.toContain('Manual');
    expect(html).not.toContain('Cron');
    expect(html).not.toContain('Status');
    expect(html).not.toContain('Description');
  });

  it('saves a scheduled Agent definition paused and marks authorization as required', () => {
    const html = renderPanel({
      isAutomationFormOpen: true,
      automations: [],
      automationForm: {
        ...emptyForm,
        name: 'Scheduled Agent review',
        agentPrompt: 'Review the current workspace for regressions.',
        schedule: 'rrule',
      },
    });

    expect(html).toContain('data-automation-authorization-required="scheduled-agent"');
    expect(html).toContain(
      'This definition will be saved paused. Authorize it in Scheduled, then enable it explicitly.'
    );
    expect(html).toMatch(/<button[^>]*type="submit"(?![^>]*disabled="")[^>]*>\s*Save\s*<\/button>/);
  });

  it('shows Codex-style suggested automations in the empty state', () => {
    const html = renderPanel({
      automations: [],
      isAutomationFormOpen: false,
    });

    // Empty state shows the illustration, a heading, and a compact row of
    // suggested-automation chips (the full template library lives behind "View templates").
    expect(html).toContain('Create your first scheduled task');
    expect(html).toContain('flex flex-wrap items-center justify-center gap-2');
    expect(html).toContain('Daily bug scan');
    expect(html).toContain('Weekly release notes');
    expect(html).toContain('Nightly CI report');
    expect(html).not.toContain('Scheduled task name'); // creation form not open
    expect(html).not.toContain('rounded-2xl');
    expect(html).not.toContain('min-[640px]:grid-cols-2');
  });

  it('formats RRULE schedules as readable Codex-style labels', () => {
    const html = renderPanel({
      automations: [
        {
          ...activeAutomation,
          schedule: 'rrule',
          rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=9;BYMINUTE=0',
        },
      ],
    });

    expect(html).toContain('Fridays at');
    expect(html).not.toContain('FREQ=WEEKLY');
  });

  it('formats interval schedules with compact Codex-style summaries', () => {
    const html = renderPanel({
      automations: [
        {
          ...activeAutomation,
          schedule: 'rrule',
          rrule: 'FREQ=HOURLY;INTERVAL=2;BYMINUTE=0;BYDAY=MO,TU,WE,TH,FR',
        },
      ],
    });

    expect(html).toContain('Every 2h');
    expect(html).not.toContain('Every 2 hours');
  });
});
