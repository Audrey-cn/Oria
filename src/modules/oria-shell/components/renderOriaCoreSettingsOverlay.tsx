import { lazy, use, useEffect, type Dispatch, type ReactNode, type SetStateAction } from 'react';

import type { CapabilityCenterPage, SettingsSection } from '../../../widgets/settings-shell';
import type { ChatSession } from '../../../entities/session';
import type { AppSettings } from '../../../types';
import { createSettingsModuleLoader } from '../../../shared/lib/settingsModuleLoader';

import {
  ChatShellSettingsOverlay,
  preloadSettingsPanel as getSettingsNavigation,
} from '../../chat-shell';

import type { useOriaCoreChat } from '../hooks/useOriaCoreChat';
import type { useOriaCoreModelCatalog } from '../hooks/useOriaCoreModelCatalog';
import type { OriaCoreCapabilityHubsController } from '../hooks/useOriaCoreCapabilityHubs';
import type { useOriaCoreSemanticArchiveBatch } from '../hooks/useOriaCoreSemanticArchiveBatch';
import type { useOriaCoreProjects } from '../hooks/useOriaCoreProjects';
import { ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES } from '../model/oriaCoreProductShellCapabilities';
import type { projectOriaCoreSemanticArchiveOperation } from '../model/projectOriaCoreProductShell';

export const preloadArtifactsSettingsSection = createSettingsModuleLoader(() =>
  import('./ArtifactsSettingsSection').then((m) => ({
    default: m.ArtifactsSettingsSection,
  }))
);
const ArtifactsSettingsSection = lazy(preloadArtifactsSettingsSection);
export const preloadOpsSettingsSection = createSettingsModuleLoader(() =>
  import('./OpsSettingsSection').then((m) => ({ default: m.OpsSettingsSection }))
);
const OpsSettingsSection = lazy(preloadOpsSettingsSection);
export const preloadSettingsCapabilitySection = createSettingsModuleLoader(() =>
  import('./SettingsCapabilitySection').then((m) => ({
    default: m.SettingsCapabilitySection,
  }))
);
const SettingsCapabilitySection = lazy(preloadSettingsCapabilitySection);

let pendingWarmup: Promise<void> | undefined;
export function requestSettingsSubsectionWarmup() {
  return (pendingWarmup ??= Promise.allSettled([
    getSettingsNavigation().then((panel) => panel.preloadSubsections()),
    preloadSettingsCapabilitySection(),
    preloadArtifactsSettingsSection(),
    preloadOpsSettingsSection(),
  ]).then(() => {
    pendingWarmup = undefined;
  }));
}

function SettingsOverlay({ isOpen, render }: { isOpen: boolean; render: () => ReactNode }) {
  useEffect(() => {
    // The parent shell installs the settings navigation listener in its effect.
    queueMicrotask(() => window.dispatchEvent(new Event('oria:settings-navigation-ready')));
  }, []);

  // Only the navigation panel itself is required. Slow optional chunks must
  // never hold up unrelated pages, even if the splash deadline has elapsed.
  if (isOpen && !getSettingsNavigation.peek()) use(getSettingsNavigation());
  return render();
}

interface OriaCoreSettingsOverlayOptions {
  isSettingsOpen: boolean;
  settings: AppSettings;
  setIsSettingsOpen: Dispatch<SetStateAction<boolean>>;
  composerModelController: ReturnType<typeof useOriaCoreModelCatalog>;
  updateSettings: (settings: Partial<Omit<AppSettings, 'runMode'>>) => void;
  openSettingsCapability: (page: CapabilityCenterPage) => void;
  projectsController: ReturnType<typeof useOriaCoreProjects>;
  capabilityHubs: OriaCoreCapabilityHubsController;
  settingsSection?: SettingsSection;
  projection: ReturnType<typeof useOriaCoreChat>['projection'];
  oriaCoreModelController: ReturnType<typeof useOriaCoreModelCatalog>;
  lifecycleProfiles: (string | null)[];
  modelCenterProfile: string | null;
  modelCenterFocusedProvider: string | null;
  archivedSessions: ChatSession[];
  chat: ReturnType<typeof useOriaCoreChat>;
  semanticArchiveOperation: ReturnType<typeof projectOriaCoreSemanticArchiveOperation>;
  markProfileHandoffSelectionIntent: (sessionId: string | null) => void;
  semanticArchiveBatchController: ReturnType<typeof useOriaCoreSemanticArchiveBatch>;
  onOpenArtifact?: (artifactId: string) => void;
}

