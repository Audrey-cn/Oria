import { useAppStore } from '../../../stores/useAppStore';
import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ArrowLeft, X } from 'lucide-react';

import { formatSettingsError } from './formatSettingsError';
import { notificationService } from '../../../entities/notification';
import { SettingsPage, useConfirmStore } from '../../../shared/ui';
import { FULL_PRODUCT_SHELL_CAPABILITIES } from '../../../shared/types/product-shell-capabilities';
import type {
  CapabilityCenterPage,
  SettingsAvailability,
  SettingsDestination,
  SettingsPanelProps,
  SettingsSectionLifecycle,
  SettingsTopLevel,
  SettingsView,
} from '../model/types';
import { buildSettingsCatalog, resolveSettingsDestination } from '../model/catalog';
import {
  buildSettingsRowDocuments,
  buildSettingsSubsectionDocuments,
  buildSettingsSearchIndex,
  searchSettingsDocuments,
} from '../model/search-documents';
import { i18n } from '../model/i18n';
import { canLeaveSettingsView } from '../model/leave-guard';
import { settingsPageWidthFor, type SettingsPane } from '../model/presentation';
import { SettingsContentRouter } from './SettingsContentRouter';
import { settingsPageFor, settingsTabsFor } from '../model/settings-pages';
import { SettingsPageTabs } from './SettingsPageTabs';
import {
  SettingsNavigation,
  SettingsBackButton,
  settingsReturnActionClassName,
} from './SettingsNavigation';
import { SettingsSearch, SettingsSearchResults } from './SettingsSearch';

// Hosts without an inline capability renderer (legacy shell) route these rows
// to the shared capability hub instead of showing an empty pane.
const CAPABILITY_ROW_PAGES: Partial<Record<string, CapabilityCenterPage>> = {
  'skills-plugins': 'discover',
  mcp: 'mcp',
  automations: 'automations',
};

const PAGE_SUBTITLE_KEYS = {
  'pocket-server': 'pocketServer',
  general: 'generalPageSubtitle',
  appearance: 'appearancePageSubtitle',
  models: 'modelsScopeHint',
  'engines-routing': 'enginesRoutingSubtitle',
  'skills-plugins': 'pluginsSectionSubtitle',
  automations: 'automationsPageSubtitle',
  'agent-channels': 'channelsPageSubtitle',
  permissions: 'permissionsPageSubtitle',
  'memory-context': 'memoryPageSubtitle',
  'projects-workspaces': 'projectsPageSubtitle',
  'archived-chats': 'archivePageSubtitle',
  voice: 'voice',
  about: 'aboutPageSubtitle',
} as const satisfies Record<SettingsTopLevel, keyof typeof i18n.en>;

function hasCompleteOriaCoreRuntimeBindings(
  bindings: Partial<ElectronAPI['oriaCore']> | undefined
): boolean {
  return Boolean(
    bindings?.getTerminalBackends &&
    bindings?.selectTerminalBackend &&
    bindings?.restartOriaCoreGateway &&
    bindings?.getHubActionStatus
  );
}

function hasCompleteOriaCoreSafetyBindings(
  bindings: Partial<ElectronAPI['oriaCore']> | undefined
): boolean {
  return Boolean(bindings?.getSafetyConfig && bindings?.saveSafetyConfig);
}

function hasCompleteOriaCoreMessagingBindings(
  bindings: Partial<ElectronAPI['oriaCore']> | undefined
): boolean {
  return Boolean(
    bindings?.listMessagingPlatforms &&
    bindings?.updateMessagingPlatform &&
    bindings?.restartMessagingPlatform &&
    bindings?.testMessagingPlatform &&
    bindings?.listMessagingPairings &&
    bindings?.approveMessagingPairing &&
    bindings?.revokeMessagingPairing
  );
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    target.isContentEditable ||
    target.closest('[contenteditable="true"]') != null
  );
}

