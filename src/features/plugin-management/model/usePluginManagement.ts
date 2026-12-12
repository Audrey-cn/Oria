import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CAPABILITIES_CHANGED_EVENT,
  notifyCapabilitiesChanged,
} from '../../../shared/lib/capabilityLifecycle';
import { createCapabilityResource } from './capabilityResource';
import { useConfirmStore } from '../../../shared/ui/GlobalConfirmDialog';
import type {
  AddMarketplaceSourceRequest,
  BuiltinPluginInfo,
  MarketplacePlugin,
  MarketplaceSource,
  PluginCapability,
  PluginDetailsInfo,
  PluginFormState,
  PluginItem,
  InstallLocalPluginPackageRequest,
  SkillMarketplaceItem,
} from './types';
import {
  updatePluginSourceError,
  type PluginErrorSource,
  type PluginSourceErrors,
} from './plugin-source-errors';

// Retained as a fixture for renderer-only development; never used as marketplace data.
const _MOCK_MARKETPLACE_PLUGINS: MarketplacePlugin[] = [
  {
    id: 'github-issues',
    name: 'GitHub Issues',
    description:
      'Integrate GitHub issues into your workflow. Create, track, and manage issues directly from your workspace.',
    author: 'GitHub',
    version: '2.1.0',
    category: 'editor',
    downloads: 12543,
    rating: 4.8,
    installed: false,
    tags: ['github', 'issues', 'git', 'development'],
    installation: 'AVAILABLE',
    authentication: 'ON_INSTALL',
  },
  {
    id: 'slack-integration',
    name: 'Slack Notifications',
    description: 'Get real-time notifications in Slack for important updates and activity.',
    author: 'Slack',
    version: '1.5.3',
    category: 'communication',
    downloads: 8921,
    rating: 4.6,
    installed: true,
    tags: ['slack', 'notifications', 'communication'],
    installation: 'AVAILABLE',
    authentication: 'ON_INSTALL',
  },
  {
    id: 'jira-bridge',
    name: 'Jira Bridge',
    description: 'Connect your Jira projects and track tickets from within your workspace.',
    author: 'Atlassian',
    version: '3.0.2',
    category: 'productivity',
    downloads: 6754,
    rating: 4.7,
    installed: false,
    tags: ['jira', 'project-management', 'atlassian'],
    installation: 'AVAILABLE',
    authentication: 'ON_INSTALL',
  },
  {
    id: 'google-docs',
    name: 'Google Docs Sync',
    description: 'Sync and manage Google Docs documents directly from your workspace.',
    author: 'Google',
    version: '1.8.1',
    category: 'productivity',
    downloads: 15234,
    rating: 4.5,
    installed: false,
    tags: ['google', 'docs', 'documents', 'cloud'],
    installation: 'AVAILABLE',
    authentication: 'ON_INSTALL',
  },
  {
    id: 'docker-manager',
    name: 'Docker Manager',
    description: 'Manage Docker containers and images directly from your workspace.',
    author: 'Docker Inc',
    version: '2.2.0',
    category: 'terminal',
    downloads: 9876,
    rating: 4.4,
    installed: false,
    tags: ['docker', 'containers', 'devops'],
    installation: 'AVAILABLE',
    authentication: 'NONE',
  },
  {
    id: 'notion-integration',
    name: 'Notion Integration',
    description: 'Connect Notion databases and pages to your AI workspace.',
    author: 'Notion',
    version: '1.4.2',
    category: 'productivity',
    downloads: 11234,
    rating: 4.9,
    installed: true,
    tags: ['notion', 'notes', 'productivity', 'database'],
    installation: 'AVAILABLE',
    authentication: 'ON_INSTALL',
  },
  {
    id: 'aws-tools',
    name: 'AWS Cloud Tools',
    description: 'Access AWS services and manage your cloud resources.',
    author: 'Amazon',
    version: '2.5.0',
    category: 'code-quality',
    downloads: 7654,
    rating: 4.3,
    installed: false,
    tags: ['aws', 'cloud', 'amazon', 'devops'],
    installation: 'ON_REQUEST',
    authentication: 'ON_INSTALL',
  },
  {
    id: 'trello-board',
    name: 'Trello Boards',
    description: 'View and manage Trello boards and cards from your workspace.',
    author: 'Trello',
    version: '1.6.0',
    category: 'productivity',
    downloads: 5432,
    rating: 4.5,
    installed: false,
    tags: ['trello', 'kanban', 'project-management'],
    installation: 'AVAILABLE',
    authentication: 'ON_INSTALL',
  },
  {
    id: 'figma-design',
    name: 'Figma Design',
    description: 'Import and analyze Figma designs directly in your workspace.',
    author: 'Figma',
    version: '1.2.3',
    category: 'editor',
    downloads: 8765,
    rating: 4.7,
    installed: false,
    tags: ['figma', 'design', 'ui', 'ux'],
    installation: 'AVAILABLE',
    authentication: 'ON_INSTALL',
  },
  {
    id: 'data-visualizer',
    name: 'Data Visualizer',
    description: 'Create beautiful charts and visualizations from your data.',
    author: 'DataFlow',
    version: '3.1.0',
    category: 'data',
    downloads: 4321,
    rating: 4.2,
    installed: false,
    tags: ['data', 'charts', 'visualization', 'analytics'],
    installation: 'AVAILABLE',
    authentication: 'NONE',
  },
  {
    id: 'password-manager',
    name: 'Secure Vault',
    description: 'Securely manage passwords and credentials.',
    author: 'SecureTech',
    version: '2.0.1',
    category: 'productivity',
    downloads: 3210,
    rating: 4.6,
    installed: false,
    tags: ['passwords', 'security', 'vault', 'encryption'],
    installation: 'AVAILABLE',
    authentication: 'ON_USE',
  },
  {
    id: 'automation-flow',
    name: 'AutoFlow',
    description: 'Build automated workflows and triggers.',
    author: 'AutoFlow Inc',
    version: '1.8.0',
    category: 'automation',
    downloads: 6543,
    rating: 4.4,
    installed: false,
    tags: ['automation', 'workflow', 'triggers', 'integration'],
    installation: 'AVAILABLE',
    authentication: 'NONE',
  },
];