// Render directly so the existing keyed children keep their reconciliation positions.
export function renderOriaCoreSettingsOverlay({
  isSettingsOpen,
  settings,
  setIsSettingsOpen,
  composerModelController,
  updateSettings,
  openSettingsCapability,
  projectsController,
  capabilityHubs,
  settingsSection,
  projection,
  oriaCoreModelController,
  lifecycleProfiles,
  modelCenterProfile,
  modelCenterFocusedProvider,
  archivedSessions,
  chat,
  semanticArchiveOperation,
  markProfileHandoffSelectionIntent,
  semanticArchiveBatchController,
  onOpenArtifact,
}: OriaCoreSettingsOverlayOptions) {
  return (
    <SettingsOverlay
      key="settings"
      isOpen={isSettingsOpen}
      render={() => (
        <ChatShellSettingsOverlay
          capabilities={ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.settings}
          isOpen={isSettingsOpen}
          settings={settings}
          onClose={() => {
            setIsSettingsOpen(false);
            void composerModelController.refresh();
          }}
          onUpdate={updateSettings}
          onOpenCapabilityHub={openSettingsCapability}
          renderCapabilitySection={(page) => {
            const CapabilitySection =
              preloadSettingsCapabilitySection.peek()?.default ?? SettingsCapabilitySection;
            return (
              <CapabilitySection
                page={page}
                projects={projectsController.projects}
                controller={capabilityHubs}
                language={settings.language === 'zh' ? 'zh' : 'en'}
                initialTheme={settingsSection === 'plugins' ? 'plugins' : 'skills'}
              />
            );
          }}
          initialSection={settingsSection}
          sessionId={projection.activeSessionId ?? undefined}
          oriaCoreModel={{
            controller: oriaCoreModelController,
            profiles: lifecycleProfiles,
            selectedProfile: modelCenterProfile,
            focusedProvider: modelCenterFocusedProvider,
          }}
          renderArtifactsSection={(lifecycle, language) => {
            const ArtifactsSection =
              preloadArtifactsSettingsSection.peek()?.default ?? ArtifactsSettingsSection;
            return (
              <ArtifactsSection
                language={language}
                lifecycle={lifecycle}
                onOpenArtifact={onOpenArtifact}
              />
            );
          }}
          renderMaintenanceSection={() => {
            const OpsSection = preloadOpsSettingsSection.peek()?.default ?? OpsSettingsSection;
            return <OpsSection language={settings.language} />;
          }}
          archivedSessions={archivedSessions}
          profileHandoffWorkflows={chat.archivedProfileHandoffWorkflows}
          semanticArchiveController={{
            operation: semanticArchiveOperation,
            onOpen: chat.openSemanticArchive,
            onCreate: chat.createSemanticArchive,
            onCommit: chat.commitSemanticArchive,
            onCancel: chat.cancelSemanticArchive,
            onRetainSource: chat.retainSemanticArchiveSource,
            onPurgeSource: chat.purgeSemanticArchiveSource,
            onExportSource: chat.exportSemanticArchiveSource,
            onContinue: async (sessionId) => {
              markProfileHandoffSelectionIntent(null);
              const continued = await chat.continueFromSemanticArchive(sessionId);
              if (continued) setIsSettingsOpen(false);
            },
          }}
          semanticArchiveBatchController={semanticArchiveBatchController}
          onRestoreArchivedSession={chat.restoreSession}
          onRestoreProfileHandoffWorkflow={(workflowId) =>
            void chat.restoreProfileHandoffWorkflow(workflowId)
          }
          onDeleteArchivedSession={chat.deleteArchivedSession}
        />
      )}
    />
  );
}