function SettingsContent({
  capabilities = FULL_PRODUCT_SHELL_CAPABILITIES.settings,
  settings,
  onClose,
  onUpdate,
  initialSection,
  inline = false,
  showArchivedSessions = true,
  archivedSessions = [],
  profileHandoffWorkflows = [],
  semanticArchiveController,
  semanticArchiveBatchController,
  onRestoreArchivedSession,
  onRestoreProfileHandoffWorkflow,
  onDeleteArchivedSession,
  onOpenCapabilityHub,
  oriaCoreModel,
  renderAgentSection,
  renderCapabilitySection,
  renderArtifactsSection,
  renderMaintenanceSection,
}: Omit<SettingsPanelProps, 'isOpen'>) {
  const language = settings.language === 'zh' ? 'zh' : 'en';
  const t = useMemo(() => ({ ...i18n.en, ...i18n[language] }), [language]);
  const desktopApi = typeof window === 'undefined' ? undefined : window.electronAPI;
  const oriaCoreApi = desktopApi?.oriaCore;
  const oriaCoreBindings = oriaCoreApi as Partial<ElectronAPI['oriaCore']> | undefined;
  const permissionBindingsAvailable = hasCompleteOriaCoreSafetyBindings(oriaCoreBindings);
  const memoryBindingsAvailable = Boolean(
    oriaCoreBindings?.getMemoryConfig && oriaCoreBindings?.saveMemoryConfig
  );
  const dataActionsAvailable = Boolean(
    desktopApi?.openDataDirectory ||
    desktopApi?.settingsMaintenance?.exportData ||
    desktopApi?.settingsMaintenance?.clearCache
  );
  const workspaceBindingsAvailable = Boolean(
    desktopApi?.modelSettings?.getDefaultProjectDir &&
    desktopApi.modelSettings.setDefaultProjectDir &&
    desktopApi.modelSettings.pickDefaultProjectDir
  );
  const environmentBindingsAvailable = Boolean(
    oriaCoreBindings?.listEnvVars &&
    oriaCoreBindings?.setEnvVar &&
    oriaCoreBindings?.deleteEnvVar &&
    oriaCoreBindings?.revealEnvVar
  );
  const runtimeBindingsAvailable = hasCompleteOriaCoreRuntimeBindings(oriaCoreBindings);
  const messagingBindingsAvailable = hasCompleteOriaCoreMessagingBindings(oriaCoreBindings);
  const capabilityHubAvailable = Boolean(renderCapabilitySection ?? onOpenCapabilityHub);
  const browserBindingsAvailable = Boolean(oriaCoreApi);
  const computerUseAvailable = Boolean(
    typeof window !== 'undefined' && window.electronAPI?.computerUse
  );
  const sshAvailable = Boolean(typeof window !== 'undefined' && window.electronAPI?.ssh);
  const worktreesAvailable = typeof desktopApi?.worktree?.oriaCore?.listAll === 'function';
  const hasInlineCapabilitySections = Boolean(renderCapabilitySection);
  const hasAgentSection = Boolean(renderAgentSection);
  const enginesRoutingAvailable =
    typeof desktopApi?.cliAgentBot?.getRoutingPolicy === 'function' &&
    typeof desktopApi.cliAgentBot.saveRoutingPolicy === 'function' &&
    typeof desktopApi.cliAgentBot.testEngine === 'function';
  const availability: SettingsAvailability = useMemo(
    () => ({
      about: true,
      general: capabilities.sections.general,
      appearance: capabilities.sections.general,
      shortcuts: capabilities.advancedSections.shortcuts,
      dataPrivacy: capabilities.sections.dataPrivacy && dataActionsAvailable,
      agents: hasAgentSection,
      models: capabilities.sections.models,
      permissions: capabilities.sections.permissions && permissionBindingsAvailable,
      memoryContext: memoryBindingsAvailable,
      capabilityCenter: capabilityHubAvailable,
      browser: browserBindingsAvailable,
      computerUse: computerUseAvailable,
      ssh: sshAvailable,
      pocketServer: true,
      agentChannels: messagingBindingsAvailable,
      git: true,
      worktrees: worktreesAvailable,
      usage: capabilities.sections.models,
      enginesRouting: capabilities.sections.models && enginesRoutingAvailable,
      voice: true,
      projectsWorkspaces: workspaceBindingsAvailable,
      environments: environmentBindingsAvailable,
      terminalExecution: runtimeBindingsAvailable,
      archivedChats: Boolean(showArchivedSessions),
      developerMode: capabilities.sections.advanced,
      artifacts: false,
      maintenance: Boolean(renderMaintenanceSection),
    }),
    [
      capabilities.advancedSections.shortcuts,
      capabilities.sections.advanced,
      capabilities.sections.dataPrivacy,
      capabilities.sections.general,
      capabilities.sections.models,
      capabilities.sections.permissions,
      capabilityHubAvailable,
      browserBindingsAvailable,
      computerUseAvailable,
      dataActionsAvailable,
      sshAvailable,
      environmentBindingsAvailable,
      enginesRoutingAvailable,
      memoryBindingsAvailable,
      messagingBindingsAvailable,
      permissionBindingsAvailable,
      hasAgentSection,
      runtimeBindingsAvailable,
      showArchivedSessions,
      renderMaintenanceSection,
      workspaceBindingsAvailable,
      worktreesAvailable,
    ]
  );
  const catalog = useMemo(() => {
    const built = buildSettingsCatalog({
      labels: {
        groups: {
          personal: t.groupGeneral,
          integrations: t.groupIntelligence,
          coding: t.groupSafety,
          archived: t.groupWorkspace,
        },
        views: {
          general: t.generalAndAppearance,
          appearance: t.appearance,
          shortcuts: t.shortcuts,
          'data-privacy': t.dataPrivacy,
          agents: t.agents,
          models: t.modelsAndRouting,
          permissions: t.safetyPermissions,
          'memory-context': t.memoryData,
          'skills-plugins': t.extensionsAndAutomation,
          mcp: t.mcpServers,
          browser: t.browser,
          'computer-use': t.computerUsePage,
          ssh: t.sshConnections,
          'pocket-server': t.pocketServer,
          'agent-channels': t.connectionsAndChannels,
          git: t.git,
          worktrees: t.worktrees,
          usage: t.usage,
          'engines-routing': t.enginesRoutingTab,
          engines: t.enginesTab,
          routing: t.taskRoutingTab,
          voice: t.voiceAndBrowser,
          automations: t.automationTitle,
          'projects-workspaces': t.workspaceAndDevelopment,
          environments: t.environments,
          'terminal-execution': t.terminalExecution,
          'archived-chats': t.archivedThreadsTitle,
          about: t.aboutAndDiagnostics,
          diagnostics: t.diagnostics,
          artifacts: t.artifacts,
          maintenance: t.maintenance,
        },
      },
      availability,
    });
    if (hasInlineCapabilitySections) return built;
    return built.map((group) => ({
      ...group,
      items: group.items.map((item) => {
        const page = CAPABILITY_ROW_PAGES[item.id];
        return page && availability.capabilityCenter
          ? { ...item, destination: { kind: 'capability', page } as const }
          : item;
      }),
    }));
  }, [availability, hasInlineCapabilitySections, t]);
  const destinationForInitialSection = useCallback(() => {
    const requested = resolveSettingsDestination(initialSection);
    const tabs = settingsTabsFor(settingsPageFor(requested.view), availability);
    const tab =
      tabs.find((tab) => tab.view === requested.view) ??
      tabs[0] ??
      (availability.general ? { view: 'appearance' as const } : undefined) ??
      catalog
        .flatMap((group) => group.items)
        .flatMap(({ destination }) =>
          destination.kind === 'internal'
            ? settingsTabsFor(settingsPageFor(destination.view), availability)
            : []
        )[0];
    return {
      kind: 'internal' as const,
      view: tab?.view ?? 'about',
      revealedSection: initialSection === 'interface' ? 'appearance' : initialSection,
    };
  }, [availability, catalog, initialSection]);
  const [destination, setDestination] = useState<
    Extract<SettingsDestination, { kind: 'internal' }> & {
      revealedSection?: SettingsPanelProps['initialSection'];
    }
  >(destinationForInitialSection);
  const previousInitialSectionRef = useRef(initialSection);
  const revealDetail =
    initialSection === 'voice-dictation' ||
    initialSection === 'diagnostics' ||
    initialSection === 'self-check' ||
    initialSection === 'logs';
  const [pane, setPane] = useState<SettingsPane>(revealDetail ? 'detail' : 'directory');
  const directoryRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const focusAfterPaneChange = useRef<'directory' | 'search' | 'detail' | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const isCompact = useCallback(() => {
    const directory = directoryRef.current;
    return (
      directory?.ownerDocument?.defaultView
        ?.getComputedStyle(directory)
        .getPropertyValue('--settings-compact') === '1'
    );
  }, []);
  const openDirectory = useCallback(
    (focus: 'directory' | 'search' = 'directory') => {
      if (pane === 'directory' || !isCompact()) {
        searchInputRef.current?.focus();
        if (focus === 'search') searchInputRef.current?.select();
        return;
      }
      focusAfterPaneChange.current = focus;
      setPane('directory');
    },
    [isCompact, pane]
  );

  useEffect(() => {
    const focus = focusAfterPaneChange.current;
    focusAfterPaneChange.current = null;
    if (focus === 'detail') {
      mainRef.current?.focus({ preventScroll: true });
    } else if (focus) {
      searchInputRef.current?.focus();
      if (focus === 'search') searchInputRef.current?.select();
    }
  }, [pane]);
  const dirtyRef = useRef(false);
  const leaveConfirmationPendingRef = useRef(false);
  const ownerRef = useRef<{ view: SettingsView }>({
    view: destination.view,
  });

  const [pendingFlash, setPendingFlash] = useState<{ key: number; rowId?: string } | null>(null);

  useEffect(() => {
    if (destination.revealedSection !== 'voice-dictation') return;
    setPendingFlash((previous) => ({ key: (previous?.key ?? 0) + 1, rowId: 'voice.dictation' }));
  }, [destination]);

  useEffect(() => {
    const main = mainRef.current;
    if (main) main.scrollTop = 0;
  }, [destination]);

  // 镜像自 Codex v26.818.41509 OXl 搜索跳转高亮（R3-4，无源码形态；关键帧数值逐字）：
  // 目标元素 scrollIntoView 居中 + 450ms ghost-hover 闪烁（行级目标优先，回落页头）。
  // 行内容可能晚于本 effect 挂载（视图懒加载）：镜像 OXl 的 MutationObserver 等目标出现。
  useEffect(() => {
    if (!pendingFlash) return;
    const root = mainRef.current;
    if (!root) return;
    const flash = (frame: HTMLElement) => {
      // Row targets can live in a folded section of a consolidated page.
      let ancestor: HTMLElement | null = frame;
      while (ancestor && ancestor !== root) {
        if (ancestor.tagName === 'DETAILS') (ancestor as HTMLDetailsElement).open = true;
        ancestor = ancestor.parentElement;
      }
      frame.scrollIntoView?.({ block: 'center' });
      if (typeof frame.animate !== 'function') return;
      const styles = getComputedStyle(document.body);
      // The ghost flash must follow the theme: read the token channels and wrap
      // them in hsl() (the token stores `h s% l% / a`, and the old raw
      // `--control-hover` read always missed → white flash in light theme).
      const hoverChannels = styles.getPropertyValue('--control-bg-hover').trim();
      const ghost = hoverChannels ? `hsl(${hoverChannels})` : 'rgba(255, 255, 255, 0.08)';
      frame.animate(
        [
          { backgroundColor: ghost },
          { backgroundColor: ghost, offset: 0.35 },
          { backgroundColor: 'transparent' },
        ],
        { duration: 450, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
      );
    };
    const header = root.querySelector('[data-settings-page-header]');
    if (!pendingFlash.rowId) {
      if (header) flash(header as HTMLElement);
      return;
    }
    const existing = root.querySelector(`[data-settings-row-id="${pendingFlash.rowId}"]`);
    if (existing) {
      flash(existing as HTMLElement);
      return;
    }
    const observer = new MutationObserver(() => {
      const target = root.querySelector(`[data-settings-row-id="${pendingFlash.rowId}"]`);
      if (target) {
        observer.disconnect();
        flash(target as HTMLElement);
      }
    });
    observer.observe(root, { childList: true, subtree: true });
    const timeout = window.setTimeout(() => observer.disconnect(), 2000);
    return () => {
      observer.disconnect();
      window.clearTimeout(timeout);
    };
  }, [pendingFlash]);

  // 镜像自 Codex xn SearchInput：设置内 ⌘F / Ctrl+F 聚焦搜索框并全选（§3.5）。
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'f'
      )
        return;
      const target = event.target;
      if (
        target === searchInputRef.current ||
        (target instanceof HTMLElement &&
          (['input', 'textarea'].includes(target.tagName.toLowerCase()) ||
            target.isContentEditable))
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      openDirectory('search');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [openDirectory]);

  const activeView: SettingsView = destination.view;
  const { revealedSection } = destination;
  useEffect(() => {
    if (!revealedSection || revealedSection === activeView) return;
    mainRef.current
      ?.querySelector<HTMLElement>(
        `[data-settings-subsection="${revealedSection}"], [data-settings-view="${revealedSection}"], [data-settings-anchor="${revealedSection}"]`
      )
      ?.scrollIntoView?.({ block: 'start' });
  }, [activeView, revealedSection]);
  if (ownerRef.current.view !== activeView) {
    ownerRef.current = { view: activeView };
  }
  const requestLeave = useCallback(
    async (transition: () => void) => {
      const owner = ownerRef.current;
      if (!dirtyRef.current) {
        transition();
        return;
      }
      if (leaveConfirmationPendingRef.current) return;
      leaveConfirmationPendingRef.current = true;
      let confirmed: boolean;
      try {
        // 镜像自 Codex v26.818.41509 settings.unsavedChanges.*（R1 文案）；
        // 描述句「自定义说明」按 NC 草稿域泛化为「更改」。
        confirmed = await useConfirmStore.getState().showConfirm({
          title: t.discardChangesTitle,
          message: t.discardChangesDescription,
          cancelLabel: t.keepEditing,
          confirmLabel: t.discardChanges,
          danger: true,
        });
      } catch {
        return;
      } finally {
        leaveConfirmationPendingRef.current = false;
      }
      if (ownerRef.current !== owner) return;
      if (!canLeaveSettingsView({ dirty: dirtyRef.current, confirmed })) return;
      dirtyRef.current = false;
      transition();
    },
    [t]
  );
  useEffect(() => {
    const changed = previousInitialSectionRef.current !== initialSection;
    previousInitialSectionRef.current = initialSection;
    const available = settingsTabsFor(settingsPageFor(activeView), availability).some(
      (tab) => tab.view === activeView
    );
    if (!changed && available) return;
    const next = destinationForInitialSection();
    const move = () => {
      setDestination(next);
      if (changed && revealDetail) setPane('detail');
    };
    if (available) void requestLeave(move);
    else {
      dirtyRef.current = false;
      move();
    }
  }, [
    activeView,
    availability,
    destinationForInitialSection,
    initialSection,
    requestLeave,
    revealDetail,
  ]);
  const lifecycle = useMemo<SettingsSectionLifecycle>(() => {
    const owner = ownerRef.current;
    const ownedView = activeView;
    return {
      onDirtyChange: (dirty) => {
        if (ownerRef.current !== owner || owner.view !== ownedView) return;
        dirtyRef.current = dirty;
      },
      requestDraftTransition: (transition) => {
        if (ownerRef.current !== owner || owner.view !== ownedView) return;
        void requestLeave(transition);
      },
    };
  }, [activeView, requestLeave]);
  const onNavigate = useCallback(
    (next: SettingsDestination, options?: { source?: 'search'; rowId?: string }) => {
      void requestLeave(() => {
        if (next.kind === 'internal') {
          const tabs = settingsTabsFor(settingsPageFor(next.view), availability);
          if (!tabs.map((tab) => tab.view).includes(next.view) && tabs[0]) {
            next = { kind: 'internal', view: tabs[0].view };
          }
        }
        if (next.kind === 'capability') {
          onClose();
          onOpenCapabilityHub?.(next.page);
          return;
        }
        const compact = isCompact();
        if (options?.source === 'search') {
          if (!compact) setSearchQuery('');
          setPendingFlash({ key: (pendingFlash?.key ?? 0) + 1, rowId: options.rowId });
        }
        if (compact && pane === 'directory') focusAfterPaneChange.current = 'detail';
        setDestination({
          ...next,
          ...(options?.rowId === 'models.bots' ? { revealedSection: 'agents' as const } : {}),
        });
        setPane('detail');
      });
    },
    [availability, isCompact, onClose, onOpenCapabilityHub, pane, pendingFlash?.key, requestLeave]
  );
  const guideSsh = useCallback(
    (prompt: string) => {
      void requestLeave(() => {
        onClose();
        useAppStore.getState().setPendingLaunchTask({ space: 'workbench', prompt });
      });
    },
    [onClose, requestLeave]
  );

  const requestClose = useCallback(() => {
    void requestLeave(onClose);
  }, [onClose, requestLeave]);

  // 镜像自 Codex settings-page-D-6MG6rZ.js (Pn)：Esc 关闭设置；焦点在文本输入控件
  // 或打开的对话框内时不响应（§3.5 行为契约）。捕获阶段先于 overlay 的 Esc 层执行。
  // 对话框守卫同时识别 Radix（data-state）与自研 shared/ui/Modal（无 data-state）。
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isTextEntryTarget(event.target)) return;
      const target = event.target;
      const dialog =
        target instanceof HTMLElement
          ? target.closest('[role="dialog"], [role="alertdialog"]')
          : null;
      const detail = mainRef.current;
      const overlay = detail?.closest?.('[data-settings-overlay]');
      // Focus may still be on the opener for a frame after mounting a modal.
      // Yield to its dismiss layer even when the modal is portaled to body.
      if (
        detail?.ownerDocument &&
        Array.from(
          detail.ownerDocument.querySelectorAll(
            '[role="dialog"][aria-modal="true"], [role="alertdialog"], [data-settings-shell] [role="dialog"]'
          )
        ).some(
          (layer) =>
            layer !== overlay &&
            !layer.contains(detail) &&
            !layer.closest('[hidden], [inert], [aria-hidden="true"], [data-state="closed"]')
        )
      )
        return;
      if (
        pane === 'detail' &&
        isCompact() &&
        target instanceof HTMLElement &&
        detail?.contains(target) &&
        (!dialog || dialog.contains(detail))
      ) {
        event.preventDefault();
        event.stopPropagation();
        openDirectory();
        return;
      }
      // The settings focus trap is itself a dialog. Only a nested or
      // unrelated dialog owns Escape ahead of this settings panel.
      if (dialog && dialog !== overlay) return;
      event.preventDefault();
      event.stopPropagation();
      requestClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isCompact, openDirectory, pane, requestClose]);

  // 设置内搜索（Codex xn SearchInput 形态）：⌘F 聚焦在 B2 随文档级索引一起接线。
  const searchActive = searchQuery.trim().length > 0;
  const searchIndex = useMemo(() => {
    const searchableGroups = catalog.map((group) => ({
      ...group,
      items: group.items.flatMap((page) =>
        settingsTabsFor(page.id as SettingsTopLevel, availability).map((tab, index) => {
          const label = t[tab.labelKey as keyof typeof t] ?? tab.labelKey;
          return {
            id: tab.view,
            label,
            description: label,
            keywords: index === 0 ? [page.label] : [],
            destination: { kind: 'internal' as const, view: tab.view },
          };
        })
      ),
    }));
    const optionalRows: Record<string, boolean> = {
      'appearance.translucency': typeof desktopApi?.setTranslucency === 'function',
      'appearance.ui-scale': typeof desktopApi?.zoom === 'object',
      'appearance.keep-awake': typeof desktopApi?.setKeepAwake === 'function',
    };
    const rows = availability.general
      ? buildSettingsRowDocuments(language).filter(
          (doc) => !doc.rowId || optionalRows[doc.rowId] !== false
        )
      : [];
    return buildSettingsSearchIndex(searchableGroups, [
      ...rows,
      ...buildSettingsSubsectionDocuments(language, availability),
    ]);
  }, [availability, catalog, desktopApi, language, t]);
  const searchMatches = useMemo(
    () => (searchActive ? searchSettingsDocuments(searchIndex, searchQuery) : []),
    [searchActive, searchIndex, searchQuery]
  );
  const searchResults = useMemo(
    () =>
      searchMatches.map((match) => ({
        id:
          match.destination.kind === 'capability' ? match.destination.page : match.destination.view,
        label: match.label,
        panelLabel: match.rowId != null ? match.panelLabel : undefined,
        rowId: match.rowId,
        description: match.panelLabel,
        keywords: [],
        destination: match.destination,
      })),
    [searchMatches]
  );
  const [highlightedResult, setHighlightedResult] = useState(0);
  useEffect(() => {
    setHighlightedResult(0);
  }, [searchQuery]);
  const onSearchInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setSearchQuery('');
        searchInputRef.current?.focus();
        return;
      }
      if (searchMatches.length === 0) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setHighlightedResult((index) => (index + 1) % searchMatches.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setHighlightedResult((index) => (index - 1 + searchMatches.length) % searchMatches.length);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const match = searchMatches[Math.min(highlightedResult, searchMatches.length - 1)];
        if (!match) return;
        onNavigate(match.destination, { source: 'search', rowId: match.rowId });
      }
    },
    [highlightedResult, onNavigate, searchMatches]
  );

  const [actionError, setActionError] = useState('');
  const [notificationTestStatus, setNotificationTestStatus] = useState<{ message: string } | null>(
    null
  );
  const bannerDestination = useRef<typeof destination | null>(null);
  const notificationAttempt = useRef(0);

  useLayoutEffect(() => {
    bannerDestination.current = destination;
    setActionError('');
    setNotificationTestStatus(null);
    return () => {
      bannerDestination.current = null;
      notificationAttempt.current += 1;
    };
  }, [destination]);

  useEffect(() => {
    if (!notificationTestStatus) return;
    const timeout = window.setTimeout(() => setNotificationTestStatus(null), 6000);
    return () => window.clearTimeout(timeout);
  }, [notificationTestStatus]);

  const reportActionError = useCallback(
    (message: string) => {
      if (bannerDestination.current === destination) setActionError(message);
    },
    [destination]
  );

  const dismissActionBanner = () => {
    notificationAttempt.current += 1;
    setActionError('');
    setNotificationTestStatus(null);
  };

  const sendTestNotification = useCallback(async () => {
    if (bannerDestination.current !== destination) return;
    const attempt = ++notificationAttempt.current;
    setActionError('');
    setNotificationTestStatus(null);
    const zh = language === 'zh';
    const permissionHint = zh
      ? '未收到通知？请在 macOS 系统设置 → 通知 中允许 Oria（开发环境可能显示为 Electron），并检查专注模式。'
      : 'No notification? Allow Oria (or Electron in development) in macOS System Settings → Notifications, and check Focus mode.';
    const fallback =
      settings.inAppNotifications !== false
        ? zh
          ? '测试通知已添加到应用内。'
          : 'Test notification added in the app.'
        : '';
    notificationService.add({
      title: t.notificationTestTitle,
      message: zh
        ? '这是一条 Oria 应用内测试通知。'
        : 'This is an in-app test notification from Oria.',
      type: 'success',
      showSystemNotification: false,
    });
    if (!settings.systemNotifications) {
      setNotificationTestStatus({
        message: zh ? `系统通知已关闭。${fallback}` : `System notifications are off. ${fallback}`,
      });
      return;
    }
    const api = typeof window !== 'undefined' ? window.electronAPI?.notifications : undefined;
    if (!api?.show) {
      setActionError(
        zh
          ? `桌面通知暂不可用。${fallback} ${permissionHint}`
          : `Desktop notifications are unavailable in this environment. ${fallback} ${permissionHint}`
      );
      return;
    }
    try {
      const result = await api.show({
        title: t.notificationTestTitle,
        body: t.notificationTestMessage,
        type: 'success',
        silent: false,
      });
      if (notificationAttempt.current !== attempt) return;
      if (result?.success !== true || result.supported !== true) {
        setActionError(
          zh
            ? `无法请求桌面通知。${fallback} ${permissionHint}`
            : `Desktop notification could not be requested. ${fallback} ${permissionHint}`
        );
        return;
      }
      setNotificationTestStatus({
        message: zh
          ? `已请求发送测试通知。${permissionHint}`
          : `Test notification requested. ${permissionHint}`,
      });
    } catch {
      if (notificationAttempt.current !== attempt) return;
      setActionError(
        zh
          ? `无法请求桌面通知。${fallback} ${permissionHint}`
          : `Desktop notification could not be requested. ${fallback} ${permissionHint}`
      );
    }
  }, [
    destination,
    language,
    settings.inAppNotifications,
    settings.systemNotifications,
    t.notificationTestMessage,
    t.notificationTestTitle,
  ]);
  const openDataDirectory = useCallback(async () => {
    reportActionError('');
    try {
      const result = await window.electronAPI?.openDataDirectory?.();
      if (result && !result.ok) reportActionError(result.error ?? t.openDataDirectoryError);
    } catch (error) {
      reportActionError(error instanceof Error ? error.message : t.openDataDirectoryError);
    }
  }, [reportActionError, t.openDataDirectoryError]);

  const activePage = settingsPageFor(activeView);
  const pageTabs = settingsTabsFor(activePage, availability);
  const activeItem = catalog.flatMap((group) => group.items).find((item) => item.id === activePage);
  const sectionTitle = activeItem?.label ?? t.settings;
  const sectionSubtitle =
    activeView === 'ssh'
      ? t.sshSectionSubtitle
      : activeView === 'mcp'
        ? t.mcpSectionSubtitle
        : t[PAGE_SUBTITLE_KEYS[activePage]];
  const compactBackButton = (
    <button
      type="button"
      data-settings-compact-back
      aria-label={t.backToSettings}
      onClick={() => openDirectory()}
      className={`mb-4 min-h-[34px] px-3 text-sm ${settingsReturnActionClassName}`}
    >
      <ArrowLeft aria-hidden="true" className="icon-sm" />
      {t.backToSettings}
    </button>
  );

  return (
    <div
      data-settings-shell
      data-settings-layout="page"
      data-settings-pane={pane}
      className={
        inline
          ? 'settings-shell-grid relative h-full w-full overflow-hidden bg-app text-text-100 dark:bg-[var(--oria-surface-canvas)]'
          : 'settings-shell-grid relative h-[min(720px,calc(100vh-32px))] min-h-0 w-[min(1040px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-border bg-panel-elevated text-text-100 shadow-modal dark:bg-[var(--oria-surface-canvas)]'
      }
    >
      <aside
        ref={directoryRef}
        data-settings-directory
        data-pane-active={pane === 'directory'}
        className="surface-panel flex min-h-0 min-w-0 flex-col border-r-0 bg-[var(--oria-surface-sidebar)]"
      >
        {inline ? (
          <div aria-hidden className="draggable h-[var(--oria-topbar-h)] w-full shrink-0" />
        ) : null}
        {inline ? (
          <div className="no-drag px-2 pb-1 pt-2">
            <SettingsBackButton label={t.backToApp} onBack={requestClose} />
          </div>
        ) : (
          <div className="draggable mb-3 flex h-[var(--oria-header-h)] items-center justify-between border-b border-[var(--oria-border-hairline)] px-5">
            <div className="text-base font-semibold">{t.settings}</div>
            <button
              type="button"
              aria-label={t.close}
              onClick={requestClose}
              className="no-drag flex h-8 w-8 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100"
            >
              <X size={16} />
            </button>
          </div>
        )}
        {inline ? (
          <div data-settings-nav-title className="sr-only">
            {t.settings}
          </div>
        ) : null}
        <div className="px-2">
          <SettingsSearch
            query={searchQuery}
            onQueryChange={setSearchQuery}
            labels={{
              searchSettings: t.searchSettings,
              searchPlaceholder: t.settingsSearchPlaceholder,
              clearSearch: t.clearSettingsSearch,
            }}
            inputRef={searchInputRef}
            onInputKeyDown={onSearchInputKeyDown}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {searchActive ? (
            <SettingsSearchResults
              results={searchResults}
              highlightedIndex={highlightedResult}
              labels={{ noResults: t.noSettingsSearchResults }}
              onHoverResult={setHighlightedResult}
              onNavigate={(next, rowId) => onNavigate(next, { source: 'search', rowId })}
            />
          ) : (
            <SettingsNavigation
              groups={catalog}
              active={destination}
              labels={{ settings: t.settings }}
              onNavigate={onNavigate}
            />
          )}
        </div>
      </aside>

      <main
        ref={mainRef}
        tabIndex={-1}
        data-settings-detail
        data-pane-active={pane === 'detail'}
        className="min-w-0 overflow-y-auto scrollbar-stable bg-app p-[var(--settings-page-padding)] dark:bg-[var(--oria-surface-canvas)]"
      >
        <SettingsPage
          title={sectionTitle}
          subtitle={sectionSubtitle}
          width={settingsPageWidthFor(activeView)}
          backSlot={pane === 'detail' ? compactBackButton : undefined}
        >
          {actionError || notificationTestStatus ? (
            <div
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-5 ${
                actionError
                  ? 'border-danger/25 bg-danger/10 text-danger'
                  : 'border-border-subtle bg-control/40 text-text-400'
              }`}
            >
              <p
                className="min-w-0 flex-1"
                data-settings-action-error={actionError ? '' : undefined}
                role={actionError ? 'alert' : 'status'}
              >
                {actionError
                  ? formatSettingsError(actionError, language)
                  : notificationTestStatus?.message}
              </p>
              <button
                type="button"
                aria-label={t.dismissActionBanner}
                onClick={dismissActionBanner}
                className="rounded p-0.5 hover:bg-control-hover focus-visible:outline-2"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ) : null}
          <div>
            <SettingsPageTabs
              tabs={pageTabs}
              activeView={activeView}
              labels={t}
              onNavigate={onNavigate}
            />
            <div
              id="settings-tab-panel"
              tabIndex={pageTabs.length > 1 ? 0 : undefined}
              role={pageTabs.length > 1 ? 'tabpanel' : undefined}
              aria-labelledby={pageTabs.length > 1 ? `settings-tab-${activeView}` : undefined}
            >
              <SettingsContentRouter
                key={
                  activeView === 'engines' || activeView === 'routing'
                    ? 'engines-routing'
                    : activeView
                }
                view={activeView}
                onOpenModels={() => onNavigate({ kind: 'internal', view: 'models' })}
                onOpenTaskRouting={() => onNavigate({ kind: 'internal', view: 'routing' })}
                availability={availability}
                revealedSection={revealedSection}
                settings={settings}
                labels={t}
                onUpdate={onUpdate}
                onActionError={reportActionError}
                onTestNotification={sendTestNotification}
                onOpenDataDirectory={openDataDirectory}
                onGuideSsh={guideSsh}
                archivedSessions={archivedSessions}
                profileHandoffWorkflows={profileHandoffWorkflows}
                semanticArchiveController={semanticArchiveController}
                semanticArchiveBatchController={semanticArchiveBatchController}
                onRestoreArchivedSession={onRestoreArchivedSession}
                onRestoreProfileHandoffWorkflow={onRestoreProfileHandoffWorkflow}
                onDeleteArchivedSession={onDeleteArchivedSession}
                oriaCoreModel={oriaCoreModel}
                lifecycle={lifecycle}
                renderAgentSection={renderAgentSection}
                renderCapabilitySection={
                  renderCapabilitySection ??
                  (onOpenCapabilityHub
                    ? (page) => (
                        <button
                          type="button"
                          className="rounded-lg bg-control px-4 py-2 text-sm text-text-200 hover:bg-control-hover"
                          onClick={() => onNavigate({ kind: 'capability', page })}
                        >
                          {language === 'zh' ? '打开能力中心' : 'Open capability center'}
                        </button>
                      )
                    : undefined)
                }
                renderArtifactsSection={renderArtifactsSection}
                renderMaintenanceSection={renderMaintenanceSection}
              />
            </div>
          </div>
        </SettingsPage>
      </main>
    </div>
  );
}

export function SettingsPanel({
  capabilities = FULL_PRODUCT_SHELL_CAPABILITIES.settings,
  isOpen,
  settings,
  onClose,
  onUpdate,
  inline = false,
  initialSection,
  sessionId,
  automationProject,
  showArchivedSessions,
  archivedSessions,
  profileHandoffWorkflows,
  semanticArchiveController,
  semanticArchiveBatchController,
  onRestoreArchivedSession,
  onRestoreProfileHandoffWorkflow,
  onDeleteArchivedSession,
  onOpenCapabilityHub,
  oriaCoreModel,
  renderAgentSection,
  renderCapabilitySection,
  renderArtifactsSection,
  renderMaintenanceSection,
}: SettingsPanelProps) {
  useBrowserViewOcclusion(isOpen && !inline);
  if (!isOpen && !inline) return null;
  return (
    <SettingsContent
      capabilities={capabilities}
      settings={settings}
      onClose={onClose}
      onUpdate={onUpdate}
      inline={inline}
      initialSection={initialSection}
      sessionId={sessionId}
      automationProject={automationProject}
      showArchivedSessions={showArchivedSessions}
      archivedSessions={archivedSessions}
      profileHandoffWorkflows={profileHandoffWorkflows}
      semanticArchiveController={semanticArchiveController}
      semanticArchiveBatchController={semanticArchiveBatchController}
      onRestoreArchivedSession={onRestoreArchivedSession}
      onRestoreProfileHandoffWorkflow={onRestoreProfileHandoffWorkflow}
      onDeleteArchivedSession={onDeleteArchivedSession}
      onOpenCapabilityHub={onOpenCapabilityHub}
      oriaCoreModel={oriaCoreModel}
      renderAgentSection={renderAgentSection}
      renderCapabilitySection={renderCapabilitySection}
      renderArtifactsSection={renderArtifactsSection}
      renderMaintenanceSection={renderMaintenanceSection}
    />
  );
}
