import { useCallback, useEffect, useState } from 'react';
import type { ContextControlState } from '../../../entities/run';
import type { MessageFocusTarget } from '../components/ChatShell.utils';
import { parseMcpSourceCommand, type McpSourceParseResult } from '../../../features/mcp-config';
import type { CapabilityCenterPage, SettingsSection } from '../../../widgets/settings-shell';
import { MAX_RECENT_FILE_PATHS } from '../components/ChatShell.utils';
import { preloadSettingsPanel } from '../components/ChatShellOverlays';
import {
  readSummaryPanelPinned,
  reduceSummaryPanelToggle,
  writeSummaryPanelPinned,
  type SummaryPanelDisplayMode,
} from '../../../widgets/codex-shell';

export interface UiPanelState {
  isProgressPopoverOpen: boolean;
  setIsProgressPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isProgressPinned: boolean;
  setIsProgressPinned: React.Dispatch<React.SetStateAction<boolean>>;
  showFileExplorer: boolean;
  showSettings: boolean;
  settingsSection: SettingsSection | undefined;
  isSkillsAndPluginsOpen: boolean;
  setIsSkillsAndPluginsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  capabilityCenterInitialPage: CapabilityCenterPage;
  messageFocusTarget: MessageFocusTarget | null;
  setMessageFocusTarget: React.Dispatch<React.SetStateAction<MessageFocusTarget | null>>;
  expandedItemsBySession: Record<string, Record<string, boolean>>;
  setExpandedItemsBySession: React.Dispatch<
    React.SetStateAction<Record<string, Record<string, boolean>>>
  >;
  contextControlsBySession: Record<string, ContextControlState>;
  setContextControlsBySession: React.Dispatch<
    React.SetStateAction<Record<string, ContextControlState>>
  >;
  recentFilePaths: string[];
  setRecentFilePaths: React.Dispatch<React.SetStateAction<string[]>>;
  activeTimelineEventId: string;
  setActiveTimelineEventId: React.Dispatch<React.SetStateAction<string>>;
  stepFocusTarget: { sessionId: string; stepIds: string[]; nonce: number } | null;
  setStepFocusTarget: React.Dispatch<
    React.SetStateAction<{ sessionId: string; stepIds: string[]; nonce: number } | null>
  >;
  renameEdit: { sessionId: string; title: string } | null;
  setRenameEdit: React.Dispatch<React.SetStateAction<{ sessionId: string; title: string } | null>>;
  mcpSource: { open: boolean; result: McpSourceParseResult | null };
  setMcpSourceState: React.Dispatch<
    React.SetStateAction<{ open: boolean; result: McpSourceParseResult | null }>
  >;

  handleOpenFileExplorer: () => void;
  handleCloseFileExplorer: () => void;
  handleToggleProgress: (displayMode: SummaryPanelDisplayMode) => void;
  handleCloseSettings: () => void;
  handleCloseProgressPopover: () => void;
  handleClosePinnedProgress: () => void;
  handleOpenSettings: () => void;
  handleOpenSettingsSection: (section: SettingsSection) => void;
  handleOpenAppearanceSettings: () => void;
  handleOpenModelSettings: () => void;
  handleOpenPermissionSettings: () => void;
  handleOpenArchivedSessions: () => void;
  handleOpenSkillsAndPlugins: () => void;
  handleOpenCapabilityHub: (page: CapabilityCenterPage) => void;
  handleCloseSkillsAndPlugins: () => void;
  handleOpenShortcutsSettings: () => void;
  handleOpenHelp: () => void;
  handleRecentFileOpen: (filePath: string) => void;
  handleSlashCommand: (raw: string) => boolean;
  handleCloseMcpSource: () => void;
}

