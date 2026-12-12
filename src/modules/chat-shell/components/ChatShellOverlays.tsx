import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { createSettingsModuleLoader } from '../../../shared/lib/settingsModuleLoader';
import { useEffect, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { FileExplorer } from '../../../widgets/file-explorer';
import { ScrollFade } from '../../../shared/ui';
import { useFocusTrap } from '../../../shared/hooks';
import { i18n as appI18n } from '@/shared/i18n';
import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ConversationSemanticArchiveBatchController,
  ConversationSemanticArchiveController,
  ProjectItem,
} from '../../../entities/session';
import type {
  CapabilityCenterPage,
  OriaCoreModelSettingsBinding,
  SettingsSectionLifecycle,
  SettingsSection,
} from '../../../widgets/settings-shell';
import type { AppSettings } from '../../../types';
import {
  FULL_PRODUCT_SHELL_CAPABILITIES,
  type ProductShellCapabilities,
} from '../../../shared/types/product-shell-capabilities';

export const preloadSettingsPanel = createSettingsModuleLoader(() =>
  import('../../../widgets/settings-shell').then((module) => ({
    default: module.SettingsPanel,
    preloadSubsections: () => module.preloadSettingsSubsections(),
  }))
);

function getIsMac() {
  if (typeof navigator === 'undefined') return false;
  return (
    /Mac|iPod|iPhone|iPad/.test(navigator.platform) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

interface BottomReadFadeProps {
  composerHeight: number;
  readFadeExtraHeight: number;
  visible: boolean;
}

export function BottomReadFade({
  composerHeight,
  readFadeExtraHeight,
  visible,
}: BottomReadFadeProps) {
  if (!visible) return null;

  return (
    <ScrollFade
      edge="bottom"
      size={`min(42vh, ${composerHeight + readFadeExtraHeight}px)`}
      zIndexClassName="z-shell-base"
    />
  );
}

interface ChatShellFileExplorerOverlayProps {
  isOpen: boolean;
  sidebarExpanded: boolean;
  sidebarWidth: number;
  transitionMs: number;
  transitionEasing: string;
  selectedProject?: ProjectItem;
  onClose: () => void;
  onFileOpen: (filePath: string) => void;
}

export function ChatShellFileExplorerOverlay({
  isOpen,
  sidebarExpanded,
  sidebarWidth,
  transitionMs,
  transitionEasing,
  selectedProject,
  onClose,
  onFileOpen,
}: ChatShellFileExplorerOverlayProps) {
  useBrowserViewOcclusion(isOpen);
  const [isMac, setIsMac] = useState(false);

  useEffect(() => {
    setIsMac(getIsMac());
  }, []);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-overlay" onMouseDown={onClose}>
      <div
        className="absolute top-[60px] w-80"
        style={{
          left: sidebarExpanded ? sidebarWidth + 12 : isMac ? 76 : 16,
          transition: `left ${transitionMs}ms ${transitionEasing}`,
        }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <FileExplorer
          compact
          workspacePath={selectedProject?.rootPath}
          workspaceName={selectedProject?.name}
          allowWorkspaceChange={!selectedProject}
          onFileOpen={onFileOpen}
        />
      </div>
    </div>
  );
}

interface ChatShellSettingsOverlayProps {
  capabilities?: ProductShellCapabilities['settings'];
  isOpen: boolean;
  settings: AppSettings;
  onClose: () => void;
  onUpdate: (updates: Partial<AppSettings>) => void;
  initialSection?: SettingsSection;
  sessionId?: string;
  automationProject?: {
    projectId: string;
    projectName: string;
    workspaceRoot: string;
  } | null;
  archivedSessions?: ChatSession[];
  profileHandoffWorkflows?: readonly ConversationProfileHandoffWorkflow[];
  semanticArchiveController?: ConversationSemanticArchiveController;
  semanticArchiveBatchController?: ConversationSemanticArchiveBatchController;
  onRestoreArchivedSession?: (sessionId: string) => void;
  onRestoreProfileHandoffWorkflow?: (workflowId: string) => void;
  onDeleteArchivedSession?: (sessionId: string) => void;
  onOpenCapabilityHub?: (page: CapabilityCenterPage) => void;
  renderCapabilitySection?: (
    page: CapabilityCenterPage,
    lifecycle: SettingsSectionLifecycle
  ) => ReactNode;
  oriaCoreModel?: OriaCoreModelSettingsBinding;
  renderAgentSection?: (lifecycle: SettingsSectionLifecycle) => ReactNode;
  renderArtifactsSection?: (
    lifecycle: SettingsSectionLifecycle,
    language: 'en' | 'zh'
  ) => ReactNode;
  renderMaintenanceSection?: (lifecycle: SettingsSectionLifecycle) => ReactNode;
}

export function ChatShellSettingsOverlay({
  capabilities = FULL_PRODUCT_SHELL_CAPABILITIES.settings,
  isOpen,
  settings,
  onClose,
  onUpdate,
  initialSection,
  sessionId,
  automationProject,
  archivedSessions,
  profileHandoffWorkflows,
  semanticArchiveController,
  semanticArchiveBatchController,
  onRestoreArchivedSession,
  onRestoreProfileHandoffWorkflow,
  onDeleteArchivedSession,
  onOpenCapabilityHub,
  renderCapabilitySection,
  oriaCoreModel,
  renderAgentSection,
  renderArtifactsSection,
  renderMaintenanceSection,
}: ChatShellSettingsOverlayProps) {
  useBrowserViewOcclusion(isOpen);
  const settingsFocusTrapRef = useFocusTrap<HTMLDivElement>(isOpen);
  const [settingsModule, setSettingsModule] = useState(preloadSettingsPanel.peek);
  const SettingsPanelComponent = (settingsModule ?? preloadSettingsPanel.peek())?.default;

  // Load the panel without React.lazy/Suspense: the suspended retry could be
  // lost when the module promise settles, leaving the overlay on its loading
  // fallback forever. A state commit is always flushed, so panel display is
  // deterministic once the (shared, cached) import settles.
  useEffect(() => {
    if (!isOpen || SettingsPanelComponent) return;
    let cancelled = false;
    preloadSettingsPanel().then(
      (module) => {
        if (!cancelled) setSettingsModule(module);
      },
      () => {
        if (!cancelled) setSettingsModule(undefined);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [isOpen, SettingsPanelComponent]);

  const loadingSettings = appI18n.t('chat.overlays.loadingSettings');
  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="settings-overlay"
          ref={settingsFocusTrapRef}
          data-settings-overlay
          role="dialog"
          aria-modal="true"
          aria-label={appI18n.t('chat.overlays.settings')}
          tabIndex={0}
          className="fixed inset-0 z-modal bg-app text-text-100"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          // 进入动画 only —— 不设 `exit`：本环境下 AnimatePresence 的退出克隆会
          // 滞留在 DOM（opacity:0 但 pointer-events:auto），关闭设置后拦截全部
          // 鼠标输入。与 shared/ui/ConfirmDialog、GlobalConfirmDialogView 同款
          // 修复：关闭时立即卸载，不做退出动画。
          transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
        >
          {SettingsPanelComponent ? (
            <SettingsPanelComponent
              capabilities={capabilities}
              isOpen={isOpen}
              settings={settings}
              onClose={onClose}
              onUpdate={onUpdate}
              initialSection={initialSection}
              sessionId={sessionId}
              automationProject={automationProject}
              showArchivedSessions={capabilities.archivedSessions}
              archivedSessions={capabilities.archivedSessions ? archivedSessions : undefined}
              profileHandoffWorkflows={
                capabilities.archivedSessions ? profileHandoffWorkflows : undefined
              }
              semanticArchiveController={
                capabilities.archivedSessions ? semanticArchiveController : undefined
              }
              semanticArchiveBatchController={
                capabilities.archivedSessions ? semanticArchiveBatchController : undefined
              }
              onRestoreArchivedSession={
                capabilities.archivedSessions ? onRestoreArchivedSession : undefined
              }
              onRestoreProfileHandoffWorkflow={
                capabilities.archivedSessions ? onRestoreProfileHandoffWorkflow : undefined
              }
              onDeleteArchivedSession={
                capabilities.archivedSessions ? onDeleteArchivedSession : undefined
              }
              onOpenCapabilityHub={onOpenCapabilityHub}
              renderCapabilitySection={renderCapabilitySection}
              oriaCoreModel={oriaCoreModel}
              renderAgentSection={renderAgentSection}
              renderArtifactsSection={renderArtifactsSection}
              renderMaintenanceSection={renderMaintenanceSection}
              inline
            />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-text-400">
              {loadingSettings}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
