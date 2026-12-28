import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  lazy,
  Suspense,
  type ComponentProps,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { ArrowRight } from 'lucide-react';

import { Button } from '../../../shared/ui';
import { createSettingsModuleLoader } from '../../../shared/lib/settingsModuleLoader';
import { SettingsDisclosureCard } from '../../../shared/ui/SettingsPage';
import { OriaCoreChannelsSettingsSection } from '../../../features/oria-channels';
import { DaemonSettingsCard } from './DaemonSettingsCard';
import {
  OriaCoreModelManagementSection,
  ModelManagementSection,
  useModelManagement,
  type OriaCoreModelCenterController,
} from '../../../features/model-management';
import { PermissionSettingsSection } from '../../../features/permission-settings';
import {
  ArchivedConversationManager,
  NotificationsSection,
  ShortcutsSettingsSection,
} from '../../../features/settings-maintenance';
import type { AppSettings } from '../../../types';
import type {
  CapabilityCenterPage,
  SettingsAvailability,
  SettingsPanelProps,
  SettingsSectionLifecycle,
  SettingsView,
} from '../model/types';
import { EnvCredentialsSection } from './EnvCredentialsSection';
import { MemorySettingsSection, LocalDataSettingsSection } from './MemorySettingsSection';
import { RuntimeSettingsSection } from './RuntimeSettingsSection';
import { SafetySettingsSection } from './SafetySettingsSection';
import { WorkspaceSettingsSection } from './WorkspaceSettingsSection';
import { PocketServerSettingsSection } from './PocketServerSettingsSection';
import { SshHostSettings } from './SshHostSettings';
import { EnginesRoutingSettingsSection } from './EnginesRoutingSettingsSection';
import { GitSettingsSection } from './GitSettingsSection';
import { VoiceSettingsSection } from './VoiceSettingsSection';
import { WorktreesSettingsSection } from './WorktreesSettingsSection';
import { GeneralSettingsSection } from './PersonalSettingsSections';
import { AppearanceSettingsSection } from './PersonalSettingsSections';
import { DiagnosticsFeedbackSection } from './DiagnosticsFeedbackSection';

function preloadableSection<Module, Props extends object>(
  load: () => Promise<Module>,
  select: (module: Module) => ComponentType<Props>
) {
  const preload = createSettingsModuleLoader(() =>
    load().then((module) => ({ default: select(module) }))
  );
  const LazySection = lazy(preload);
  function Section(props: Props) {
    // React.lazy suspends on its first render even if an import already resolved.
    const Component = preload.peek()?.default ?? LazySection;
    return <Component {...props} />;
  }
  return { Section, preload };
}

const { Section: ConnectorStorefrontSection, preload: preloadConnectorStorefront } =
  preloadableSection(
    () => import('./ConnectorStorefrontSection'),
    (m) => m.ConnectorStorefrontSection
  );
const { Section: UsageSettingsSection, preload: preloadUsage } = preloadableSection(
  () => import('./UsageSettingsSection'),
  (m) => m.UsageSettingsSection
);
const { Section: LogsSection, preload: preloadLogs } = preloadableSection(
  () => import('../../../features/logs'),
  (m) => m.LogsSection
);
const { Section: AboutSettingsSection, preload: preloadAbout } = preloadableSection(
  () => import('../../../features/settings-maintenance'),
  (m) => m.AboutSettingsSection
);
const { Section: BrowserSettingsSection, preload: preloadBrowser } = preloadableSection(
  () => import('./BrowserSettingsSection'),
  (m) => m.BrowserSettingsSection
);
const { Section: ComputerUseSettingsSection, preload: preloadComputerUse } = preloadableSection(
  () => import('./ComputerUseSettingsSection'),
  (m) => m.ComputerUseSettingsSection
);

export async function preloadSettingsSubsections() {
  // Keep at most two optional imports in flight. A user opening any section
  // can still load it directly, sharing the same promise as these workers.
  const queue = [
    preloadConnectorStorefront,
    preloadUsage,
    preloadLogs,
    preloadAbout,
    preloadBrowser,
    preloadComputerUse,
  ].values();
  async function consume() {
    for (const preload of queue) {
      try {
        await preload();
      } catch {
        // A failed speculative import stays retryable on navigation.
      }
    }
  }
  await Promise.all([consume(), consume()]);
}