function unwrapPluginApiResponse<T>(result: T): T {
  if (!result || typeof result !== 'object') return result;
  const response = result as { ok?: unknown; error?: unknown };
  if (response.ok === false) {
    throw new Error(
      typeof response.error === 'string' && response.error.trim().length > 0
        ? response.error
        : 'Plugin operation failed.'
    );
  }
  return result;
}

function invalidateEngineCapabilities(): void {
  window.dispatchEvent?.(
    new CustomEvent('oria-core:invalidate', { detail: ['skills', 'mcp', 'config'] })
  );
}

function pluginErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === 'string' && error.trim().length > 0) return error;
  return fallback;
}

type DesktopApi = Window['electronAPI'];
const PRELOAD_FRESH_MS = 30_000;
// Callers check bridge availability before reading each resource.
const pluginRegistry = createCapabilityResource(async (api: DesktopApi) => {
  const [registry, capabilities] = await Promise.all([
    api.plugins!.list(),
    api.tool?.getCapabilities?.() ?? Promise.resolve([]),
  ]);
  return {
    plugins: unwrapPluginApiResponse(registry).plugins,
    capabilities: capabilities?.filter((capability) => capability.source === 'plugin') ?? [],
  };
});
const bundledPlugins = createCapabilityResource(
  async (api: DesktopApi) =>
    unwrapPluginApiResponse(await api.plugins!.listBuiltin!()) as BuiltinPluginInfo[]
);
const pluginMarketplace = createCapabilityResource(
  async (api: DesktopApi) =>
    unwrapPluginApiResponse(await api.plugins!.listMarketplace()) as MarketplacePlugin[]
);
const pluginMarketplaceSources = createCapabilityResource(
  async (api: DesktopApi) =>
    unwrapPluginApiResponse(await api.plugins!.listMarketplaceSources!()) as MarketplaceSource[]
);
function listMarketplaceSkills(api: DesktopApi, keyword?: string, category?: string) {
  return api.skill!.listMarketplace!({
    page: 1,
    pageSize: 50,
    keyword,
    category,
    sortBy: 'score',
    order: 'desc',
  });
}
const defaultMarketplaceSkills = createCapabilityResource(listMarketplaceSkills);

