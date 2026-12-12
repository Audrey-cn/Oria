export { AutomationFact, SettingsRailRow } from './AutomationPrimitives';
import { useMemo, type Dispatch, type SetStateAction } from 'react';
import { ChevronDown, MessageSquare, Pencil } from 'lucide-react';
import type { AppSettings } from '../../../types';
import {
  useAutomationAuthorization,
  useAutomationModelSource,
  requiresUnattendedAuthorization,
  type AutomationFormState,
  type AutomationItem,
  type AutomationProjectContext,
} from '../model';
import { useAutomationUiState } from '../model/useAutomationUiState';
import { ManualComposerModal } from './ManualComposerModal';
import { AutomationTemplateBrowser } from './AutomationTemplateBrowser';
import { AutomationFormPanel } from './AutomationFormPanel';
import { AutomationListRows } from './AutomationListRows';
import { ProjectAutomationAuthorizationCard } from './ProjectAutomationAuthorizationCard';

interface AutomationManagementSectionProps {
  t: Record<string, string>;
  appSettings: AppSettings;
  automationProject?: AutomationProjectContext | null;
  sessionId?: string;
  automations: AutomationItem[];
  automationError: string;
  automationReadError?: string;
  isAutomationInitialLoading?: boolean;
  isAutomationStale?: boolean;
  retryAutomations?: () => Promise<void>;
  isAutomationFormOpen: boolean;
  setIsAutomationFormOpen: Dispatch<SetStateAction<boolean>>;
  automationForm: AutomationFormState;
  setAutomationForm: Dispatch<SetStateAction<AutomationFormState>>;
  isAutomationActioning: boolean;
  setAutomationError: Dispatch<SetStateAction<string>>;
  openAutomationForm: (automation?: AutomationItem) => void;
  saveAutomation: () => Promise<boolean>;
  runAutomation: (id: string) => Promise<void>;
  removeAutomation: (id: string) => Promise<void>;
  setAutomationEnabled: (id: string, enabled: boolean) => Promise<void>;
  healthStatuses?: Record<string, 'healthy' | 'stale' | 'dead'>;
  onCreateWithChat?: (prompt: string) => void | Promise<void>;
}