interface SettingsContentRouterProps {
  view: SettingsView;
  availability: SettingsAvailability;
  revealedSection?: string;
  settings: AppSettings;
  labels: Record<string, string> & ComponentProps<typeof NotificationsSection>['t'];
  onOpenTaskRouting?: () => void;
  onOpenModels?: () => void;
  onUpdate: (updates: Partial<AppSettings>) => void;
  onActionError: (message: string) => void;
  onTestNotification: () => void;
  onOpenDataDirectory: () => void | Promise<void>;
  onGuideSsh?: (prompt: string) => void;
  archivedSessions: NonNullable<SettingsPanelProps['archivedSessions']>;
  profileHandoffWorkflows: NonNullable<SettingsPanelProps['profileHandoffWorkflows']>;
  semanticArchiveController: SettingsPanelProps['semanticArchiveController'];
  semanticArchiveBatchController: SettingsPanelProps['semanticArchiveBatchController'];
  onRestoreArchivedSession: SettingsPanelProps['onRestoreArchivedSession'];
  onRestoreProfileHandoffWorkflow: SettingsPanelProps['onRestoreProfileHandoffWorkflow'];
  onDeleteArchivedSession: SettingsPanelProps['onDeleteArchivedSession'];
  oriaCoreModel: SettingsPanelProps['oriaCoreModel'];
  lifecycle: SettingsSectionLifecycle;
  renderAgentSection?: (lifecycle: SettingsSectionLifecycle) => ReactNode;
  renderCapabilitySection?: (
    page: CapabilityCenterPage,
    lifecycle: SettingsSectionLifecycle
  ) => ReactNode;
  renderArtifactsSection?: (
    lifecycle: SettingsSectionLifecycle,
    language: 'en' | 'zh'
  ) => ReactNode;
  renderMaintenanceSection?: (lifecycle: SettingsSectionLifecycle) => ReactNode;
}

interface LegacyModelSettingsSectionProps {
  settings: AppSettings;
  labels: Record<string, string>;
  onUpdate: (updates: Partial<AppSettings>) => void;
}

function LegacyModelSettingsSection({
  settings,
  labels,
  onUpdate,
}: LegacyModelSettingsSectionProps) {
  const modelManagement = useModelManagement({
    enabled: true,
    settings,
    labels,
    onUpdate,
  });
  return (
    <ModelManagementSection
      settings={settings}
      t={labels}
      onUpdate={onUpdate}
      {...modelManagement}
    />
  );
}

interface OriaCoreModelSettingsSectionProps {
  controller: OriaCoreModelCenterController;
  language: AppSettings['language'];
  labels: Record<string, string>;
  selectedProfile: string | null;
  focusedProvider?: string | null;
  auxiliaryRoutingLink: ReactNode;
  onDirtyChange?: (dirty: boolean) => void;
}

function OriaCoreModelSettingsSection({
  controller,
  language,
  labels,
  selectedProfile,
  focusedProvider,
  auxiliaryRoutingLink,
  onDirtyChange,
}: OriaCoreModelSettingsSectionProps) {
  return (
    <OriaCoreModelManagementSection
      controller={controller}
      language={language === 'zh' ? 'zh' : 'en'}
      labels={labels}
      selectedProfile={selectedProfile}
      focusedProvider={focusedProvider}
      auxiliaryRoutingLink={auxiliaryRoutingLink}
      onDirtyChange={onDirtyChange}
      hideHeader
    />
  );
}

