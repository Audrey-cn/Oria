import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { getAutomationLabels } from '../../src/features/automation-management/model/i18n';
import type {
  AutomationFormState,
  AutomationItem,
} from '../../src/features/automation-management/model/types';
import { AutomationManagementSection } from '../../src/features/automation-management/ui/AutomationManagementSection';
import { ProjectAutomationAuthorizationCard } from '../../src/features/automation-management/ui/ProjectAutomationAuthorizationCard';
import { AutomationTemplateBrowser } from '../../src/features/automation-management/ui/AutomationTemplateBrowser';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import { SkillsAndPluginsHub } from '../../src/widgets/codex-shell/ui/SkillsAndPluginsHub';
import { resolveAutomationProjectContext } from '../../src/modules/chat-shell/components/ChatShell.utils';
import type { AppSettings } from '../../src/types';

const settings: AppSettings = {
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

const project = {
  projectId: 'project-1',
  projectName: 'New CC',
  workspaceRoot: '/workspace/new-cc',
};

const emptyForm: AutomationFormState = {
  id: '',
  name: '',
  description: '',
  command: '',
  agentPrompt: '',
  modelProvider: '',
  modelName: '',
  modelIntelligence: 'standard',
  modelSpeed: 'standard',
  modelThinkingMode: 'auto',
  enabled: true,
  schedule: 'manual',
  intervalMinutes: '60',
  cronExpression: '',
  rrule: '',
  heartbeat: '',
  triggers: [],
};

const automations: AutomationItem[] = [
  {
    id: 'active-1',
    name: 'Daily scan',
    description: 'Scan the project.',
    command: 'echo scan',
    enabled: true,
    schedule: 'rrule',
    rrule: 'FREQ=DAILY;BYHOUR=9',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    status: 'success',
    runHistory: [{ id: 'run-1', startedAt: '2026-08-02T00:00:00.000Z', status: 'success' }],
  },
  {
    id: 'paused-1',
    name: 'Weekly notes',
    description: 'Draft notes.',
    command: 'echo notes',
    enabled: false,
    schedule: 'manual',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    status: 'pending',
    runHistory: [],
  },
];

function renderSection(items: AutomationItem[], isAutomationFormOpen = false) {
  return renderToStaticMarkup(
    <AutomationManagementSection
      t={getAutomationLabels('en')}
      appSettings={settings}
      automationProject={project}
      automations={items}
      automationError=""
      isAutomationFormOpen={isAutomationFormOpen}
      setIsAutomationFormOpen={vi.fn()}
      automationForm={emptyForm}
      setAutomationForm={vi.fn()}
      isAutomationActioning={false}
      setAutomationError={vi.fn()}
      openAutomationForm={vi.fn()}
      saveAutomation={vi.fn(async () => true)}
      runAutomation={vi.fn(async () => undefined)}
      removeAutomation={vi.fn(async () => undefined)}
      setAutomationEnabled={vi.fn(async () => undefined)}
    />
  );
}

describe('Scheduled authorization integration', () => {
  it('shows the canonical session workspace instead of the parent project root', () => {
    expect(
      resolveAutomationProjectContext({
        session: {
          projectId: 'project-1',
          workspaceRoot: '/workspace/new-cc/.worktrees/task-1',
        },
        project: {
          id: 'project-1',
          name: 'New CC',
          rootPath: '/workspace/new-cc',
        },
      })
    ).toEqual({
      projectId: 'project-1',
      projectName: 'New CC',
      workspaceRoot: '/workspace/new-cc/.worktrees/task-1',
    });

    expect(
      resolveAutomationProjectContext({
        session: { projectId: undefined, workspaceRoot: undefined },
        project: undefined,
      })
    ).toBeNull();
  });

  it('keeps project-scoped authorization available from the unified capability center', () => {
    const html = renderToStaticMarkup(
      <SkillsAndPluginsHub
        settings={settings}
        initialPage="automations"
        sessionId="session-1"
        automationProject={project}
        onClose={vi.fn()}
      />
    );

    expect(html).toContain('data-capability-hub-page="automations"');
    expect(html).toContain('data-codex-browse-tab="automations"');
    expect(html).toContain('Scheduled');
    expect(html).toContain('New CC');
    expect(html).toContain('/workspace/new-cc');
    expect(html).toContain('data-automation-management-layout="settings"');
  });

  it('keeps Settings as a capability row instead of a second authorization surface', () => {
    const html = renderToStaticMarkup(
      <SettingsPanel
        isOpen
        inline
        initialSection="automations"
        settings={settings}
        automationProject={project}
        onClose={vi.fn()}
        onUpdate={vi.fn()}
        onOpenCapabilityHub={vi.fn()}
      />
    );

    expect(html).toContain('data-settings-tab="automations"');
    expect(html).not.toContain('data-automation-authorization-state');
    expect(html).not.toContain('data-automation-management-layout');
  });

  it('keeps capability pages reachable through the grouped Settings navigation', () => {
    const html = renderToStaticMarkup(
      <SettingsPanel
        isOpen
        inline
        initialSection="capabilities"
        settings={settings}
        onClose={vi.fn()}
        onUpdate={vi.fn()}
        onOpenCapabilityHub={vi.fn()}
      />
    );

    expect(html).toContain('data-settings-nav-item="skills-plugins"');
    // MCP now belongs to Connections & Channels.
    expect(html).not.toContain('data-settings-nav-item="mcp"');
    expect(html).toContain('data-settings-tab="skills-plugins"');
    expect(html).toContain('data-settings-nav-item="agent-channels"');
    expect(html).toContain('data-settings-tab="automations"');
    expect(html).not.toContain('data-automation-management-layout');
  });

  it('places authorization before registry-derived definition and Inbox status', () => {
    const html = renderSection(automations);
    const authorizationIndex = html.indexOf('data-automation-authorization-state');
    const summaryIndex = html.indexOf('data-scheduled-status-summary');
    const definitionIndex = html.indexOf('Daily scan');

    expect(authorizationIndex).toBeGreaterThanOrEqual(0);
    expect(summaryIndex).toBeGreaterThan(authorizationIndex);
    expect(definitionIndex).toBeGreaterThan(summaryIndex);
    expect(html).toContain('1 active · 1 paused');
    expect(html).toContain('Run results and attention appear in Inbox.');
    expect(html).not.toContain('2 successful runs');
  });

  it('uses the Settings panel hierarchy without a second oversized page header', () => {
    const html = renderSection(automations);

    expect(html).toContain('data-automation-management-layout="settings"');
    expect(html).not.toContain('<h1');
    expect(html).not.toContain('text-[30px]');
    expect(html).not.toContain('text-[17px]');
    expect(html).toContain('text-sm');
    expect(html).toContain('text-xs');
  });

  it('keeps the editor and template browser on the same Settings typography scale', () => {
    const editorHtml = renderSection(automations, true);
    const templatesHtml = renderToStaticMarkup(
      <AutomationTemplateBrowser
        t={getAutomationLabels('en')}
        automationError=""
        onBack={vi.fn()}
        onSelectTemplate={vi.fn()}
      />
    );

    expect(editorHtml).toContain('data-automation-editor-layout="settings"');
    expect(templatesHtml).toContain('data-automation-template-layout="settings"');
    expect(editorHtml).not.toContain('text-[28px]');
    expect(templatesHtml).not.toContain('text-[28px]');
    expect(editorHtml).not.toContain('text-[');
    expect(templatesHtml).not.toContain('text-[');
    expect(editorHtml).not.toContain('<h1');
    expect(templatesHtml).not.toContain('<h1');
  });

  it('keeps authorization and zero-definition status visible before the empty state', () => {
    const html = renderSection([]);

    expect(html).toContain('data-automation-authorization-state="unavailable"');
    expect(html).toContain('0 active · 0 paused');
    expect(html).toContain('Create your first scheduled task');
  });

  it('renders exact unattended scope and states that Full access is not background consent', () => {
    const html = renderToStaticMarkup(
      <ProjectAutomationAuthorizationCard
        t={getAutomationLabels('en')}
        project={project}
        state={{
          snapshot: {
            state: 'active',
            projectId: project.projectId,
            projectName: project.projectName,
            workspaceRoot: project.workspaceRoot,
            availableCapabilities: [],
            grantedCapabilityIds: [],
            grants: [
              {
                grantId: 'grant-exact',
                capabilityIds: ['automation-1:shell'],
                grantedAt: '2026-08-04T00:00:00.000Z',
                expiresAt: '2026-08-05T00:00:00.000Z',
                surfaces: ['shell'],
                targets: ['tool:run_commands', 'command:curl https://example.com/api'],
                origins: ['https://example.com'],
                createdBy: 'user:session-1',
                policyVersion: 'newcc-permission-v1',
                policyFingerprint: 'fingerprint-1',
              },
            ],
            revocationTargets: [
              { id: 'grant-exact', label: 'Exact Shell grant', grantIds: ['grant-exact'] },
            ],
          },
          selectedCapabilityIds: [],
          previews: [],
          expiryHours: 24,
          confirmationOpen: false,
          busy: null,
          error: '',
        }}
        onToggleCapability={vi.fn()}
        onExpiryChange={vi.fn()}
        onOpenConfirmation={vi.fn()}
        onCloseConfirmation={vi.fn()}
        onGrant={vi.fn()}
        onRevoke={vi.fn()}
      />
    );

    expect(html).toContain(
      'Background tasks require separate authorization. Each action needs a matching, active grant.'
    );
    expect(html).toContain('shell');
    expect(html).toContain('tool:run_commands');
    expect(html).toContain('command:curl https://example.com/api');
    expect(html).toContain('https://example.com');
    expect(html).toContain('newcc-permission-v1');
    expect(html).toContain('fingerprint-1');
    expect(html).toContain('Revoke Exact Shell grant');
  });
});