export function AutomationManagementSection({
  t,
  appSettings,
  automationProject = null,
  sessionId,
  automations,
  automationError,
  automationReadError = '',
  isAutomationInitialLoading = false,
  isAutomationStale = false,
  retryAutomations,
  isAutomationFormOpen,
  setIsAutomationFormOpen,
  automationForm,
  setAutomationForm,
  isAutomationActioning,
  setAutomationError,
  openAutomationForm,
  saveAutomation,
  runAutomation,
  removeAutomation,
  setAutomationEnabled,
  healthStatuses = {},
  onCreateWithChat,
}: AutomationManagementSectionProps) {
  const modelSource = useAutomationModelSource();
  const authorizationCapabilities = useMemo(
    () =>
      automations.filter(requiresUnattendedAuthorization).map((automation) => {
        const capability = automation.agentPrompt ? ('agent-prompt' as const) : ('shell' as const);
        return {
          id: `${automation.id}:${capability}`,
          label: automation.name,
          description: automation.agentPrompt
            ? t.automationAuthorizationAgentPromptCapability ||
              'Run this scheduled Agent prompt without another confirmation.'
            : t.automationAuthorizationShellCapability ||
              'Run this scheduled shell command without another confirmation.',
          automationId: automation.id,
          capability,
          ...(automation.lastAuthorizationReason
            ? { inactiveReason: automation.lastAuthorizationReason }
            : {}),
        };
      }),
    [
      automations,
      t.automationAuthorizationAgentPromptCapability,
      t.automationAuthorizationShellCapability,
    ]
  );
  const authorization = useAutomationAuthorization({
    enabled: true,
    project: automationProject,
    sessionId,
    capabilities: authorizationCapabilities,
  });
  const ui = useAutomationUiState({
    t,
    appSettings,
    automations,
    setIsAutomationFormOpen,
    automationForm,
    setAutomationForm,
    setAutomationError,
    openAutomationForm,
    saveAutomation,
    modelSource,
    onCreateWithChat,
  });

  const authorizationCard = (
    <ProjectAutomationAuthorizationCard
      t={t}
      project={automationProject}
      state={authorization.state}
      onToggleCapability={authorization.toggleCapability}
      onExpiryChange={authorization.setExpiryHours}
      onOpenConfirmation={authorization.openConfirmation}
      onCloseConfirmation={authorization.closeConfirmation}
      onGrant={() => void authorization.grant()}
      onRevoke={(targetId) => void authorization.revoke(targetId)}
    />
  );
  const definitionStatus = (t.automationDefinitionsStatus || '{active} active · {paused} paused')
    .replace('{active}', String(ui.activeAutomations.length))
    .replace('{paused}', String(ui.pausedAutomations.length));
  const scheduledStatusSummary = (
    <div
      data-scheduled-status-summary
      className="flex gap-4 rounded-lg border border-border bg-control/40 px-4 py-3 max-sm:flex-col"
    >
      <div className="min-w-0 flex-1">
        <div className="text-xs font-medium uppercase tracking-wide text-text-500">
          {t.automationDefinitionsTitle || 'Scheduled definitions'}
        </div>
        <div className="mt-1 text-sm font-medium text-text-100">{definitionStatus}</div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-xs font-medium uppercase tracking-wide text-text-500">
          {t.automationRunsTitle || 'Runs'}
        </div>
        <div className="mt-1 text-sm text-text-300">
          {t.automationRunsInboxStatus || 'Run results and attention appear in Inbox.'}
        </div>
      </div>
    </div>
  );

  const createMenu = onCreateWithChat ? (
    <div
      className="absolute right-0 top-9 z-menu w-[238px] rounded-lg border border-border-subtle bg-panel p-1.5 shadow-popover"
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        onClick={ui.startCreateWithChat}
        className="flex h-9 w-full items-center gap-3 rounded-md px-3 text-left text-base font-medium text-text-100 hover:bg-control"
      >
        <MessageSquare size={17} className="text-text-400" />
        {t.automationCreateWithChat || '通过聊天创建'}
      </button>
      <button
        type="button"
        onClick={() => ui.openManualComposer()}
        className="flex h-9 w-full items-center gap-3 rounded-md px-3 text-left text-base font-medium text-text-100 hover:bg-control"
      >
        <Pencil size={17} className="text-text-400" />
        {t.automationCreateManually || '手动创建'}
      </button>
    </div>
  ) : null;

  const headerActions = (
    <div className="flex shrink-0 items-center gap-2">
      <button
        type="button"
        onClick={() => {
          ui.setIsTemplateBrowserOpen(true);
          ui.setIsCreateMenuOpen(false);
        }}
        className="inline-flex h-8 items-center rounded-md border border-border bg-panel px-3 text-sm font-medium text-text-200 hover:bg-control-hover"
      >
        {t.automationViewTemplates || '查看模板'}
      </button>
      {onCreateWithChat ? (
        <div className="relative">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              ui.setIsCreateMenuOpen((current) => !current);
            }}
            className="inline-flex h-8 items-center gap-2 rounded-md bg-text-100 px-3 text-sm font-medium text-app hover:opacity-90"
          >
            {t.automationCreateWithChat || '通过聊天创建'}
            <ChevronDown size={16} />
          </button>
          {ui.isCreateMenuOpen ? createMenu : null}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => ui.openManualComposer()}
          className="inline-flex h-8 items-center rounded-md bg-text-100 px-3 text-sm font-medium text-app hover:opacity-90"
        >
          {t.automationCreateManually || '手动创建'}
        </button>
      )}
    </div>
  );

  const manualComposerModal = ui.isManualComposerOpen ? (
    <ManualComposerModal
      t={t}
      appSettings={appSettings}
      automationForm={automationForm}
      setAutomationForm={setAutomationForm}
      isAutomationActioning={isAutomationActioning}
      canSaveAutomation={ui.canSaveAutomation}
      helpAnchor={ui.helpAnchor}
      setHelpAnchor={ui.setHelpAnchor}
      toolbarMenuId={ui.toolbarMenuId}
      setToolbarMenuId={ui.setToolbarMenuId}
      scheduleMenuOpen={ui.scheduleMenuOpen}
      setScheduleMenuOpen={ui.setScheduleMenuOpen}
      onSave={() => void ui.saveManualComposer()}
      onClose={ui.closeManualComposer}
      onOpenTemplates={() => {
        ui.setIsManualComposerOpen(false);
        ui.setIsTemplateBrowserOpen(true);
      }}
    />
  ) : null;

  const readStatus = isAutomationInitialLoading
    ? 'initial-loading'
    : isAutomationStale
      ? 'stale'
      : automationReadError
        ? 'error'
        : null;
  const readStatusBanner = readStatus ? (
    <div
      data-automation-read-state={readStatus}
      className="flex items-center justify-between gap-3 rounded-md border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning"
    >
      <span>
        {isAutomationInitialLoading
          ? t.automationLoading || 'Loading automations…'
          : automationReadError || t.automationFetchError || 'Automation data may be stale.'}
      </span>
      {!isAutomationInitialLoading && retryAutomations ? (
        <button
          type="button"
          onClick={() => void retryAutomations()}
          className="shrink-0 font-medium text-text-200 hover:text-text-100"
        >
          {t.retry || 'Retry'}
        </button>
      ) : null}
    </div>
  ) : null;

  if (ui.isTemplateBrowserOpen && !isAutomationFormOpen) {
    return (
      <section className="relative flex min-h-[480px] flex-col overflow-hidden bg-panel">
        {manualComposerModal}
        <AutomationTemplateBrowser
          t={t}
          automationError={automationError}
          onBack={() => ui.setIsTemplateBrowserOpen(false)}
          onSelectTemplate={ui.createAutomationFromTemplate}
        />
      </section>
    );
  }

  if (isAutomationFormOpen) {
    return (
      <AutomationFormPanel
        t={t}
        appSettings={appSettings}
        automations={automations}
        automationForm={automationForm}
        setAutomationForm={setAutomationForm}
        automationError={automationError}
        isAutomationActioning={isAutomationActioning}
        canSaveAutomation={ui.canSaveAutomation}
        toolbarMenuId={ui.toolbarMenuId}
        setToolbarMenuId={ui.setToolbarMenuId}
        scheduleMenuOpen={ui.scheduleMenuOpen}
        setScheduleMenuOpen={ui.setScheduleMenuOpen}
        closeAutomationForm={ui.closeAutomationForm}
        editAutomation={ui.editAutomation}
        createAutomationFromTemplate={ui.createAutomationFromTemplate}
        saveAutomation={saveAutomation}
      />
    );
  }

  return (
    <section
      data-automation-management-layout="settings"
      className="relative mx-auto w-full max-w-[760px] space-y-4 py-1"
    >
      {manualComposerModal}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-4">
        <p className="max-w-xl text-sm leading-6 text-text-400">
          {t.automationsEmptyCodexSubtitle || '按计划或按需运行聊天。'}
          <button
            type="button"
            className="ml-1 text-accent hover:text-accent-hover"
            onClick={() => ui.setIsTemplateBrowserOpen(true)}
          >
            {t.learnMore || '了解更多'}
          </button>
        </p>
        {headerActions}
      </div>

      {readStatusBanner}
      {automationError && !readStatus ? (
        <div className="rounded-md border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning">
          {automationError}
        </div>
      ) : null}

      {authorizationCard}
      {scheduledStatusSummary}

      {automations.length === 0 ? (
        !readStatus ? (
          <div className="rounded-lg border border-dashed border-border bg-control/25 px-4 py-7 text-center">
            <h3 className="text-base font-medium text-text-100">
              {t.automationEmptyTitle || '创建首个自动化'}
            </h3>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {ui.quickTemplates.map((template) => {
                const TemplateIcon = template.icon;
                return (
                  <button
                    key={template.id}
                    type="button"
                    onClick={() => ui.createAutomationFromTemplate(template)}
                    className="inline-flex h-8 items-center gap-2 rounded-md border border-border bg-panel px-3 text-sm font-medium text-text-200 hover:bg-control-hover"
                  >
                    <TemplateIcon size={15} className="text-text-500" />
                    {t[template.nameKey] || template.nameFallback}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null
      ) : (
        <div className="space-y-4 rounded-lg border border-border bg-panel p-3">
          <AutomationListRows
            t={t}
            appSettings={appSettings}
            modelSource={modelSource}
            items={ui.activeAutomations}
            selectedAutomation={ui.selectedAutomation}
            healthStatuses={healthStatuses}
            rowMenuId={ui.rowMenuId}
            setRowMenuId={ui.setRowMenuId}
            selectAutomation={ui.selectAutomation}
            editAutomation={ui.editAutomation}
            runAutomation={runAutomation}
            removeAutomation={removeAutomation}
            setAutomationEnabled={setAutomationEnabled}
          />
          <AutomationListRows
            t={t}
            appSettings={appSettings}
            modelSource={modelSource}
            items={ui.pausedAutomations}
            isPausedSection
            selectedAutomation={ui.selectedAutomation}
            healthStatuses={healthStatuses}
            rowMenuId={ui.rowMenuId}
            setRowMenuId={ui.setRowMenuId}
            selectAutomation={ui.selectAutomation}
            editAutomation={ui.editAutomation}
            runAutomation={runAutomation}
            removeAutomation={removeAutomation}
            setAutomationEnabled={setAutomationEnabled}
          />
        </div>
      )}
    </section>
  );
}