function ModelsAndBotsSettingsSection({
  view,
  revealedSection,
  labels,
  lifecycle,
  onModelDirtyChange,
  onAgentDirtyChange,
  renderAgentSection,
  children,
}: {
  view: SettingsView;
  revealedSection?: string;
  labels: Record<string, string>;
  lifecycle: SettingsSectionLifecycle;
  onModelDirtyChange: (dirty: boolean) => void;
  onAgentDirtyChange: (dirty: boolean) => void;
  renderAgentSection?: SettingsContentRouterProps['renderAgentSection'];
  children: ReactNode;
}) {
  const [activeTab, setActiveTab] = useState<'models' | 'agents'>(() =>
    renderAgentSection && (view === 'agents' || revealedSection === 'agents') ? 'agents' : 'models'
  );
  const activeTabRef = useRef(activeTab);
  const lastRevealRef = useRef({
    view,
    revealedSection,
    hasAgentSection: Boolean(renderAgentSection),
  });
  const id = useId();
  const selectTab = useCallback(
    (tab: 'models' | 'agents') => {
      if (tab === activeTabRef.current || (tab === 'agents' && !renderAgentSection)) return;
      lifecycle.requestDraftTransition(() => {
        // Only discard the departing editor after the shared leave guard accepts.
        if (activeTabRef.current === 'models') onModelDirtyChange(false);
        else onAgentDirtyChange(false);
        activeTabRef.current = tab;
        setActiveTab(tab);
      });
    },
    [lifecycle, onAgentDirtyChange, onModelDirtyChange, renderAgentSection]
  );
  useEffect(() => {
    const lastReveal = lastRevealRef.current;
    const hasAgentSection = Boolean(renderAgentSection);
    if (
      lastReveal.view === view &&
      lastReveal.revealedSection === revealedSection &&
      lastReveal.hasAgentSection === hasAgentSection
    )
      return;
    lastRevealRef.current = { view, revealedSection, hasAgentSection };
    if (view === 'agents' || revealedSection === 'agents') selectTab('agents');
    else if (!renderAgentSection) selectTab('models');
  }, [view, revealedSection, renderAgentSection, selectTab]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    );
    const current = buttons.indexOf(event.target as HTMLButtonElement);
    if (current < 0) return;
    const next =
      event.key === 'ArrowRight'
        ? (current + 1) % buttons.length
        : event.key === 'ArrowLeft'
          ? (current - 1 + buttons.length) % buttons.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? buttons.length - 1
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    buttons[next]?.focus();
    buttons[next]?.click();
  };

  return (
    <section
      data-settings-view="models"
      className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]"
    >
      {renderAgentSection ? (
        <div
          role="tablist"
          aria-label={labels.modelsAgents}
          onKeyDown={onKeyDown}
          className="flex gap-1 overflow-x-auto border-b border-[var(--oria-border-hairline)] pb-2"
        >
          {(['models', 'agents'] as const).map((tab) => (
            <button
              key={tab}
              id={`${id}-tab-${tab}`}
              type="button"
              role="tab"
              data-settings-model-tab={tab}
              data-settings-row-id={tab === 'agents' ? 'models.bots' : 'models.routing'}
              aria-selected={activeTab === tab}
              aria-controls={`${id}-panel-${tab}`}
              tabIndex={activeTab === tab ? 0 : -1}
              onClick={() => selectTab(tab)}
              className={`shrink-0 rounded-lg px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 ${activeTab === tab ? 'bg-control-hover text-text-100' : 'text-text-400 hover:bg-control-hover hover:text-text-200'}`}
            >
              {tab === 'models' ? labels.modelsRoutingLibraryTab : labels.modelsBotManagementTab}
            </button>
          ))}
        </div>
      ) : null}
      <div
        id={`${id}-panel-models`}
        role={renderAgentSection ? 'tabpanel' : undefined}
        aria-labelledby={renderAgentSection ? `${id}-tab-models` : undefined}
        tabIndex={renderAgentSection ? 0 : undefined}
        hidden={activeTab !== 'models'}
      >
        {activeTab === 'models' ? children : null}
      </div>
      {renderAgentSection ? (
        <div
          id={`${id}-panel-agents`}
          data-settings-view="agents"
          role="tabpanel"
          aria-labelledby={`${id}-tab-agents`}
          tabIndex={0}
          hidden={activeTab !== 'agents'}
        >
          {activeTab === 'agents'
            ? renderAgentSection({ ...lifecycle, onDirtyChange: onAgentDirtyChange })
            : null}
        </div>
      ) : null}
    </section>
  );
}

function hasCompleteOriaCoreModelBinding(
  binding: SettingsPanelProps['oriaCoreModel']
): binding is NonNullable<SettingsPanelProps['oriaCoreModel']> {
  return Boolean(
    binding &&
    binding.controller &&
    Array.isArray(binding.profiles) &&
    binding.profiles.every(
      (profile) =>
        profile === null ||
        (typeof profile === 'string' && profile.length > 0 && profile.trim() === profile)
    ) &&
    (binding.selectedProfile === null ||
      (typeof binding.selectedProfile === 'string' &&
        binding.selectedProfile.length > 0 &&
        binding.selectedProfile.trim() === binding.selectedProfile)) &&
    binding.profiles.some((profile) => profile === binding.selectedProfile) &&
    (binding.focusedProvider === undefined ||
      binding.focusedProvider === null ||
      (typeof binding.focusedProvider === 'string' &&
        binding.focusedProvider.length > 0 &&
        binding.focusedProvider.trim() === binding.focusedProvider)) &&
    (!binding.controller.catalog || binding.controller.catalog.profile === binding.selectedProfile)
  );
}

