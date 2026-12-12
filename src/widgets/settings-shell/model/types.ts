import type { ReactNode } from 'react';
import type { AppSettings } from '../../../types';
import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ConversationSemanticArchiveBatchController,
  ConversationSemanticArchiveController,
} from '../../../entities/session';
import type { AutomationProjectContext } from '../../../features/automation-management';
import type { OriaCoreModelCenterController } from '../../../features/model-management';
import type { ProductShellCapabilities } from '../../../shared/types/product-shell-capabilities';

export type CapabilityCenterPage = 'discover' | 'skills' | 'mcp' | 'automations';

export type SettingsGroupId = 'personal' | 'integrations' | 'coding' | 'archived';

export type SettingsView =
  | 'general'
  | 'appearance'
  | 'shortcuts'
  | 'data-privacy'
  | 'agents'
  | 'models'
  | 'permissions'
  | 'memory-context'
  | 'skills-plugins'
  | 'mcp'
  | 'browser'
  | 'computer-use'
  | 'pocket-server'
  | 'ssh'
  | 'agent-channels'
  | 'git'
  | 'worktrees'
  | 'usage'
  | 'engines-routing'
  | 'engines'
  | 'routing'
  | 'voice'
  | 'automations'
  | 'artifacts'
  | 'maintenance'
  | 'projects-workspaces'
  | 'environments'
  | 'terminal-execution'
  | 'archived-chats'
  | 'about'
  | 'diagnostics';

export type SettingsDestination =
  { kind: 'internal'; view: SettingsView } | { kind: 'capability'; page: CapabilityCenterPage };

export interface SettingsAvailability {
  about?: boolean;
  general?: boolean;
  appearance?: boolean;
  shortcuts?: boolean;
  dataPrivacy?: boolean;
  agents?: boolean;
  models?: boolean;
  permissions?: boolean;
  memoryContext?: boolean;
  capabilityCenter?: boolean;
  browser?: boolean;
  computerUse?: boolean;
  ssh?: boolean;
  pocketServer?: boolean;
  agentChannels?: boolean;
  git?: boolean;
  worktrees?: boolean;
  usage?: boolean;
  enginesRouting?: boolean;
  voice?: boolean;
  projectsWorkspaces?: boolean;
  environments?: boolean;
  terminalExecution?: boolean;
  archivedChats?: boolean;
  developerMode?: boolean;
  artifacts?: boolean;
  maintenance?: boolean;
}

export interface SettingsNavItem {
  id: string;
  label: string;
  description: string;
  keywords: readonly string[];
  destination: SettingsDestination;
}

export interface SettingsNavGroup {
  id: SettingsGroupId;
  label: string;
  items: SettingsNavItem[];
}

export interface OriaCoreModelSettingsBinding {
  controller: OriaCoreModelCenterController;
  profiles: readonly (string | null)[];
  selectedProfile: string | null;
  focusedProvider?: string | null;
}

export interface SettingsSectionLifecycle {
  onDirtyChange(dirty: boolean): void;
  requestDraftTransition(transition: () => void): void;
}

export interface SettingsPanelProps {
  capabilities?: ProductShellCapabilities['settings'];
  isOpen: boolean;
  settings: AppSettings;
  onClose: () => void;
  onUpdate: (updates: Partial<AppSettings>) => void;
  inline?: boolean;
  initialSection?: SettingsSection | SettingsView;
  sessionId?: string;
  automationProject?: AutomationProjectContext | null;
  showArchivedSessions?: boolean;
  archivedSessions?: ChatSession[];
  profileHandoffWorkflows?: readonly ConversationProfileHandoffWorkflow[];
  semanticArchiveController?: ConversationSemanticArchiveController;
  semanticArchiveBatchController?: ConversationSemanticArchiveBatchController;
  onRestoreArchivedSession?: (sessionId: string) => void | Promise<void>;
  onRestoreProfileHandoffWorkflow?: (workflowId: string) => void | Promise<void>;
  onDeleteArchivedSession?: (sessionId: string) => void | Promise<void>;
  onOpenCapabilityHub?: (page: CapabilityCenterPage) => void;
  renderCapabilitySection?: (
    page: CapabilityCenterPage,
    lifecycle: SettingsSectionLifecycle
  ) => ReactNode;
  oriaCoreModel?: OriaCoreModelSettingsBinding;
  renderAgentSection?: (lifecycle: SettingsSectionLifecycle) => ReactNode;
  /** Injected from modules (oria-shell) so widgets never depend on the modules layer. */
  renderArtifactsSection?: (
    lifecycle: SettingsSectionLifecycle,
    language: 'en' | 'zh'
  ) => ReactNode;
  /** Injected from modules (oria-shell) so widgets never depend on the modules layer. */
  renderMaintenanceSection?: (lifecycle: SettingsSectionLifecycle) => ReactNode;
}

export type SettingsSection =
  | 'general'
  | 'agents'
  | 'account'
  | 'appearance'
  | 'models'
  | 'sub-agents'
  | 'context-permissions'
  | 'connections'
  | 'integrations'
  | 'pocket-server'
  | 'ssh'
  | 'permissions'
  | 'capabilities'
  | 'skills-plugins'
  | 'mcp'
  | 'browser'
  | 'computer-use'
  | 'agent-channels'
  | 'voice'
  | 'voice-dictation'
  | 'git'
  | 'worktrees'
  | 'usage'
  | 'engines-routing'
  | 'engines'
  | 'routing'
  | 'automations'
  | 'artifacts'
  | 'maintenance'
  | 'plugins'
  | 'notifications'
  | 'memory'
  | 'data'
  | 'data-privacy'
  | 'archived-chats'
  | 'app-data'
  | 'advanced'
  | 'interface'
  | 'shortcuts'
  | 'hermes-desktop'
  | 'about'
  | 'self-check'
  | 'app-server'
  | 'logs';

export type SettingsTopLevel =
  | 'pocket-server'
  | 'voice'
  | 'general'
  | 'appearance'
  | 'models'
  | 'engines-routing'
  | 'skills-plugins'
  | 'automations'
  | 'agent-channels'
  | 'permissions'
  | 'memory-context'
  | 'projects-workspaces'
  | 'archived-chats'
  | 'about';

export interface SettingsTarget {
  topLevel: SettingsTopLevel;
  view: SettingsSection;
  anchor?: 'account' | 'appearance' | 'notifications' | 'app-data';
}