export function preloadPluginManagement() {
  const api = window.electronAPI;
  if (!api) return;
  const reads = [
    api.plugins?.list && pluginRegistry.read(api, PRELOAD_FRESH_MS),
    api.plugins?.listBuiltin && bundledPlugins.read(api, PRELOAD_FRESH_MS),
    api.plugins?.listMarketplace && pluginMarketplace.read(api, PRELOAD_FRESH_MS),
    api.plugins?.listMarketplaceSources && pluginMarketplaceSources.read(api, PRELOAD_FRESH_MS),
    api.skill?.listMarketplace && defaultMarketplaceSkills.read(api, PRELOAD_FRESH_MS),
  ];
  void Promise.allSettled(reads);
}

interface UsePluginManagementOptions {
  enabled: boolean;
  labels: Record<string, string>;
}

export function usePluginManagement({ enabled, labels: t }: UsePluginManagementOptions) {
  const [plugins, setPlugins] = useState<PluginItem[]>(
    () => pluginRegistry.peek(window.electronAPI)?.plugins ?? []
  );
  const [pluginCapabilities, setPluginCapabilities] = useState<PluginCapability[]>(
    () => pluginRegistry.peek(window.electronAPI)?.capabilities ?? []
  );
  const [isPluginFormOpen, setIsPluginFormOpen] = useState(false);
  const [pluginForm, setPluginForm] = useState<PluginFormState>({
    id: '',
    name: '',
    description: '',
    path: '',
  });
  const isDesktopBridgeMissing = !window.electronAPI?.plugins;
  const zh = /[\u3400-\u9fff]/u.test(t.pluginNoDesktop ?? '');
  const pluginUnavailable = zh
    ? '此插件操作暂时不可用。'
    : 'This plugin action is currently unavailable.';
  const pluginFailure = zh ? '插件操作暂未完成。' : 'The plugin action could not be completed.';
  const [pluginError, setPluginError] = useState('');
  const failure = useRef<{ source: PluginErrorSource; retry?: () => Promise<unknown> } | null>(
    null
  );
  const setRuntimeError = useCallback(
    ({ message, retry }: { message: string; retry?: () => Promise<unknown> }) => {
      failure.current = { source: 'runtime', retry };
      setPluginError(message);
    },
    []
  );
  const clearRuntimeError = useCallback(() => {
    if (failure.current?.source !== 'runtime') return;
    failure.current = null;
    setPluginError('');
  }, []);
  const [marketplacePlugins, setMarketplacePlugins] = useState<MarketplacePlugin[]>(
    () => pluginMarketplace.peek(window.electronAPI) ?? []
  );
  const [marketplaceSources, setMarketplaceSources] = useState<MarketplaceSource[]>(
    () => pluginMarketplaceSources.peek(window.electronAPI) ?? []
  );
  const [marketplaceSearch, setMarketplaceSearch] = useState('');
  const [marketplaceCategory, setMarketplaceCategory] = useState<string | null>(null);
  const [builtinPlugins, setBuiltinPlugins] = useState<BuiltinPluginInfo[]>(
    () => bundledPlugins.peek(window.electronAPI) ?? []
  );
  const [builtinInstalling, setBuiltinInstalling] = useState<string | null>(null);
  const [pluginErrors, setPluginErrors] = useState<PluginSourceErrors>({});
  const [marketplaceSkills, setMarketplaceSkills] = useState<SkillMarketplaceItem[]>(
    () => defaultMarketplaceSkills.peek(window.electronAPI)?.skills ?? []
  );
  const [marketplaceSkillTotal, setMarketplaceSkillTotal] = useState(() => {
    const cached = defaultMarketplaceSkills.peek(window.electronAPI);
    return cached?.total ?? cached?.skills?.length ?? 0;
  });
  const [skillMarketplaceError, setSkillMarketplaceError] = useState('');
  const [installingMarketplaceSkill, setInstallingMarketplaceSkill] = useState<string | null>(null);
  const setPluginSourceError = useCallback((source: PluginErrorSource, message: string) => {
    setPluginErrors((current) => updatePluginSourceError(current, source, message));
    if (message && failure.current?.source !== 'runtime') {
      failure.current = { source };
      setPluginError(message);
    } else if (!message && failure.current?.source === source) {
      failure.current = null;
      setPluginError('');
    }
  }, []);
  const displayedPluginErrors = Object.values(pluginErrors).includes(pluginError)
    ? pluginErrors
    : updatePluginSourceError(pluginErrors, 'runtime', pluginError);

  const registryRequest = useRef(0);
  const refreshPlugins = useCallback(
    async (force = true) => {
      const request = ++registryRequest.current;
      const api = window.electronAPI;
      if (!api?.plugins?.list) {
        setPluginSourceError('registry', '');
        setPlugins([]);
        setPluginCapabilities([]);
        return;
      }

      try {
        setPluginSourceError('registry', '');
        if (force) pluginRegistry.invalidate(api);
        const registry = await pluginRegistry.read(api, force ? 0 : PRELOAD_FRESH_MS);
        if (request !== registryRequest.current) return;
        setPlugins(registry.plugins);
        setPluginCapabilities(registry.capabilities);
      } catch (error) {
        if (request !== registryRequest.current) return;
        const message = pluginErrorMessage(error, pluginFailure);
        setPluginSourceError('registry', message);
      }
    },
    [pluginFailure, setPluginSourceError]
  );

  useEffect(() => {
    if (!enabled) return;
    const requestRef = registryRequest;
    void refreshPlugins(false);
    return () => {
      requestRef.current++;
    };
  }, [enabled, refreshPlugins]);

  const builtinRequest = useRef(0);
  const refreshBuiltin = useCallback(
    async (force = true) => {
      const api = window.electronAPI;
      if (!api?.plugins?.listBuiltin) return;
      const request = ++builtinRequest.current;
      try {
        if (force) bundledPlugins.invalidate(api);
        const list = await bundledPlugins.read(api, force ? 0 : PRELOAD_FRESH_MS);
        if (request !== builtinRequest.current) return;
        setBuiltinPlugins(list);
        setPluginSourceError('builtin', '');
      } catch (error) {
        if (request !== builtinRequest.current) return;
        const message = pluginErrorMessage(error, pluginFailure);
        setPluginSourceError('builtin', message);
      }
    },
    [pluginFailure, setPluginSourceError]
  );

  useEffect(() => {
    if (!enabled) return;
    const requestRef = builtinRequest;
    void refreshBuiltin(false);
    const refreshChanged = () => void refreshBuiltin(true);
    window.addEventListener(CAPABILITIES_CHANGED_EVENT, refreshChanged);
    return () => {
      window.removeEventListener(CAPABILITIES_CHANGED_EVENT, refreshChanged);
      requestRef.current++;
    };
  }, [enabled, refreshBuiltin]);

  const addLocalPlugin = useCallback(async (): Promise<void> => {
    const api = window.electronAPI?.plugins;
    if (!api?.installLocalPackage) {
      if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
      return;
    }

    try {
      clearRuntimeError();
      unwrapPluginApiResponse(await api.installLocalPackage({ path: pluginForm.path }));
      invalidateEngineCapabilities();
      setPluginForm({ id: '', name: '', description: '', path: '' });
      setIsPluginFormOpen(false);
      await refreshPlugins();
    } catch (error) {
      setRuntimeError({
        message: pluginErrorMessage(error, pluginFailure),
        retry: () => addLocalPlugin(),
      });
    }
  }, [
    pluginForm,
    refreshPlugins,
    clearRuntimeError,
    setRuntimeError,
    pluginFailure,
    pluginUnavailable,
  ]);

  const setPluginEnabled = useCallback(
    async (pluginId: string, isEnabled: boolean): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.setEnabled) {
        if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
        return;
      }
      try {
        clearRuntimeError();
        unwrapPluginApiResponse(await api.setEnabled(pluginId, isEnabled));
        invalidateEngineCapabilities();
        await refreshPlugins();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => setPluginEnabled(pluginId, isEnabled),
        });
      }
    },
    [refreshPlugins, clearRuntimeError, setRuntimeError, pluginFailure, pluginUnavailable]
  );

  const removePlugin = useCallback(
    async (pluginId: string, options?: { confirmed?: boolean }): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.remove) {
        if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
        return;
      }
      if (
        !options?.confirmed &&
        !(await useConfirmStore.getState().showConfirm({ message: t.confirmDeletePlugin }))
      ) {
        return;
      }
      try {
        clearRuntimeError();
        unwrapPluginApiResponse(await api.remove(pluginId));
        invalidateEngineCapabilities();
        await refreshPlugins();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => removePlugin(pluginId, { confirmed: true }),
        });
      }
    },
    [
      refreshPlugins,
      t.confirmDeletePlugin,
      clearRuntimeError,
      setRuntimeError,
      pluginFailure,
      pluginUnavailable,
    ]
  );

  const marketplaceRequest = useRef(0);
  const marketplaceSkillQuery = useRef('');
  useEffect(
    () => () => {
      marketplaceRequest.current++;
    },
    []
  );
  const refreshMarketplace = useCallback(
    async (force = true) => {
      const api = window.electronAPI;
      const request = ++marketplaceRequest.current;
      const pluginApi = api?.plugins;
      const skillApi = api?.skill;
      const freshForMs = force ? 0 : PRELOAD_FRESH_MS;
      if (api && force) {
        pluginMarketplace.invalidate(api);
        pluginMarketplaceSources.invalidate(api);
        defaultMarketplaceSkills.invalidate(api);
      }
      // Local marketplace reads and the remote skill-hub request are independent;
      // run them concurrently so a slow network call never delays local data.
      const loadLocalMarketplace = async (): Promise<void> => {
        if (!api || !pluginApi?.listMarketplace) {
          setMarketplacePlugins([]);
          setMarketplaceSources([]);
          setPluginSourceError('marketplace', '');
          return;
        }
        try {
          setPluginSourceError('marketplace', '');
          const list = await pluginMarketplace.read(api, freshForMs);
          if (request !== marketplaceRequest.current) return;
          setMarketplacePlugins(list);
          if (pluginApi.listMarketplaceSources) {
            const sources = await pluginMarketplaceSources.read(api, freshForMs);
            if (request !== marketplaceRequest.current) return;
            setMarketplaceSources(sources);
          } else {
            setMarketplaceSources([
              {
                id: 'openai-bundled',
                name: 'OpenAI bundled marketplace',
                kind: 'builtin',
                pluginCount: list.length,
                canUpgrade: false,
                canRemove: false,
              },
            ]);
          }
        } catch (error) {
          if (request !== marketplaceRequest.current) return;
          const message = pluginErrorMessage(error, pluginFailure);
          setPluginSourceError('marketplace', message);
        }
      };

      const loadSkillMarketplace = async (): Promise<void> => {
        if (!api || !skillApi?.listMarketplace) {
          setMarketplaceSkills([]);
          setMarketplaceSkillTotal(0);
          setSkillMarketplaceError(t.skillMarketplaceDesktopOnly ?? t.pluginNoDesktop);
          return;
        }
        const keyword = marketplaceSearch.trim() || undefined;
        const category = marketplaceCategory ?? undefined;
        const query = keyword || category ? JSON.stringify([keyword, category]) : '';
        if (query !== marketplaceSkillQuery.current) {
          const cached = query ? undefined : defaultMarketplaceSkills.peek(api);
          setMarketplaceSkills(cached?.skills ?? []);
          setMarketplaceSkillTotal(cached?.total ?? cached?.skills?.length ?? 0);
          marketplaceSkillQuery.current = query;
        }
        try {
          setSkillMarketplaceError('');
          const result =
            keyword || category
              ? await listMarketplaceSkills(api, keyword, category)
              : await defaultMarketplaceSkills.read(api, freshForMs);
          if (request !== marketplaceRequest.current) return;
          setMarketplaceSkills(Array.isArray(result.skills) ? result.skills : []);
          setMarketplaceSkillTotal(result.total ?? result.skills?.length ?? 0);
        } catch (error) {
          if (request !== marketplaceRequest.current) return;
          setSkillMarketplaceError(
            pluginErrorMessage(error, t.skillMarketplaceLoadFailed ?? t.pluginNoDesktop)
          );
        }
      };

      await Promise.all([loadLocalMarketplace(), loadSkillMarketplace()]);
    },
    [
      marketplaceCategory,
      marketplaceSearch,
      pluginFailure,
      setPluginSourceError,
      t.pluginNoDesktop,
      t.skillMarketplaceDesktopOnly,
      t.skillMarketplaceLoadFailed,
    ]
  );

  const installSkillFromMarketplace = useCallback(
    async (skill: SkillMarketplaceItem): Promise<boolean> => {
      const api = window.electronAPI?.skill;
      if (!api?.installFromMarketplace) {
        setSkillMarketplaceError(t.skillMarketplaceDesktopOnly ?? t.pluginNoDesktop);
        return false;
      }
      setInstallingMarketplaceSkill(skill.slug);
      try {
        setSkillMarketplaceError('');
        const result = await api.installFromMarketplace({
          slug: skill.slug,
          version: skill.version,
          scope: 'global',
        });
        if (!result?.ok) {
          const errorResult = result as unknown as { error?: unknown };
          const message =
            typeof errorResult?.error === 'string'
              ? errorResult.error
              : (t.skillMarketplaceInstallFailed ?? t.pluginNoDesktop);
          throw new Error(message);
        }
        invalidateEngineCapabilities();
        await api.rescan?.();
        await refreshMarketplace();
        return true;
      } catch (error) {
        setSkillMarketplaceError(
          pluginErrorMessage(error, t.skillMarketplaceInstallFailed ?? t.pluginNoDesktop)
        );
        return false;
      } finally {
        setInstallingMarketplaceSkill(null);
      }
    },
    [
      refreshMarketplace,
      t.pluginNoDesktop,
      t.skillMarketplaceDesktopOnly,
      t.skillMarketplaceInstallFailed,
    ]
  );

  const installLocalPackage = useCallback(
    async (request: InstallLocalPluginPackageRequest): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.installLocalPackage) {
        if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
        return;
      }
      try {
        clearRuntimeError();
        unwrapPluginApiResponse(await api.installLocalPackage(request));
        invalidateEngineCapabilities();
        await refreshPlugins();
        await refreshMarketplace();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => installLocalPackage(request),
        });
      }
    },
    [
      refreshMarketplace,
      refreshPlugins,
      clearRuntimeError,
      setRuntimeError,
      pluginFailure,
      pluginUnavailable,
    ]
  );

  const selectAndInstallLocalPackage = useCallback(async (): Promise<void> => {
    const api = window.electronAPI?.plugins;
    if (!api?.selectLocalPackage || !api.installLocalPackage) {
      if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
      return;
    }
    try {
      clearRuntimeError();
      const selected = unwrapPluginApiResponse(await api.selectLocalPackage());
      if (!selected) return;
      if (typeof selected === 'object') {
        if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
        return;
      }
      await installLocalPackage({ path: selected });
    } catch (error) {
      setRuntimeError({
        message: pluginErrorMessage(error, pluginFailure),
        retry: () => selectAndInstallLocalPackage(),
      });
    }
  }, [installLocalPackage, clearRuntimeError, setRuntimeError, pluginFailure, pluginUnavailable]);

  const addMarketplaceSource = useCallback(
    async (request: AddMarketplaceSourceRequest): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.addMarketplaceSource) {
        if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
        return;
      }
      try {
        clearRuntimeError();
        const sources = unwrapPluginApiResponse(await api.addMarketplaceSource(request));
        setMarketplaceSources(sources as MarketplaceSource[]);
        await refreshMarketplace();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => addMarketplaceSource(request),
        });
      }
    },
    [refreshMarketplace, clearRuntimeError, setRuntimeError, pluginFailure, pluginUnavailable]
  );

  const removeMarketplaceSource = useCallback(
    async (sourceId: string): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.removeMarketplaceSource) {
        if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
        return;
      }
      try {
        clearRuntimeError();
        const sources = unwrapPluginApiResponse(await api.removeMarketplaceSource(sourceId));
        setMarketplaceSources(sources as MarketplaceSource[]);
        await refreshMarketplace();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => removeMarketplaceSource(sourceId),
        });
      }
    },
    [refreshMarketplace, clearRuntimeError, setRuntimeError, pluginFailure, pluginUnavailable]
  );

  const refreshMarketplaceSource = useCallback(
    async (sourceId: string): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.refreshMarketplaceSource) {
        if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
        return;
      }
      try {
        clearRuntimeError();
        const sources = unwrapPluginApiResponse(await api.refreshMarketplaceSource(sourceId));
        setMarketplaceSources(sources as MarketplaceSource[]);
        await refreshMarketplace();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => refreshMarketplaceSource(sourceId),
        });
      }
    },
    [refreshMarketplace, clearRuntimeError, setRuntimeError, pluginFailure, pluginUnavailable]
  );

  // 详情分区批（登记册 R6-1）：getPluginDetails IPC 首次接入渲染层。
  const [pluginDetails, setPluginDetails] = useState<PluginDetailsInfo | null>(null);
  const [pluginDetailsLoading, setPluginDetailsLoading] = useState(false);
  const [pluginDetailsError, setPluginDetailsError] = useState('');
  const openPluginDetails = useCallback(
    async (pluginId: string) => {
      const api = window.electronAPI?.plugins;
      if (!api?.getPluginDetails) {
        setPluginDetailsError(t.pluginNoDesktop);
        return;
      }
      setPluginDetailsLoading(true);
      setPluginDetailsError('');
      try {
        const details = (await api.getPluginDetails(pluginId)) as PluginDetailsInfo | null;
        if (!details) {
          setPluginDetails(null);
          setPluginDetailsError(t.pluginDetailMissing);
          return;
        }
        setPluginDetails(details);
      } catch (error) {
        setPluginDetails(null);
        setPluginDetailsError(pluginErrorMessage(error, pluginFailure));
      } finally {
        setPluginDetailsLoading(false);
      }
    },
    [pluginFailure, t]
  );
  const closePluginDetails = useCallback(() => {
    setPluginDetails(null);
    setPluginDetailsError('');
  }, []);

  const installFromMarketplace = useCallback(
    async (pluginId: string): Promise<boolean> => {
      const api = window.electronAPI?.plugins;
      if (api?.installFromMarketplace) {
        try {
          clearRuntimeError();
          unwrapPluginApiResponse(await api.installFromMarketplace(pluginId));
          invalidateEngineCapabilities();
          await refreshPlugins();
          await refreshMarketplace();
          return true;
        } catch (error) {
          setRuntimeError({
            message: pluginErrorMessage(error, pluginFailure),
            retry: () => installFromMarketplace(pluginId),
          });
          return false;
        }
      }
      if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
      return false;
    },
    [
      refreshPlugins,
      refreshMarketplace,
      clearRuntimeError,
      setRuntimeError,
      pluginFailure,
      pluginUnavailable,
    ]
  );

  const updateFromMarketplace = useCallback(
    async (pluginId: string): Promise<boolean> => {
      const api = window.electronAPI?.plugins;
      if (!api?.updateFromMarketplace) {
        if (window.electronAPI?.plugins) setRuntimeError({ message: pluginUnavailable });
        return false;
      }
      try {
        clearRuntimeError();
        unwrapPluginApiResponse(await api.updateFromMarketplace(pluginId));
        invalidateEngineCapabilities();
        await refreshPlugins();
        await refreshMarketplace();
        return true;
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => updateFromMarketplace(pluginId),
        });
        return false;
      }
    },
    [
      refreshMarketplace,
      refreshPlugins,
      clearRuntimeError,
      setRuntimeError,
      pluginFailure,
      pluginUnavailable,
    ]
  );

  const setBuiltinEnabled = useCallback(
    async (id: string, nextEnabled: boolean): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.setBuiltinEnabled) return;
      try {
        clearRuntimeError();
        unwrapPluginApiResponse(await api.setBuiltinEnabled(id, nextEnabled));
        invalidateEngineCapabilities();
        notifyCapabilitiesChanged();
        if (!enabled) await refreshBuiltin();
        await refreshPlugins();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => setBuiltinEnabled(id, nextEnabled),
        });
      }
    },
    [enabled, refreshBuiltin, refreshPlugins, clearRuntimeError, setRuntimeError, pluginFailure]
  );

  const installOrUpdateBuiltin = useCallback(
    async (id: string): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.installOrUpdateBuiltin) return;
      try {
        setBuiltinInstalling(id);
        clearRuntimeError();
        unwrapPluginApiResponse(await api.installOrUpdateBuiltin(id));
        invalidateEngineCapabilities();
        notifyCapabilitiesChanged();
        if (!enabled) await refreshBuiltin();
        await refreshPlugins();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => installOrUpdateBuiltin(id),
        });
      } finally {
        setBuiltinInstalling(null);
      }
    },
    [enabled, refreshBuiltin, refreshPlugins, clearRuntimeError, setRuntimeError, pluginFailure]
  );

  const uninstallBuiltin = useCallback(
    async (id: string): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.uninstallBuiltin) return;
      try {
        setBuiltinInstalling(id);
        clearRuntimeError();
        unwrapPluginApiResponse(await api.uninstallBuiltin(id));
        invalidateEngineCapabilities();
        notifyCapabilitiesChanged();
        if (!enabled) await refreshBuiltin();
        await refreshPlugins();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => uninstallBuiltin(id),
        });
      } finally {
        setBuiltinInstalling(null);
      }
    },
    [enabled, refreshBuiltin, refreshPlugins, clearRuntimeError, setRuntimeError, pluginFailure]
  );

  const repairBuiltin = useCallback(
    async (id: string): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.repairBuiltin) return;
      try {
        setBuiltinInstalling(id);
        clearRuntimeError();
        unwrapPluginApiResponse(await api.repairBuiltin(id));
        invalidateEngineCapabilities();
        notifyCapabilitiesChanged();
        if (!enabled) await refreshBuiltin();
        await refreshPlugins();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => repairBuiltin(id),
        });
      } finally {
        setBuiltinInstalling(null);
      }
    },
    [enabled, refreshBuiltin, refreshPlugins, clearRuntimeError, setRuntimeError, pluginFailure]
  );

  const repairBuiltinIntegration = useCallback(
    async (id: string): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.repairBuiltinIntegration) return;
      try {
        setBuiltinInstalling(id);
        clearRuntimeError();
        unwrapPluginApiResponse(await api.repairBuiltinIntegration(id));
        invalidateEngineCapabilities();
        notifyCapabilitiesChanged();
        if (!enabled) await refreshBuiltin();
        await refreshPlugins();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => repairBuiltinIntegration(id),
        });
      } finally {
        setBuiltinInstalling(null);
      }
    },
    [enabled, refreshBuiltin, refreshPlugins, clearRuntimeError, setRuntimeError, pluginFailure]
  );

  const requestBuiltinPermissions = useCallback(
    async (id: string): Promise<void> => {
      const api = window.electronAPI?.plugins;
      if (!api?.requestBuiltinPermissions) return;
      try {
        setBuiltinInstalling(id);
        clearRuntimeError();
        unwrapPluginApiResponse(await api.requestBuiltinPermissions(id));
        invalidateEngineCapabilities();
        notifyCapabilitiesChanged();
        if (!enabled) await refreshBuiltin();
        await refreshPlugins();
      } catch (error) {
        setRuntimeError({
          message: pluginErrorMessage(error, pluginFailure),
          retry: () => requestBuiltinPermissions(id),
        });
      } finally {
        setBuiltinInstalling(null);
      }
    },
    [enabled, refreshBuiltin, refreshPlugins, clearRuntimeError, setRuntimeError, pluginFailure]
  );

  const sourceError = (['registry', 'builtin', 'marketplace'] as const).find(
    (source) => pluginErrors[source]
  );
  const dismissPluginError = () => {
    const source = failure.current?.source ?? sourceError;
    if (source === 'runtime') clearRuntimeError();
    else if (source) setPluginSourceError(source, '');
  };
  const retryPluginError = () => {
    const source = failure.current?.source ?? sourceError;
    const retry = failure.current?.retry;
    dismissPluginError();
    if (retry) return retry();
    if (source === 'builtin') return refreshBuiltin();
    if (source === 'marketplace') return refreshMarketplace();
    return refreshPlugins();
  };

  return {
    plugins,
    pluginCapabilities,
    isDesktopBridgeMissing,
    pluginError: pluginError || (sourceError ? (pluginErrors[sourceError] ?? '') : ''),
    dismissPluginError,
    retryPluginError,
    pluginErrors: displayedPluginErrors,
    isPluginFormOpen,
    setIsPluginFormOpen,
    pluginForm,
    setPluginForm,
    addLocalPlugin,
    installLocalPackage,
    selectAndInstallLocalPackage,
    setPluginEnabled,
    removePlugin,
    marketplacePlugins,
    marketplaceSkills,
    marketplaceSkillTotal,
    skillMarketplaceError,
    installingMarketplaceSkill,
    marketplaceSources,
    pluginDetails,
    pluginDetailsLoading,
    pluginDetailsError,
    openPluginDetails,
    closePluginDetails,
    marketplaceSearch,
    setMarketplaceSearch,
    marketplaceCategory,
    setMarketplaceCategory,
    refreshPlugins,
    refreshMarketplace,
    addMarketplaceSource,
    removeMarketplaceSource,
    refreshMarketplaceSource,
    installFromMarketplace,
    installSkillFromMarketplace,
    updateFromMarketplace,
    builtinPlugins,
    builtinInstalling,
    refreshBuiltin,
    setBuiltinEnabled,
    installOrUpdateBuiltin,
    repairBuiltin,
    repairBuiltinIntegration,
    uninstallBuiltin,
    requestBuiltinPermissions,
  };
}