function assertNever(view: never): never {
  throw new Error(`Unhandled Settings view: ${String(view)}`);
}

function SettingsSubsection({
  id,
  title,
  revealedSection,
  children,
}: {
  id: SettingsView;
  title: string;
  revealedSection?: string;
  children: ReactNode;
}) {
  return (
    <SettingsDisclosureCard
      heading={title}
      detailsProps={{
        'data-settings-subsection': id,
        'data-settings-row-id': `subsection.${id}`,
        open: revealedSection === id || undefined,
      }}
      contentClassName="sm:p-5"
    >
      {children}
    </SettingsDisclosureCard>
  );
}

const DRAFT_PARTS = [
  'agents',
  'models',
  'chat',
  'maintenance',
  'environment',
  'projectDir',
] as const;

export function SettingsContentRouter({
  view,
  availability,
  revealedSection,
  settings,
  labels,
  onOpenTaskRouting,
  onOpenModels,
  onUpdate,
  onActionError,
  onTestNotification,
  onOpenDataDirectory,
  onGuideSsh,
  archivedSessions,
  profileHandoffWorkflows,
  semanticArchiveController,
  semanticArchiveBatchController,
  onRestoreArchivedSession,
  onRestoreProfileHandoffWorkflow,
  onDeleteArchivedSession,
  oriaCoreModel,
  lifecycle,
  renderAgentSection,
  renderCapabilitySection,
  renderArtifactsSection,
  renderMaintenanceSection,
}: SettingsContentRouterProps) {
  const { onDirtyChange } = lifecycle;
  const dirtyParts = useRef(new Map<string, boolean>());
  // A clean callback from one editor must not clear another editor's draft.
  // The panel keys this router by its owning view so drafts cannot leak across pages.
  const draftCallbacks = useMemo(
    () =>
      Object.fromEntries(
        DRAFT_PARTS.map((part) => [
          part,
          (dirty: boolean) => {
            dirtyParts.current.set(part, dirty);
            onDirtyChange([...dirtyParts.current.values()].some(Boolean));
          },
        ])
      ) as Record<(typeof DRAFT_PARTS)[number], (dirty: boolean) => void>,
    [onDirtyChange]
  );
  switch (view) {
    case 'appearance':
      return (
        <div className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]">
          <AppearanceSettingsSection
            settings={settings}
            labels={labels}
            onUpdate={onUpdate}
            onActionError={onActionError}
          />
        </div>
      );
    case 'artifacts':
    case 'general':
      // The settings catalog routes the Artifacts deep link through General.
      if (renderArtifactsSection && (view === 'artifacts' || revealedSection === 'artifacts'))
        return renderArtifactsSection(lifecycle, settings.language === 'zh' ? 'zh' : 'en');
      return (
        <div className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]">
          <GeneralSettingsSection
            settings={settings}
            labels={labels}
            onUpdate={onUpdate}
            onActionError={onActionError}
            onChatDirtyChange={draftCallbacks.chat}
            notificationsContent={
              <NotificationsSection
                language={settings.language}
                inAppNotifications={settings.inAppNotifications}
                systemNotifications={settings.systemNotifications}
                onNotificationsChange={(enabled) =>
                  onUpdate({ inAppNotifications: enabled, systemNotifications: enabled })
                }
                onTestNotification={onTestNotification}
                t={labels}
              />
            }
          />
        </div>
      );
    case 'archived-chats':
      return availability.archivedChats ? (
        <section
          data-settings-view="archived-chats"
          data-settings-row-id="subsection.archived-chats"
          data-archived-conversation-manager
        >
          <ArchivedConversationManager
            settings={settings}
            t={labels}
            archivedSessions={archivedSessions}
            profileHandoffWorkflows={profileHandoffWorkflows}
            semanticArchiveController={semanticArchiveController}
            batchController={semanticArchiveBatchController}
            onRestoreArchivedSession={onRestoreArchivedSession}
            onRestoreProfileHandoffWorkflow={onRestoreProfileHandoffWorkflow}
            onDeleteArchivedSession={onDeleteArchivedSession}
          />
        </section>
      ) : null;
    case 'maintenance':
    case 'data-privacy':
    case 'memory-context':
      return (
        <section
          data-settings-view={view}
          className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]"
        >
          {availability.memoryContext ? (
            <MemorySettingsSection
              onOpenModels={onOpenModels}
              language={settings.language}
              onOpenDataDirectory={onOpenDataDirectory}
            />
          ) : availability.dataPrivacy ? (
            <LocalDataSettingsSection
              language={settings.language}
              onOpenDataDirectory={onOpenDataDirectory}
            />
          ) : null}
          {renderMaintenanceSection ? (
            <SettingsSubsection
              id="maintenance"
              title={labels.maintenance}
              revealedSection={revealedSection}
            >
              <section data-settings-view="maintenance">
                {renderMaintenanceSection?.({
                  ...lifecycle,
                  onDirtyChange: draftCallbacks.maintenance,
                }) ?? null}
              </section>
            </SettingsSubsection>
          ) : null}
        </section>
      );
    case 'agents':
    case 'models': {
      const completeOriaCoreModelBinding = hasCompleteOriaCoreModelBinding(oriaCoreModel);
      return (
        <ModelsAndBotsSettingsSection
          view={view}
          revealedSection={revealedSection}
          labels={labels}
          lifecycle={lifecycle}
          onModelDirtyChange={draftCallbacks.models}
          onAgentDirtyChange={draftCallbacks.agents}
          renderAgentSection={renderAgentSection}
        >
          {completeOriaCoreModelBinding ? (
            <OriaCoreModelSettingsSection
              controller={oriaCoreModel.controller}
              language={settings.language}
              labels={labels}
              selectedProfile={oriaCoreModel.selectedProfile}
              focusedProvider={oriaCoreModel.focusedProvider}
              auxiliaryRoutingLink={
                availability.enginesRouting && onOpenTaskRouting ? (
                  <Button variant="secondary" size="sm" onClick={onOpenTaskRouting}>
                    {labels.enginesRoutingLink}
                    <ArrowRight aria-hidden className="size-4 shrink-0" />
                  </Button>
                ) : null
              }
              onDirtyChange={draftCallbacks.models}
            />
          ) : oriaCoreModel ? (
            <p
              data-oria-core-model-binding-error
              role="alert"
              className="rounded-[var(--settings-card-radius)] border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning"
            >
              {labels['oriaCoreModel.bindingUnavailable'] ??
                (settings.language === 'zh'
                  ? 'Oria Core Bot 模型控制不可用，模型设置已禁用。'
                  : 'Oria Core Bot model controls are unavailable. Model settings are disabled.')}
            </p>
          ) : (
            <LegacyModelSettingsSection settings={settings} labels={labels} onUpdate={onUpdate} />
          )}
        </ModelsAndBotsSettingsSection>
      );
    }
    case 'permissions':
      return (
        <section
          data-settings-view="permissions"
          className="flex flex-col gap-[var(--settings-section-gap)]"
        >
          <PermissionSettingsSection settings={settings} t={labels}>
            {({ onSavingChange }) => (
              <SafetySettingsSection language={settings.language} onSavingChange={onSavingChange} />
            )}
          </PermissionSettingsSection>
        </section>
      );
    case 'skills-plugins':
      return (
        <section
          data-settings-view="skills-plugins"
          className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]"
        >
          {renderCapabilitySection?.('discover', lifecycle) ?? null}
        </section>
      );
    case 'worktrees':
    case 'git':
      return (
        <div className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]">
          <GitSettingsSection
            settings={settings}
            t={labels}
            onUpdate={onUpdate}
            onActionError={onActionError}
          />
          {availability.worktrees ? (
            <SettingsSubsection
              id="worktrees"
              title={labels.worktrees}
              revealedSection={revealedSection}
            >
              <WorktreesSettingsSection t={labels} />
            </SettingsSubsection>
          ) : null}
        </div>
      );
    case 'engines-routing':
    case 'engines':
    case 'routing':
      return (
        <EnginesRoutingSettingsSection
          language={settings.language === 'zh' ? 'zh' : 'en'}
          profile={oriaCoreModel?.selectedProfile ?? null}
          view={view}
        />
      );
    case 'usage':
      return (
        <Suspense fallback={<div className="animate-pulse rounded-lg bg-control/50 h-32" />}>
          <UsageSettingsSection settings={settings} t={labels} />
        </Suspense>
      );
    case 'voice':
      return <VoiceSettingsSection settings={settings} t={labels} onUpdate={onUpdate} />;
    case 'pocket-server':
      return (
        <PocketServerSettingsSection
          language={settings.language === 'zh' ? 'zh' : 'en'}
          onGuide={onGuideSsh}
        />
      );
    case 'ssh':
      return <SshHostSettings labels={labels} onGuide={onGuideSsh} />;
    case 'agent-channels':
      return (
        <section
          data-settings-view="agent-channels"
          className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]"
        >
          <DaemonSettingsCard language={settings.language} />
          <OriaCoreChannelsSettingsSection
            language={settings.language}
            profiles={oriaCoreModel?.profiles}
            defaultProfile={oriaCoreModel?.selectedProfile ?? null}
            onDirtyChange={lifecycle.onDirtyChange}
          />
        </section>
      );
    case 'computer-use':
    case 'browser':
      return (
        <div className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]">
          {availability.browser ? (
            <Suspense fallback={<div className="animate-pulse rounded-lg bg-control/50 h-32" />}>
              <BrowserSettingsSection
                settings={settings}
                t={labels}
                onActionError={onActionError}
              />
            </Suspense>
          ) : null}
          {availability.computerUse ? (
            <SettingsSubsection
              id="computer-use"
              title={labels.computerUsePage}
              revealedSection={revealedSection}
            >
              <Suspense fallback={<div className="animate-pulse rounded-lg bg-control/50 h-32" />}>
                <ComputerUseSettingsSection t={labels} />
              </Suspense>
            </SettingsSubsection>
          ) : null}
        </div>
      );
    case 'mcp':
      return (
        <Suspense fallback={<div className="animate-pulse rounded-lg bg-control/50 h-32" />}>
          <ConnectorStorefrontSection language={settings.language} labels={labels} />
        </Suspense>
      );
    case 'automations':
      return (
        <section data-settings-view="automations">
          {renderCapabilitySection?.('automations', lifecycle) ?? null}
        </section>
      );
    case 'environments':
    case 'terminal-execution':
    case 'projects-workspaces':
      return (
        <section
          data-settings-view="projects-workspaces"
          className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]"
        >
          {availability.projectsWorkspaces ? (
            <WorkspaceSettingsSection
              language={settings.language}
              onDirtyChange={draftCallbacks.projectDir}
            />
          ) : null}
          {availability.environments ? (
            <SettingsSubsection
              id="environments"
              title={labels.environments}
              revealedSection={revealedSection}
            >
              <section data-settings-view="environments">
                <EnvCredentialsSection
                  language={settings.language}
                  onDirtyChange={draftCallbacks.environment}
                />
              </section>
            </SettingsSubsection>
          ) : null}
          {availability.terminalExecution ? (
            <SettingsSubsection
              id="terminal-execution"
              title={labels.terminalExecution}
              revealedSection={revealedSection}
            >
              <section data-settings-view="terminal-execution">
                <RuntimeSettingsSection language={settings.language} />
              </section>
            </SettingsSubsection>
          ) : null}
        </section>
      );
    case 'shortcuts':
      return (
        <section data-settings-view="shortcuts">
          <ShortcutsSettingsSection settings={settings} t={labels} onUpdate={onUpdate} />
        </section>
      );
    case 'about':
      return (
        <section data-settings-view="about">
          <Suspense fallback={<div className="animate-pulse rounded-lg bg-control/50 h-32" />}>
            <AboutSettingsSection
              settings={settings}
              t={labels}
              onUpdate={onUpdate}
              onOpenModels={onOpenModels}
            />
          </Suspense>
        </section>
      );
    case 'diagnostics':
      return (
        <section data-settings-view="diagnostics">
          <DiagnosticsFeedbackSection
            settings={settings}
            labels={labels}
            profile={oriaCoreModel?.selectedProfile}
            revealedDrawer={
              revealedSection === 'logs'
                ? 'logs'
                : revealedSection === 'self-check'
                  ? 'self-check'
                  : undefined
            }
            renderLogs={() => (
              <Suspense fallback={<div className="animate-pulse rounded-lg bg-control/50 h-32" />}>
                <LogsSection t={labels} initialFollow />
              </Suspense>
            )}
          />
        </section>
      );
    default:
      return assertNever(view);
  }
}