export function useUiPanelState(sessionId: string): UiPanelState {
  const [isProgressPopoverOpen, setIsProgressPopoverOpen] = useState(false);
  const [isProgressPinned, setIsProgressPinnedState] = useState(() =>
    readSummaryPanelPinned(sessionId)
  );
  const [showFileExplorer, setShowFileExplorer] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [isSkillsAndPluginsOpen, setIsSkillsAndPluginsOpen] = useState(false);
  const [capabilityCenterInitialPage, setCapabilityCenterInitialPage] =
    useState<CapabilityCenterPage>('discover');
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>();
  const [messageFocusTarget, setMessageFocusTarget] = useState<MessageFocusTarget | null>(null);
  const [expandedItemsBySession, setExpandedItemsBySession] = useState<
    Record<string, Record<string, boolean>>
  >({});
  const [contextControlsBySession, setContextControlsBySession] = useState<
    Record<string, ContextControlState>
  >({});
  const [recentFilePaths, setRecentFilePaths] = useState<string[]>([]);
  const [activeTimelineEventId, setActiveTimelineEventId] = useState('');
  const [stepFocusTarget, setStepFocusTarget] = useState<{
    sessionId: string;
    stepIds: string[];
    nonce: number;
  } | null>(null);
  const [renameEdit, setRenameEdit] = useState<{ sessionId: string; title: string } | null>(null);
  const [mcpSourceState, setMcpSourceState] = useState<{
    open: boolean;
    result: McpSourceParseResult | null;
  }>({ open: false, result: null });

  // --- Simple open/close handlers ---

  const handleOpenFileExplorer = useCallback(() => setShowFileExplorer(true), []);
  const handleCloseFileExplorer = useCallback(() => setShowFileExplorer(false), []);
  useEffect(() => {
    setIsProgressPinnedState(readSummaryPanelPinned(sessionId));
    setIsProgressPopoverOpen(false);
  }, [sessionId]);
  const setIsProgressPinned = useCallback<React.Dispatch<React.SetStateAction<boolean>>>(
    (next) => {
      setIsProgressPinnedState((current) => {
        const resolved = typeof next === 'function' ? next(current) : next;
        writeSummaryPanelPinned(sessionId, resolved);
        return resolved;
      });
    },
    [sessionId]
  );
  const handleToggleProgress = useCallback(
    (displayMode: SummaryPanelDisplayMode) => {
      const next = reduceSummaryPanelToggle(
        { isPopoverOpen: isProgressPopoverOpen, isPinned: isProgressPinned },
        displayMode
      );
      setIsProgressPopoverOpen(next.isPopoverOpen);
      if (next.isPinned !== isProgressPinned) setIsProgressPinned(next.isPinned);
    },
    [isProgressPinned, isProgressPopoverOpen, setIsProgressPinned]
  );

  const handleCloseSettings = useCallback(() => {
    setShowSettings(false);
    setSettingsSection(undefined);
  }, []);
  const handleCloseProgressPopover = useCallback(() => setIsProgressPopoverOpen(false), []);
  const handleClosePinnedProgress = useCallback(
    () => setIsProgressPinned(false),
    [setIsProgressPinned]
  );

  const handleOpenSettings = useCallback(() => {
    void preloadSettingsPanel();
    setSettingsSection(undefined);
    setShowSettings(true);
  }, []);
  const handleOpenSettingsSection = useCallback((section: SettingsSection) => {
    void preloadSettingsPanel();
    setSettingsSection(section);
    setShowSettings(true);
  }, []);
  const handleOpenAppearanceSettings = useCallback(() => {
    void preloadSettingsPanel();
    setSettingsSection('appearance');
    setShowSettings(true);
  }, []);
  const handleOpenModelSettings = useCallback(() => {
    void preloadSettingsPanel();
    setSettingsSection('models');
    setShowSettings(true);
  }, []);
  const handleOpenPermissionSettings = useCallback(() => {
    void preloadSettingsPanel();
    setSettingsSection('permissions');
    setShowSettings(true);
  }, []);
  const handleOpenArchivedSessions = useCallback(() => {
    void preloadSettingsPanel();
    setSettingsSection('data');
    setShowSettings(true);
  }, []);
  const handleOpenCapabilityHub = useCallback((page: CapabilityCenterPage) => {
    setShowSettings(false);
    setSettingsSection(undefined);
    setCapabilityCenterInitialPage(page);
    setIsSkillsAndPluginsOpen(true);
  }, []);
  const handleOpenSkillsAndPlugins = useCallback(() => {
    handleOpenCapabilityHub('discover');
  }, [handleOpenCapabilityHub]);
  const handleCloseSkillsAndPlugins = useCallback(() => {
    setIsSkillsAndPluginsOpen(false);
  }, []);
  const handleOpenShortcutsSettings = useCallback(() => {
    void preloadSettingsPanel();
    setSettingsSection('shortcuts');
    setShowSettings(true);
  }, []);
  const handleOpenHelp = useCallback(() => {
    void preloadSettingsPanel();
    setSettingsSection('about');
    setShowSettings(true);
  }, []);

  const handleRecentFileOpen = useCallback((filePath: string) => {
    setRecentFilePaths((current) =>
      [filePath, ...current.filter((item) => item !== filePath)].slice(0, MAX_RECENT_FILE_PATHS)
    );
  }, []);

  // Intercept composer slash commands (e.g. `/source ...`) before they reach the
  // agent: open the relevant local panel instead of sending a chat message.
  const handleSlashCommand = useCallback((raw: string): boolean => {
    if (!/^\/source\b/i.test(raw.trim())) return false;
    setMcpSourceState({ open: true, result: parseMcpSourceCommand(raw) });
    return true;
  }, []);
  const handleCloseMcpSource = useCallback(() => {
    setMcpSourceState({ open: false, result: null });
  }, []);

  return {
    isProgressPopoverOpen,
    setIsProgressPopoverOpen,
    isProgressPinned,
    setIsProgressPinned,
    showFileExplorer,
    showSettings,
    settingsSection,
    isSkillsAndPluginsOpen,
    setIsSkillsAndPluginsOpen,
    capabilityCenterInitialPage,
    messageFocusTarget,
    setMessageFocusTarget,
    expandedItemsBySession,
    setExpandedItemsBySession,
    contextControlsBySession,
    setContextControlsBySession,
    recentFilePaths,
    setRecentFilePaths,
    activeTimelineEventId,
    setActiveTimelineEventId,
    stepFocusTarget,
    setStepFocusTarget,
    renameEdit,
    setRenameEdit,
    mcpSource: mcpSourceState,
    setMcpSourceState,

    handleOpenFileExplorer,
    handleCloseFileExplorer,
    handleToggleProgress,
    handleCloseSettings,
    handleCloseProgressPopover,
    handleClosePinnedProgress,
    handleOpenSettings,
    handleOpenSettingsSection,
    handleOpenAppearanceSettings,
    handleOpenModelSettings,
    handleOpenPermissionSettings,
    handleOpenArchivedSessions,
    handleOpenSkillsAndPlugins,
    handleOpenCapabilityHub,
    handleCloseSkillsAndPlugins,
    handleOpenShortcutsSettings,
    handleOpenHelp,
    handleRecentFileOpen,
    handleSlashCommand,
    handleCloseMcpSource,
  };
}
