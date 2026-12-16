/**
 * SkillsAndPluginsHub — State management and routing hub for Plugins & Skills pages.
 *
 * After refactoring (Task 1), this component is reduced from ~3100 lines to ~300 lines.
 * All UI rendering is delegated to sub-page components in ./plugins/.
 *
 * Codex alignment: Skills is a standalone page (separate from Plugins),
 * accessed via /settings/skills in Codex. We mirror this structure.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AppSettings } from '../../../types';
import {
  usePluginManagement,
  useConnectorSnapshots,
  projectConnectorSnapshotRows,
  type MarketplacePlugin,
  type MarketplaceSource,
  type PluginItem,
} from '../../../features/plugin-management';
import {
  buildCodexPluginDiscoverCards,
  buildCodexPluginManageTabs,
  buildCodexManageRows,
  buildMarketplaceRows,
  buildCodexCreationPrompt,
  buildCodexTryInChatPrompt,
  type CodexSkillManageRow,
  type CodexManageRow,
  isCodexConnectorManageRow,
  isCodexSkillManageRow,
  type CodexPluginSource,
} from './plugins';
import { getPluginPanelCopy, writeClipboardText } from './plugins/shared';

const builtinDescLabels: Record<string, Record<string, string>> = {
  en: {
    builtinDescCuaDriver:
      'Third-party Computer Use runtime for desktop control, accessibility, window management, and trajectory recording via MCP. The tool catalog is discovered live.',
    builtinDescPlaywright:
      "Switch for the app's own browser_* tool group (in-app browser pane: navigation, screenshots, DOM inspection, form fills). Used by the desktop tool registry; the main Oria Core agent does not call these tools directly.",
    builtinDescSuperpowers:
      'A bundled agent workflow framework with 14 core skills: brainstorming, parallel agents, TDD, systematic debugging, and more.',
    builtinDescVisualize:
      'Interactive charts, maps, diagrams, simulations, 3D models, and data explorers rendered directly in conversation.',
    builtinDescChrome:
      'Optional, off until installed. Drives your existing Chrome only with explicit per-session consent; never used for accounts covered by a connector or in scheduled jobs.',
    builtinDescBrowser:
      'In-app browser control for local development pages — navigate, inspect, click, type, and screenshot localhost and file:// targets.',
    builtinDescExcalidraw:
      'Hand-drawn style diagrams — architecture, flowcharts, sequence diagrams, and whiteboards as interactive Excalidraw JSON.',
    builtinDescGithubCodeReview:
      'Structured PR review workflows — diff analysis, inline comments via gh CLI, multi-dimensional parallel review with confidence filtering.',
    builtinDescClaudeCodeSkills:
      'Bundled professional skills for code review, architecture design, security analysis, MCP development, plugin development, and more.',
  },
  zh: {
    builtinDescCuaDriver:
      '第三方 Computer Use 运行时，通过 MCP 提供桌面控制、无障碍、窗口管理和轨迹录制；工具目录按实时连接动态发现。',
    builtinDescPlaywright:
      '应用自带 browser_* 工具组的开关（内置浏览器面板：导航、截图、DOM 检查、表单填写），由桌面端工具注册表使用；Oria Core 主 Agent 不会直接调用这些工具。',
    builtinDescSuperpowers:
      '内置智能体工作流框架，包含 14 个核心技能：头脑风暴、并行 Agent、TDD、系统化调试等。',
    builtinDescVisualize: '在对话中直接渲染交互式图表、地图、图表、模拟、3D 模型和数据探索器。',
    builtinDescChrome:
      '可选，安装前默认关闭。仅在你逐次明确同意后才操作已有的 Chrome；已有连接器覆盖的账号和定时任务中绝不使用。',
    builtinDescBrowser:
      '应用内浏览器控制，用于本地开发页面——导航、检查、点击、打字和截图 localhost/file:// 目标。',
    builtinDescExcalidraw:
      '手绘风格图表——架构图、流程图、时序图和白板，输出为交互式 Excalidraw JSON。',
    builtinDescGithubCodeReview:
      '结构化 PR 评审工作流——差异分析、通过 gh CLI 发表行内评论、多维度并行评审和置信度过滤。',
    builtinDescClaudeCodeSkills:
      '内置专业技能集合，覆盖代码审查、架构设计、安全分析、MCP 开发和插件开发等工作流。',
  },
};
import { McpServerManager, useMcpConnections } from '../../../features/mcp-config';
import {
  AutomationModelSourceProvider,
  AutomationManagementSection,
  getAutomationLabels,
  useAutomationManagement,
  type AutomationModelSource,
  type AutomationProjectContext,
} from '../../../features/automation-management';

// Import sub-page components
import { PluginDiscoverPage, type PluginMenuAction } from './plugins/PluginDiscoverPage';
import { PluginManagePage, type ManageTab } from './plugins/PluginManagePage';
import { PluginDetailPage } from './plugins/PluginDetailPage';
import { PluginManageItemDetailPage } from './plugins/PluginManageItemDetailPage';
import { SkillsPage } from './plugins/SkillsPage';
import { CapabilityCenterTabs, type CapabilityCenterTab } from './plugins/CapabilityCenterTabs';
import { PluginInstallDialog } from './plugins/PluginInstallDialog';
import {
  PluginUninstallDialog,
  type PendingUninstallPlugin,
} from './plugins/PluginUninstallDialog';
import { AddMarketplaceDialog, type AddMarketplaceValues } from './plugins/AddMarketplaceDialog';
import { MarketplaceRemoveDialog } from './plugins/MarketplaceRemoveDialog';

// ─── Types ───

export interface SkillsAndPluginsHubProps {
  settings: AppSettings;
  onClose: () => void;
  onStartChatPrompt?: (prompt: string) => void;
  onCreateAutomationWithChat?: (prompt: string) => void | Promise<void>;
  sessionId?: string;
  automationProject?: AutomationProjectContext | null;
  automationModelSource?: AutomationModelSource | null;
  legacyAutomationService?: true;
  initialPage?:
    | 'discover'
    | 'plugins'
    | 'manage'
    | 'detail'
    | 'manage-item-detail'
    | 'skills'
    | 'mcp'
    | 'automations';
  initialManageTab?: ManageTab;
  initialUninstallPlugin?: PendingUninstallPlugin;
  initialMarketplaceSources?: MarketplaceSource[];
  initialRemoveMarketplace?: MarketplaceSource;
  initialInstallPlugin?: MarketplacePlugin;
  initialManageItem?: CodexSkillManageRow;
  initialPluginSource?: CodexPluginSource;
}

type HubPage =
  'discover' | 'manage' | 'detail' | 'manage-item-detail' | 'skills' | 'mcp' | 'automations';
type InstallReturnTarget =
  | { kind: 'plugin-detail'; plugin: MarketplacePlugin }
  | { kind: 'manage-item-detail'; row: CodexSkillManageRow };

// ─── Helpers ───

function pluginShareUrl(pluginId: string) {
  return `oria://plugins/${encodeURIComponent(pluginId)}`;
}

function installedPluginFromMarketplace(plugin: MarketplacePlugin): PluginItem {
  return {
    id: plugin.id,
    name: plugin.name,
    description: plugin.description,
    source: 'bundled-reference',
    enabled: true,
    status: 'available',
    version: plugin.version,
    updatedAt: new Date().toISOString(),
    manifest: {
      name: plugin.name,
      version: plugin.version,
      permissions: plugin.tags,
      tools: [],
      skills: [],
    },
  };
}

// ─── Component ───

export function SkillsAndPluginsHub({
  settings,
  onClose,
  onStartChatPrompt,
  onCreateAutomationWithChat,
  sessionId,
  automationProject = null,
  automationModelSource,
  legacyAutomationService,
  initialPage = 'discover',
  initialManageTab = 'plugins',
  initialUninstallPlugin,
  initialMarketplaceSources = [],
  initialRemoveMarketplace,
  initialInstallPlugin,
  initialManageItem,
  initialPluginSource,
}: SkillsAndPluginsHubProps) {
  const validInitialManageItem = isCodexSkillManageRow(initialManageItem)
    ? initialManageItem
    : null;
  const [page, setPage] = useState<HubPage>(
    initialPage === 'plugins'
      ? 'discover'
      : initialPage === 'manage-item-detail' && !validInitialManageItem
        ? 'manage'
        : initialPage
  );
  const [manageTab, setManageTab] = useState<ManageTab>(initialManageTab);
  const [query, setQuery] = useState('');
  const [manageQuery, setManageQuery] = useState('');
  const [selectedPlugin, setSelectedPlugin] = useState<CodexPluginSource | null>(
    initialPluginSource ?? null
  );
  const [selectedManageItem, setSelectedManageItem] = useState<CodexSkillManageRow | null>(
    validInitialManageItem
  );
  const [installDialogPlugin, setInstallDialogPlugin] = useState<MarketplacePlugin | null>(
    initialInstallPlugin ?? null
  );
  const [installReturnTarget, setInstallReturnTarget] = useState<InstallReturnTarget | null>(null);
  const [installingPluginId, setInstallingPluginId] = useState<string | null>(null);
  const [browseCategoryId, setBrowseCategoryId] = useState('all');
  const [isAddMarketplaceOpen, setIsAddMarketplaceOpen] = useState(false);
  const [actionNotice, setActionNotice] = useState('');
  const [pendingUninstallPlugin, setPendingUninstallPlugin] =
    useState<PendingUninstallPlugin | null>(initialUninstallPlugin ?? null);
  const [localMarketplaceSources, setLocalMarketplaceSources] =
    useState<MarketplaceSource[]>(initialMarketplaceSources);
  const [pendingMarketplaceRemoval, setPendingMarketplaceRemoval] =
    useState<MarketplaceSource | null>(initialRemoveMarketplace ?? null);

  useEffect(() => {
    setPage(
      initialPage === 'plugins'
        ? 'discover'
        : initialPage === 'manage-item-detail' && !initialManageItem
          ? 'manage'
          : initialPage
    );
  }, [initialManageItem, initialPage]);

  const pluginState = usePluginManagement({ enabled: true, labels: {} });
  const connectorSnapshot = useConnectorSnapshots(true);
  const connectorRows = useMemo(
    () => projectConnectorSnapshotRows(connectorSnapshot),
    [connectorSnapshot]
  );
  const { refreshBuiltin, refreshMarketplace, refreshPlugins } = pluginState;
  const pluginCopy = useMemo(() => getPluginPanelCopy(settings.language), [settings.language]);
  const isZh = settings.language.toLowerCase().startsWith('zh');
  // Live MCP server connections — the Plugins-hub MCP tab is the primary entry
  // for configuring standalone MCP servers (no longer a Settings sub-section).
  const mcpConnections = useMcpConnections(pluginCopy.mcpDesktopOnly, refreshBuiltin);
  const automationLabels = useMemo(
    () => getAutomationLabels(settings.language),
    [settings.language]
  );
  const resolvedAutomationModelSource = automationModelSource ?? null;
  const automationManagement = useAutomationManagement({
    // Load the registry whenever the hub is open so the Scheduled tab dot
    // (contract §2.2) is available on every page, not only the automations page.
    enabled: legacyAutomationService === true,
    serviceEnabled: legacyAutomationService === true,
    labels: automationLabels,
    sessionId,
    modelSource: resolvedAutomationModelSource,
  });
  // R2 of Codex `hasUnreadActivity` (contract §2.2): NC automations whose last
  // run needs a human — error or needs-review.
  const automationsUnreadActivity = useMemo(
    () =>
      automationManagement.automations.some(
        (automation) => automation.status === 'error' || automation.status === 'needs-review'
      ),
    [automationManagement.automations]
  );

  useEffect(() => {
    void refreshMarketplace();
    void refreshPlugins();
  }, [refreshMarketplace, refreshPlugins]);

  // Card list for discover page
  const pluginCards = useMemo(() => {
    const lang = isZh ? 'zh' : 'en';
    const builtinLabels = builtinDescLabels[lang] ?? builtinDescLabels.en;
    return buildCodexPluginDiscoverCards({
      builtin: pluginState.builtinPlugins ?? [],
      installed: pluginState.plugins,
      marketplace: pluginState.marketplacePlugins,
      query,
      builtinLabels,
    });
  }, [
    isZh,
    pluginState.builtinPlugins,
    pluginState.marketplacePlugins,
    pluginState.plugins,
    query,
  ]);

  // Row data for manage page
  const manageRows = useMemo(
    () =>
      buildMarketplaceRows({
        installed: pluginState.plugins,
        marketplace: pluginState.marketplacePlugins,
      }),
    [pluginState.marketplacePlugins, pluginState.plugins]
  );

  const appRows = useMemo(
    () =>
      buildCodexManageRows({
        tab: 'apps',
        installed: pluginState.plugins,
        marketplace: pluginState.marketplacePlugins,
        connectorRows,
      }),
    [connectorRows, pluginState.marketplacePlugins, pluginState.plugins]
  );

  const mcpRows = useMemo(
    () =>
      buildCodexManageRows({
        tab: 'mcps',
        installed: pluginState.plugins,
        marketplace: pluginState.marketplacePlugins,
        connectorRows,
      }),
    [connectorRows, pluginState.marketplacePlugins, pluginState.plugins]
  );

  const marketplaceSources = useMemo(() => {
    const backendSources =
      pluginState.marketplaceSources.length > 0
        ? pluginState.marketplaceSources
        : [
            {
              id: 'openai-bundled',
              name: isZh ? 'OpenAI 内置市场' : 'OpenAI bundled marketplace',
              kind: 'builtin' as const,
              pluginCount: pluginState.marketplacePlugins.length,
              canUpgrade: false,
              canRemove: false,
            },
          ];
    const byId = new Map<string, MarketplaceSource>();
    for (const source of [...backendSources, ...localMarketplaceSources]) {
      byId.set(
        source.id,
        isZh && source.id === 'openai-bundled' ? { ...source, name: 'OpenAI 内置市场' } : source
      );
    }
    return Array.from(byId.values());
  }, [
    isZh,
    localMarketplaceSources,
    pluginState.marketplacePlugins.length,
    pluginState.marketplaceSources,
  ]);

  const pluginSkillItems = useMemo(() => {
    // Skills from regular plugins
    const regularSkills = pluginState.plugins.flatMap((plugin) =>
      (plugin.manifest?.skills ?? []).map((skill) => ({
        id: `${plugin.id}:skill:${skill.name}`,
        pluginId: plugin.id,
        name: skill.name,
        description: skill.description || `${plugin.name} skill`,
        pluginName: plugin.name,
        pluginEnabled: plugin.enabled,
        pluginSource: plugin.source === 'bundled-reference' ? 'Bundled' : plugin.source,
      }))
    );
    // Skills from installed builtin plugins
    const builtinSkills = (pluginState.builtinPlugins ?? [])
      .filter((bp) => bp.status === 'available' && bp.enabled && bp.skills)
      .flatMap((bp) =>
        (bp.skills ?? []).map((skill) => ({
          id: `${bp.id}:skill:${skill.name}`,
          pluginId: bp.id,
          name: skill.name,
          description: skill.description || `${bp.name} skill`,
          pluginName: bp.name,
          pluginEnabled: bp.enabled,
          pluginSource: 'Built-in',
        }))
      );
    return [...builtinSkills, ...regularSkills];
  }, [pluginState.plugins, pluginState.builtinPlugins]);

  const visibleManageRows = useMemo(() => {
    const matchesManageQuery = (row: CodexManageRow) => {
      if (!manageQuery.trim()) return true;
      const normalized = manageQuery.trim().toLowerCase();
      return [row.title, row.description, row.developer, row.category, row.pluginId, row.id].some(
        (part) => part?.toLowerCase().includes(normalized)
      );
    };
    if (manageTab === 'plugins')
      return manageRows.filter((row) => row.installed).filter(matchesManageQuery);
    if (manageTab === 'apps') return appRows.filter(matchesManageQuery);
    if (manageTab === 'mcps') return mcpRows.filter(matchesManageQuery);
    if (manageTab === 'marketplace') return [];
    return [];
  }, [appRows, manageRows, manageTab, manageQuery, mcpRows]);

  const manageTabs = useMemo(
    () =>
      buildCodexPluginManageTabs({
        pluginsCount: manageRows.filter((row) => row.installed).length,
        appsCount: appRows.length,
        mcpsCount: mcpConnections.connections.length + mcpRows.length,
        marketplacesCount: marketplaceSources.length,
      }),
    [
      appRows.length,
      manageRows,
      marketplaceSources.length,
      mcpRows.length,
      mcpConnections.connections.length,
    ]
  );

  // ─── Actions ───

  const notifyAction = useCallback((message: string) => {
    setActionNotice(message);
    window.setTimeout(() => setActionNotice(''), 2400);
  }, []);

  const handleInstall = useCallback(
    async (pluginId: string) => {
      setInstallingPluginId(pluginId);
      try {
        return await pluginState.installFromMarketplace(pluginId);
      } finally {
        setInstallingPluginId(null);
      }
    },
    [pluginState]
  );

  const handleRequestInstall = useCallback(
    (pluginId: string, returnTarget?: InstallReturnTarget) => {
      // Handle built-in plugin install/update
      if (pluginId.startsWith('builtin:')) {
        const builtinId = pluginId.replace('builtin:', '');
        setInstallingPluginId(pluginId);
        void pluginState.installOrUpdateBuiltin(builtinId).finally(() => {
          setInstallingPluginId((current) => (current === pluginId ? null : current));
        });
        return;
      }
      const marketplace = pluginState.marketplacePlugins.find((plugin) => plugin.id === pluginId);
      if (!marketplace) return;
      setInstallDialogPlugin(marketplace);
      setInstallReturnTarget(returnTarget ?? null);
    },
    [pluginState]
  );

  const handleConfirmInstall = useCallback(
    async (pluginId: string) => {
      const pluginName = installDialogPlugin?.name ?? pluginCopy.plugin;
      try {
        const installed = await handleInstall(pluginId);
        if (!installed) return;
        if (installDialogPlugin) {
          const installedPlugin = installedPluginFromMarketplace(installDialogPlugin);
          setSelectedPlugin((current) => {
            if (current?.kind === 'marketplace' && current.plugin.id === installDialogPlugin.id) {
              return { kind: 'installed', plugin: installedPlugin };
            }
            if (
              installReturnTarget?.kind === 'plugin-detail' &&
              installReturnTarget.plugin.id === installDialogPlugin.id
            ) {
              return { kind: 'installed', plugin: installedPlugin };
            }
            return current;
          });
          const manageInstallTarget =
            installReturnTarget?.kind === 'manage-item-detail'
              ? installReturnTarget.row
              : selectedManageItem?.pluginId === installDialogPlugin.id
                ? selectedManageItem
                : null;
          if (manageInstallTarget?.pluginId === installDialogPlugin.id) {
            setSelectedManageItem({
              ...manageInstallTarget,
              installed: true,
              enabled: true,
              actionLabel: 'Open',
            });
            setPage('manage-item-detail');
          }
        }
        setInstallDialogPlugin(null);
        setInstallReturnTarget(null);
        notifyAction(pluginCopy.pluginReady(pluginName));
      } catch (error) {
        notifyAction(
          error instanceof Error ? error.message : pluginCopy.pluginInstallFailed(pluginName)
        );
      }
    },
    [
      handleInstall,
      installDialogPlugin,
      installReturnTarget,
      notifyAction,
      pluginCopy,
      selectedManageItem,
    ]
  );

  const handleSelectCard = useCallback(
    (card: { id: string }) => {
      // Builtin plugins don't have a detail page yet; they use inline actions only.
      if (card.id.startsWith('builtin:')) return;
      const installed = pluginState.plugins.find((plugin) => plugin.id === card.id);
      if (installed) {
        setSelectedPlugin({ kind: 'installed', plugin: installed });
        setPage('detail');
        return;
      }
      const marketplace = pluginState.marketplacePlugins.find((plugin) => plugin.id === card.id);
      if (marketplace) {
        setSelectedPlugin({ kind: 'marketplace', plugin: marketplace });
        setPage('detail');
      }
    },
    [pluginState.marketplacePlugins, pluginState.plugins]
  );

  const handleStartCreationPrompt = useCallback(
    (kind: 'plugin' | 'skill') => {
      onStartChatPrompt?.(buildCodexCreationPrompt(kind));
      onClose();
    },
    [onClose, onStartChatPrompt]
  );

  const handleTryInChat = useCallback(
    (plugin: { id: string; title: string; description?: string }) => {
      onStartChatPrompt?.(
        buildCodexTryInChatPrompt({
          id: plugin.id,
          title: plugin.title,
          defaultPrompt: plugin.description,
        })
      );
      onClose();
    },
    [onClose, onStartChatPrompt]
  );

  const handlePluginAction = useCallback(
    async (
      action: PluginMenuAction,
      plugin: { id: string; title: string; description?: string; enabled?: boolean }
    ) => {
      // Handle built-in plugin actions
      if (plugin.id.startsWith('builtin:')) {
        const builtinId = plugin.id.replace('builtin:', '');
        if (action === 'GitHub') {
          const bp = pluginState.builtinPlugins.find((b) => b.id === builtinId);
          if (bp?.repository) window.open(bp.repository, '_blank');
          return;
        }
        if (action === 'Enable' || action === 'Disable') {
          await pluginState.setBuiltinEnabled(builtinId, action === 'Enable');
          return;
        }
        if (action === 'Update' || action === 'Install managed') {
          setInstallingPluginId(plugin.id);
          try {
            await pluginState.installOrUpdateBuiltin(builtinId);
          } finally {
            setInstallingPluginId((current) => (current === plugin.id ? null : current));
          }
          return;
        }
        if (action === 'Repair') {
          setInstallingPluginId(plugin.id);
          try {
            await pluginState.repairBuiltin(builtinId);
          } finally {
            setInstallingPluginId((current) => (current === plugin.id ? null : current));
          }
          return;
        }
        if (action === 'Repair integration') {
          setInstallingPluginId(plugin.id);
          try {
            await pluginState.repairBuiltinIntegration(builtinId);
          } finally {
            setInstallingPluginId((current) => (current === plugin.id ? null : current));
          }
          return;
        }
        if (action === 'Install') {
          await pluginState.installOrUpdateBuiltin(builtinId);
          return;
        }
        if (action === 'Uninstall') {
          setPendingUninstallPlugin({
            id: plugin.id,
            title: plugin.title,
            source: 'builtin',
          });
          return;
        }
        if (action === 'Grant permissions' || action === 'Diagnose permissions') {
          await pluginState.requestBuiltinPermissions(builtinId);
          return;
        }
        return;
      }
      if (action === 'Try it now') {
        handleTryInChat(plugin);
        return;
      }
      if (action === 'Update') {
        setInstallingPluginId(plugin.id);
        try {
          const updated = await pluginState.updateFromMarketplace(plugin.id);
          if (updated) notifyAction(pluginCopy.pluginReady(plugin.title));
        } finally {
          setInstallingPluginId((current) => (current === plugin.id ? null : current));
        }
        return;
      }
      if (action === 'Copy link' || action === 'Share') {
        const copied = await writeClipboardText(pluginShareUrl(plugin.id));
        notifyAction(
          copied
            ? pluginCopy.pluginLinkCopied
            : `${pluginCopy.pluginLinkPrefix}: ${pluginShareUrl(plugin.id)}`
        );
        return;
      }
      if (action === 'Edit') {
        onStartChatPrompt?.(
          [
            `Edit the ${plugin.title} plugin.`,
            'Review its manifest, included skills, setup steps, and menu actions, then propose the exact changes before writing files.',
          ].join('\n\n')
        );
        onClose();
        return;
      }
      if (action === 'Disable' || action === 'Enable') {
        const enabled = action === 'Enable';
        await pluginState.setPluginEnabled(plugin.id, enabled);
        await pluginState.refreshPlugins();
        await pluginState.refreshMarketplace();
        setSelectedPlugin((current) => {
          if (current?.kind !== 'installed' || current.plugin.id !== plugin.id) return current;
          return { kind: 'installed', plugin: { ...current.plugin, enabled } };
        });
        setSelectedManageItem((current) =>
          current?.pluginId === plugin.id ? { ...current, enabled } : current
        );
        notifyAction(
          action === 'Enable'
            ? pluginCopy.pluginEnabled(plugin.title)
            : pluginCopy.pluginDisabled(plugin.title)
        );
        return;
      }
      if (action === 'Uninstall') {
        const installed = pluginState.plugins.find((item) => item.id === plugin.id);
        setPendingUninstallPlugin({
          id: plugin.id,
          title: plugin.title,
          source: installed?.source ?? 'marketplace',
        });
      }
    },
    [handleTryInChat, notifyAction, onClose, onStartChatPrompt, pluginCopy, pluginState]
  );

  const handleManageRowAction = useCallback(
    async (row: ReturnType<typeof buildMarketplaceRows>[number]) => {
      if (row.actionLabel === 'Install') {
        handleRequestInstall(row.pluginId);
        return;
      }
      if (row.actionLabel === 'Open') {
        if (row.kind === 'plugin') {
          const installed = pluginState.plugins.find((plugin) => plugin.id === row.pluginId);
          if (installed) {
            setSelectedPlugin({ kind: 'installed', plugin: installed });
            setPage('detail');
            return;
          }
          const marketplace = pluginState.marketplacePlugins.find(
            (plugin) => plugin.id === row.pluginId
          );
          if (marketplace) {
            setSelectedPlugin({ kind: 'marketplace', plugin: marketplace });
            setPage('detail');
          }
          return;
        }
        if (isCodexSkillManageRow(row)) {
          setSelectedManageItem(row);
          setPage('manage-item-detail');
        }
        return;
      }
      const installed = pluginState.plugins.find((plugin) => plugin.id === row.pluginId);
      if (!installed) return;
      setPendingUninstallPlugin({
        id: row.pluginId,
        title: installed.name,
        source: installed.source,
      });
    },
    [handleRequestInstall, pluginState.marketplacePlugins, pluginState.plugins]
  );

  const handleConfirmUninstall = useCallback(async () => {
    if (!pendingUninstallPlugin) return;
    if (pendingUninstallPlugin.source === 'builtin') {
      const builtinId = pendingUninstallPlugin.id.replace(/^builtin:/, '');
      await pluginState.uninstallBuiltin(builtinId);
      setPendingUninstallPlugin(null);
      notifyAction(pluginCopy.pluginRemovedFromCodex(pendingUninstallPlugin.title));
      return;
    }
    const plugin = pluginState.plugins.find((item) => item.id === pendingUninstallPlugin.id);
    if (plugin?.source === 'bundled-reference') {
      await pluginState.setPluginEnabled(plugin.id, false);
      notifyAction(pluginCopy.pluginRemovedFromCodex(plugin.name));
      if (selectedPlugin?.plugin.id === plugin.id) {
        setSelectedPlugin({ kind: 'installed', plugin: { ...plugin, enabled: false } });
      }
      setPendingUninstallPlugin(null);
      return;
    }
    await pluginState.removePlugin(pendingUninstallPlugin.id, { confirmed: true });
    await pluginState.refreshMarketplace();
    setPendingUninstallPlugin(null);
    setSelectedPlugin(null);
    setPage('discover');
    notifyAction(pluginCopy.pluginUninstalled(pendingUninstallPlugin.title));
  }, [notifyAction, pendingUninstallPlugin, pluginCopy, pluginState, selectedPlugin?.plugin.id]);

  const handleAddMarketplace = useCallback(
    async (values: AddMarketplaceValues) => {
      await pluginState.addMarketplaceSource({
        source: values.source.trim(),
        refName: values.refName.trim() || undefined,
        sparsePaths: values.sparsePaths.trim() || undefined,
      });
      setIsAddMarketplaceOpen(false);
    },
    [pluginState]
  );

  const handleConfirmMarketplaceRemoval = useCallback(async () => {
    if (!pendingMarketplaceRemoval) return;
    await pluginState.removeMarketplaceSource(pendingMarketplaceRemoval.id);
    setLocalMarketplaceSources((current) =>
      current.filter((source) => source.id !== pendingMarketplaceRemoval.id)
    );
    notifyAction(
      isZh
        ? `${pendingMarketplaceRemoval.name} 已移除`
        : `${pendingMarketplaceRemoval.name} removed`
    );
    setPendingMarketplaceRemoval(null);
  }, [isZh, notifyAction, pendingMarketplaceRemoval, pluginState]);

  const handleOpenMcp = useCallback(() => {
    setPage('mcp');
  }, []);

  const handleCapabilityTabOpen = useCallback((tab: CapabilityCenterTab) => {
    setPage(tab === 'plugins' ? 'discover' : tab);
  }, []);

  const handleBack = useCallback(() => {
    if (page === 'manage') {
      setPage('discover');
      return;
    }
    if (page === 'manage-item-detail') {
      setSelectedManageItem(null);
      setPage('manage');
      return;
    }
    if (page === 'detail') {
      setSelectedPlugin(null);
      setPage('discover');
      return;
    }
  }, [page]);

  // ─── Render ───

  return (
    <div
      data-codex-plugins-page
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-bg-100 text-text-100"
    >
      {page === 'discover' && (
        <PluginDiscoverPage
          query={query}
          cards={pluginCards}
          errors={pluginState.pluginErrors}
          installingPluginId={installingPluginId}
          onQueryChange={setQuery}
          onOpenSkills={() => setPage('skills')}
          onOpenMcp={handleOpenMcp}
          onOpenAutomations={() => setPage('automations')}
          onManage={() => setPage('manage')}
          onCreatePlugin={() => handleStartCreationPrompt('plugin')}
          onAddLocalPlugin={() => void pluginState.selectAndInstallLocalPackage?.()}
          onInstallLocalPluginPath={(path) => void pluginState.installLocalPackage?.({ path })}
          onPluginAction={handlePluginAction}
          onSelectCard={handleSelectCard}
          onInstall={handleRequestInstall}
          onClose={onClose}
          browseCategoryId={browseCategoryId}
          onBrowseCategoryChange={setBrowseCategoryId}
          language={settings.language}
          automationsUnreadActivity={automationsUnreadActivity}
        />
      )}
      {page === 'manage' && (
        <PluginManagePage
          rows={visibleManageRows}
          manageTabs={manageTabs}
          activeManageTab={manageTab}
          onManageTabChange={setManageTab}
          manageQuery={manageQuery}
          onManageQueryChange={setManageQuery}
          marketplaceSources={marketplaceSources}
          onMarketplaceCategoryChange={() => undefined}
          onSelectRow={(row) => {
            if (isCodexConnectorManageRow(row)) return;
            if (isCodexSkillManageRow(row)) {
              setSelectedManageItem(row);
              setPage('manage-item-detail');
              return;
            }
            void handleManageRowAction({ ...row, actionLabel: 'Open' });
          }}
          onBack={() => setPage('discover')}
          onCreatePlugin={() => handleStartCreationPrompt('plugin')}
          onClose={onClose}
          onAddMarketplace={() => setIsAddMarketplaceOpen(true)}
          onRefreshMarketplace={(marketplace) =>
            void pluginState.refreshMarketplaceSource(marketplace.id)
          }
          onRemoveMarketplace={setPendingMarketplaceRemoval}
          onRowAction={(row) => {
            if (isCodexConnectorManageRow(row)) return;
            void handleManageRowAction(row);
          }}
          language={settings.language}
          mcpManagerSlot={<McpServerManager mcp={mcpConnections} language={settings.language} />}
        />
      )}
      {page === 'skills' && (
        <SkillsPage
          onBack={() => setPage('discover')}
          onOpenMcp={handleOpenMcp}
          onOpenAutomations={() => setPage('automations')}
          onCreatePlugin={() => handleStartCreationPrompt('plugin')}
          onCreateSkill={() => handleStartCreationPrompt('skill')}
          pluginSkillItems={pluginSkillItems}
          language={settings.language}
          automationsUnreadActivity={automationsUnreadActivity}
        />
      )}
      {page === 'detail' && selectedPlugin && (
        <PluginDetailPage
          source={selectedPlugin}
          installing={installingPluginId === selectedPlugin.plugin.id}
          onBack={handleBack}
          onClose={onClose}
          onInstall={() => {
            if (selectedPlugin.kind === 'marketplace') {
              handleRequestInstall(selectedPlugin.plugin.id, {
                kind: 'plugin-detail',
                plugin: selectedPlugin.plugin,
              });
            }
          }}
          onTryInChat={handleTryInChat}
          onPluginAction={handlePluginAction}
          onOpenIncludeItem={(item) => {
            if (isCodexSkillManageRow(item.row)) {
              setSelectedManageItem(item.row);
              setSelectedPlugin(null);
              setPage('manage-item-detail');
              return;
            }
            if (item.actionLabel === 'Install') {
              handleRequestInstall(
                item.pluginId,
                selectedPlugin.kind === 'marketplace'
                  ? { kind: 'plugin-detail', plugin: selectedPlugin.plugin }
                  : undefined
              );
            }
          }}
          language={settings.language}
        />
      )}
      {page === 'manage-item-detail' && selectedManageItem && (
        <PluginManageItemDetailPage
          row={selectedManageItem}
          installed={pluginState.plugins}
          marketplace={pluginState.marketplacePlugins}
          onBack={handleBack}
          onClose={onClose}
          onOpenParent={(pluginId) => {
            const installed = pluginState.plugins.find((plugin) => plugin.id === pluginId);
            if (installed) {
              setSelectedPlugin({ kind: 'installed', plugin: installed });
              setSelectedManageItem(null);
              setPage('detail');
              return;
            }
            const marketplace = pluginState.marketplacePlugins.find(
              (plugin) => plugin.id === pluginId
            );
            if (marketplace) {
              setSelectedPlugin({ kind: 'marketplace', plugin: marketplace });
              setSelectedManageItem(null);
              setPage('detail');
            }
          }}
          onInstall={(pluginId) =>
            handleRequestInstall(pluginId, { kind: 'manage-item-detail', row: selectedManageItem })
          }
          onAction={async (action, row) => {
            if (action === 'Open parent plugin') {
              const installed = pluginState.plugins.find((plugin) => plugin.id === row.pluginId);
              if (installed) {
                setSelectedPlugin({ kind: 'installed', plugin: installed });
                setSelectedManageItem(null);
                setPage('detail');
                return;
              }
              const marketplace = pluginState.marketplacePlugins.find(
                (plugin) => plugin.id === row.pluginId
              );
              if (marketplace) {
                setSelectedPlugin({ kind: 'marketplace', plugin: marketplace });
                setSelectedManageItem(null);
                setPage('detail');
              }
              return;
            }
            if (action === 'Install') {
              handleRequestInstall(row.pluginId, { kind: 'manage-item-detail', row });
              return;
            }
            if (action === 'Copy link') {
              const copied = await writeClipboardText(pluginShareUrl(row.id));
              notifyAction(
                copied
                  ? pluginCopy.itemLinkCopied
                  : `${pluginCopy.itemLinkPrefix}: ${pluginShareUrl(row.id)}`
              );
              return;
            }
            const installed = pluginState.plugins.find((plugin) => plugin.id === row.pluginId);
            if (!installed) return;
            if (action === 'Enable') {
              await pluginState.setPluginEnabled(installed.id, true);
              setSelectedManageItem({ ...row, enabled: true });
              notifyAction(pluginCopy.itemEnabled(row.title));
              return;
            }
            if (action === 'Disable') {
              await pluginState.setPluginEnabled(installed.id, false);
              setSelectedManageItem({ ...row, enabled: false });
              notifyAction(pluginCopy.itemDisabled(row.title));
              return;
            }
            if (action === 'Uninstall') {
              setPendingUninstallPlugin({
                id: installed.id,
                title: installed.name,
                source: installed.source,
              });
            }
          }}
          language={settings.language}
        />
      )}
      {page === 'mcp' && (
        <div data-codex-mcp-page className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <header className="draggable flex h-12 shrink-0 items-center justify-between px-5">
            <CapabilityCenterTabs
              activeTab="mcp"
              language={settings.language}
              automationsUnreadActivity={automationsUnreadActivity}
              onOpen={handleCapabilityTabOpen}
            />
            <div className="no-drag flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-8 rounded-md border border-border px-3 text-xs text-text-300 hover:bg-control-hover"
              >
                {pluginCopy.close}
              </button>
            </div>
          </header>
          <main className="flex-1 overflow-auto p-5">
            <McpServerManager mcp={mcpConnections} language={settings.language} />
            <section
              className="mt-6"
              aria-label={settings.language === 'zh' ? '连接器' : 'Connectors'}
            >
              <h2 className="mb-2 text-sm font-medium">
                {settings.language === 'zh' ? '连接器' : 'Connectors'}
              </h2>
              {connectorRows.length === 0 ? (
                <p className="text-xs text-text-400">
                  {settings.language === 'zh' ? '暂无连接器' : 'No connectors available'}
                </p>
              ) : (
                <ul>
                  {connectorRows.map((row) => (
                    <li key={row.id} className="py-1 text-sm text-text-300">
                      {pluginState.plugins.find((plugin) => plugin.id === row.pluginId)?.name ??
                        row.pluginId}{' '}
                      · {row.statusLabel}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </main>
        </div>
      )}
      {page === 'automations' && (
        <div
          data-capability-hub-page="automations"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <header className="draggable flex h-12 shrink-0 items-center justify-between px-5">
            <CapabilityCenterTabs
              activeTab="automations"
              language={settings.language}
              automationsUnreadActivity={automationsUnreadActivity}
              onOpen={handleCapabilityTabOpen}
            />
            <button
              type="button"
              onClick={onClose}
              className="no-drag h-8 rounded-md border border-border px-3 text-xs text-text-300 hover:bg-control-hover"
            >
              {pluginCopy.close}
            </button>
          </header>
          <main className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
            <div className="mx-auto w-full max-w-[840px]">
              <AutomationModelSourceProvider source={resolvedAutomationModelSource}>
                <AutomationManagementSection
                  t={automationLabels}
                  appSettings={settings}
                  automationProject={automationProject}
                  {...automationManagement}
                  onCreateWithChat={onCreateAutomationWithChat}
                />
              </AutomationModelSourceProvider>
            </div>
          </main>
        </div>
      )}

      {installDialogPlugin && (
        <PluginInstallDialog
          plugin={installDialogPlugin}
          installing={installingPluginId === installDialogPlugin.id}
          onCancel={() => {
            setInstallDialogPlugin(null);
            setInstallReturnTarget(null);
          }}
          onInstall={() => void handleConfirmInstall(installDialogPlugin.id)}
          language={settings.language}
        />
      )}
      {isAddMarketplaceOpen && (
        <AddMarketplaceDialog
          onCancel={() => setIsAddMarketplaceOpen(false)}
          onSubmit={(values) => void handleAddMarketplace(values)}
          language={settings.language}
        />
      )}
      {pendingMarketplaceRemoval && (
        <MarketplaceRemoveDialog
          marketplace={pendingMarketplaceRemoval}
          onCancel={() => setPendingMarketplaceRemoval(null)}
          onConfirm={() => void handleConfirmMarketplaceRemoval()}
          language={settings.language}
        />
      )}
      {pendingUninstallPlugin && (
        <PluginUninstallDialog
          plugin={pendingUninstallPlugin}
          onCancel={() => setPendingUninstallPlugin(null)}
          onConfirm={() => void handleConfirmUninstall()}
          language={settings.language}
        />
      )}
      {actionNotice && (
        <div
          data-codex-plugin-action-notice
          role="status"
          className="fixed bottom-5 right-5 z-50 rounded-lg border border-border-subtle bg-bg-100 px-3 py-2 text-sm text-text-200 shadow-lg"
        >
          {actionNotice}
        </div>
      )}
    </div>
  );
}
