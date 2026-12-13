import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  createCapabilityResource,
  preloadPluginManagement,
} from '../../../features/plugin-management';
import { oriaCoreInvalidationBus } from '../model/oriaCoreInvalidationBus';

/**
 * Capability-hub inventory controller（hook 实现）。
 *
 * 类型、常量与 OriaCoreCapabilityHubsController 接口在
 * `./useOriaCoreCapabilityHubs.types.ts`（B4 拆分）；本文件聚焦实现。
 */

// 公共 API 兼容：类型面继续从本模块导出。
export * from './useOriaCoreCapabilityHubs.types';
import {
  BACKGROUND_ACTION_POLL_LIMIT,
  BACKGROUND_ACTION_POLL_MS,
  DEFAULT_USAGE_DAYS,
  ORIA_CORE_SKILL_UPDATE_ALL_KEY,
  ORIA_CORE_USAGE_DAY_OPTIONS,
  MCP_OAUTH_MAX_CONSECUTIVE_FAILURES,
  MCP_OAUTH_POLL_LIMIT,
  MCP_OAUTH_POLL_MS,
  MEMORY_OAUTH_POLL_LIMIT,
  MEMORY_OAUTH_POLL_MS,
  SKILL_ACTION_LINES,
  SKILL_ACTION_POLL_LIMIT,
  SKILL_ACTION_POLL_MS,
} from './useOriaCoreCapabilityHubs.types';
import type {
  OriaCoreCapabilityHubKey,
  OriaCoreCapabilityHubsController,
  OriaCoreCronMutationState,
  OriaCoreCuratorState,
  OriaCoreHubDetailRecord,
  OriaCoreHubListState,
  OriaCoreHubUsageState,
  OriaCoreMcpMutationState,
  OriaCoreMemoryMutationState,
  OriaCoreSkillHubState,
  OriaCoreWebhookMutationState,
  HubActionStatus,
  HubCronJob,
  HubCronJobCreatePayload,
  HubCronJobUpdates,
  HubMcpOAuthFlow,
  HubMemoryOAuthStatus,
  HubSkillActionReceipt,
  WebhookCreatePayload,
} from './useOriaCoreCapabilityHubs.types';

type OriaCoreApi = Window['electronAPI']['oriaCore'];
export interface OriaCoreMcpManagement {
  addMcpServer(
    input: Omit<Parameters<OriaCoreApi['addHubMcpServer']>[0], 'profile'>
  ): Promise<void>;
  removeMcpServer(name: string): Promise<void>;
}

const PRELOAD_FRESH_MS = 30_000;
const skillsResource = createCapabilityResource((api: OriaCoreApi) =>
  api.listHubSkills({ profile: null })
);
// Only the active profile's catalog is shared between the hub and @ mentions.
// Rotate the cache key before a stale pending read can be reused, even if the
// previous consumer unmounted before the debounced invalidation was delivered.
type McpScope = { api: OriaCoreApi; profile: string | null; revision: number };
const mcpScopes = new WeakMap<OriaCoreApi, McpScope>();
function mcpScope(api: OriaCoreApi, profile: string | null): McpScope {
  const revision = oriaCoreInvalidationBus.revision('mcp');
  const current = mcpScopes.get(api);
  if (current?.profile === profile && current.revision === revision) return current;
  const next = { api, profile, revision };
  mcpScopes.set(api, next);
  return next;
}
const mcpResource = createCapabilityResource(({ api, profile }: McpScope) =>
  api.getHubMcpCatalog({ profile })
);
const skillSourcesResource = createCapabilityResource((api: OriaCoreApi) =>
  api.listHubSkillSources({ profile: null })
);

const emptyLists = (): OriaCoreHubListState => ({
  skills: null,
  cron: null,
  mcp: null,
  memory: null,
  webhooks: null,
});
const emptySkillHub = (): OriaCoreSkillHubState => ({
  sources: null,
  sourcesLoading: false,
  sourcesOffline: false,
  searchOffline: false,
  query: '',
  search: null,
  searching: false,
  preview: null,
  previewLoading: false,
  previewError: null,
  scan: null,
  scanning: false,
  scanError: null,
  actions: {},
  toggling: {},
  pendingDelete: null,
  error: null,
});
const emptyWebhookMutation = (): OriaCoreWebhookMutationState => ({
  enabling: false,
  enableResult: null,
  creating: false,
  created: null,
  deleteTarget: null,
  deleting: false,
  toggling: {},
  error: null,
});
const emptyCronMutation = (): OriaCoreCronMutationState => ({
  deliveryTargets: null,
  deliveryTargetsLoading: false,
  blueprints: null,
  blueprintsLoading: false,
  saveCount: 0,
  saving: false,
  pausing: {},
  triggering: {},
  deleteTarget: null,
  deleting: false,
  instantiating: false,
  error: null,
});
const emptyMcpMutation = (): OriaCoreMcpMutationState => ({
  tests: {},
  toggling: {},
  installs: {},
  oauth: {},
  error: null,
});
const emptyMemoryMutation = (): OriaCoreMemoryMutationState => ({
  oauth: {},
  resetTarget: null,
  resetting: false,
  resetResult: null,
  error: null,
});
const emptyCurator = (): OriaCoreCuratorState => ({
  status: null,
  statusLoading: false,
  toggling: false,
  running: false,
  runConfirm: false,
  action: null,
  error: null,
});

function messageFrom(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function backgroundActionError(
  action: string,
  status: HubActionStatus & { output?: string; error?: string }
): Error {
  const lastLine = [status.error, status.output, status.lines?.join('\n')]
    .map((text) =>
      text
        ?.split(/[\r\n]+/u)
        .map((line) => line.trim())
        .filter(Boolean)
        .at(-1)
    )
    .find(Boolean);
  return new Error(
    `${action} failed (exit code ${status.exitCode})${lastLine ? `: ${lastLine}` : ''}`
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

export function useOriaCoreCapabilityHubs({
  warmWorkspace = false,
  warmMentions = warmWorkspace,
  mcpProfile = null,
}: {
  warmWorkspace?: boolean;
  warmMentions?: boolean;
  mcpProfile?: string | null;
} = {}): OriaCoreCapabilityHubsController & OriaCoreMcpManagement {
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const cronListGenerationRef = useRef(0);
  const cronScopeGenerationRef = useRef(0);
  const cronProfileRef = useRef<string | null>(null);
  const [cronProfile, publishCronProfile] = useState<string | null>(null);
  const detailGenerationRef = useRef(0);
  const skillHubSourcesRef = useRef(0);
  const skillHubQueryRef = useRef(0);
  const skillHubPreviewRef = useRef(0);
  const skillHubScanRef = useRef(0);
  const skillActionGenerationRef = useRef(0);
  const cronFormGenerationRef = useRef(0);
  const backgroundActionGenerationRef = useRef(0);
  const mcpProfileRef = useRef(mcpProfile);
  const mcpProfileGenerationRef = useRef(0);
  const mcpMutationGenerationRef = useRef(0);
  const mcpOAuthGenerationRef = useRef(0);
  const memoryOAuthGenerationRef = useRef(0);
  const [open, setOpen] = useState(false);
  const [hub, setHub] = useState<OriaCoreCapabilityHubKey | null>(null);
  const currentHubRef = useRef<OriaCoreCapabilityHubKey | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lists, setLists] = useState<OriaCoreHubListState>(() => ({
    ...emptyLists(),
    skills: skillsResource.peek(window.electronAPI?.oriaCore) ?? null,
    mcp: window.electronAPI?.oriaCore
      ? (mcpResource.peek(mcpScope(window.electronAPI.oriaCore, mcpProfile)) ?? null)
      : null,
  }));
  // Stale-while-revalidate read side for loadHub: cached lists render
  // immediately while the refresh is in flight (Codex query-cache parity).
  const listsRef = useRef(lists);
  listsRef.current = lists;
  const [detail, setDetail] = useState<OriaCoreHubDetailRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const usageDaysRef = useRef<number>(DEFAULT_USAGE_DAYS);
  const [usage, setUsage] = useState<OriaCoreHubUsageState>({
    days: DEFAULT_USAGE_DAYS,
    analytics: null,
  });
  const [skillsHub, setSkillsHub] = useState<OriaCoreSkillHubState>(() => ({
    ...emptySkillHub(),
    sources: skillSourcesResource.peek(window.electronAPI?.oriaCore) ?? null,
  }));
  const [webhookMutation, setWebhookMutation] =
    useState<OriaCoreWebhookMutationState>(emptyWebhookMutation());
  const [cronMutation, setCronMutation] = useState<OriaCoreCronMutationState>(emptyCronMutation());
  const [mcpMutation, setMcpMutation] = useState<OriaCoreMcpMutationState>(emptyMcpMutation());
  const [memoryMutation, setMemoryMutation] =
    useState<OriaCoreMemoryMutationState>(emptyMemoryMutation());
  const [curator, setCurator] = useState<OriaCoreCuratorState>(emptyCurator());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      cronListGenerationRef.current += 1;
      detailGenerationRef.current += 1;
      skillActionGenerationRef.current += 1;
      cronFormGenerationRef.current += 1;
      backgroundActionGenerationRef.current += 1;
      mcpMutationGenerationRef.current += 1;
      mcpOAuthGenerationRef.current += 1;
      memoryOAuthGenerationRef.current += 1;
    };
  }, []);

  const readMcpCatalog = useCallback(async (freshForMs: number) => {
    const api = window.electronAPI.oriaCore;
    const scope = mcpScope(api, mcpProfileRef.current);
    const generation = mcpProfileGenerationRef.current;
    const active = () =>
      mountedRef.current &&
      window.electronAPI?.oriaCore === api &&
      mcpProfileGenerationRef.current === generation &&
      oriaCoreInvalidationBus.revision('mcp') === scope.revision;
    try {
      const mcp = await mcpResource.read(scope, freshForMs);
      if (!active() || mcpResource.peek(scope) !== mcp) return;
      setLists((current) => (current.mcp === mcp ? current : { ...current, mcp }));
    } catch (cause) {
      if (!active()) return;
      // Keep the visible same-profile value but make reopening retry immediately.
      mcpResource.invalidate(scope);
      throw cause;
    }
  }, []);

  // Detached conversations still have @ mentions, but no settings marketplace.
  useEffect(() => {
    if (!warmMentions) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || !window.electronAPI?.oriaCore) return;
      void readMcpCatalog(PRELOAD_FRESH_MS).catch(() => undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [mcpProfile, readMcpCatalog, warmMentions]);

  useEffect(() => {
    if (!warmWorkspace) return;
    const api = window.electronAPI?.oriaCore;
    if (!api) return;
    let cancelled = false;
    const active = () => !cancelled && mountedRef.current && window.electronAPI?.oriaCore === api;
    // Mention discovery stays immediate. Let the active conversation and shell
    // paint before competing for gateway slots with the settings inventories.
    const preload = () => {
      if (!active()) return;
      preloadPluginManagement();
      void skillsResource
        .read(api, PRELOAD_FRESH_MS)
        .then((skills) => {
          if (!active() || skillsResource.peek(api) !== skills) return;
          setLists((current) => ({ ...current, skills: current.skills ?? skills }));
        })
        .catch(() => undefined);
      void skillSourcesResource
        .read(api, PRELOAD_FRESH_MS)
        .then((sources) => {
          if (!active() || skillSourcesResource.peek(api) !== sources) return;
          setSkillsHub((current) => ({ ...current, sources: current.sources ?? sources }));
        })
        .catch(() => undefined);
    };
    const idle = window.requestIdleCallback?.(preload, { timeout: 1500 });
    if (idle === undefined) queueMicrotask(preload);
    return () => {
      cancelled = true;
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
    };
  }, [warmWorkspace]);

  const loadCronJobs = useCallback(async (): Promise<void> => {
    const generation = ++cronListGenerationRef.current;
    const cron = await window.electronAPI.oriaCore.listHubCronJobs({
      profile: cronProfileRef.current,
    });
    if (!mountedRef.current || cronListGenerationRef.current !== generation) return;
    setLists((current) => ({ ...current, cron }));
  }, []);

  const loadHub = useCallback(
    async (target: OriaCoreCapabilityHubKey, freshForMs = 0) => {
      const generation = ++generationRef.current;
      // Cache-first: hubs with existing data keep rendering it and refresh
      // silently; only a cold hub pays with the loading state.
      const api = window.electronAPI?.oriaCore;
      const current = listsRef.current;
      const cachedSkills = target === 'skills' && api ? skillsResource.peek(api) : undefined;
      const cachedMcp =
        target === 'mcp' && api
          ? mcpResource.peek(mcpScope(api, mcpProfileRef.current))
          : undefined;
      if (cachedSkills || cachedMcp) {
        setLists((lists) => ({
          ...lists,
          skills: cachedSkills ?? lists.skills,
          mcp: cachedMcp ?? lists.mcp,
        }));
      }
      const hubHasCachedData =
        (target === 'skills' && (current.skills !== null || cachedSkills !== undefined)) ||
        (target === 'cron' && current.cron !== null) ||
        (target === 'mcp' && (current.mcp !== null || cachedMcp !== undefined)) ||
        (target === 'memory' && current.memory !== null) ||
        (target === 'webhooks' && current.webhooks !== null);
      setLoading(!hubHasCachedData);
      setError(null);
      try {
        if (target === 'skills') {
          const skills = await skillsResource.read(window.electronAPI.oriaCore, freshForMs);
          if (!mountedRef.current || generationRef.current !== generation) return;
          setLists((current) => ({ ...current, skills }));
        } else if (target === 'cron') {
          await loadCronJobs();
          if (!mountedRef.current || generationRef.current !== generation) return;
        } else if (target === 'mcp') {
          await readMcpCatalog(freshForMs);
        } else if (target === 'memory') {
          const memory = await window.electronAPI.oriaCore.getHubMemoryStatus({ profile: null });
          if (!mountedRef.current || generationRef.current !== generation) return;
          setLists((current) => ({ ...current, memory }));
        } else if (target === 'webhooks') {
          const webhooks = await window.electronAPI.oriaCore.listWebhooks({ profile: null });
          if (!mountedRef.current || generationRef.current !== generation) return;
          setLists((current) => ({ ...current, webhooks }));
        } else if (target === 'artifacts') {
          // Registry-backed page; the shared in-memory artifact registry is
          // populated by rendered chat messages, so no Oria Core runtime load.
        } else {
          const analytics = await window.electronAPI.oriaCore.getHubUsageAnalytics({
            profile: null,
            days: usageDaysRef.current,
          });
          if (!mountedRef.current || generationRef.current !== generation) return;
          setUsage((current) => ({ ...current, analytics }));
        }
      } catch (cause) {
        if (!mountedRef.current || generationRef.current !== generation) return;
        setError(messageFrom(cause));
      } finally {
        if (mountedRef.current && generationRef.current === generation) setLoading(false);
      }
    },
    [loadCronJobs, readMcpCatalog]
  );

  useLayoutEffect(() => {
    if (mcpProfileRef.current === mcpProfile) return;
    mcpProfileRef.current = mcpProfile;
    mcpProfileGenerationRef.current += 1;
    if (window.electronAPI?.oriaCore) mcpScope(window.electronAPI.oriaCore, mcpProfile);
    mcpMutationGenerationRef.current += 1;
    mcpOAuthGenerationRef.current += 1;
    setMcpMutation(emptyMcpMutation());
    listsRef.current = { ...listsRef.current, mcp: null };
    setLists((current) => ({ ...current, mcp: null }));
    if (currentHubRef.current === 'mcp') void loadHub('mcp', PRELOAD_FRESH_MS);
  }, [loadHub, mcpProfile]);

  const refreshCronJobs = useCallback(() => {
    void loadCronJobs().catch(() => undefined);
  }, [loadCronJobs]);

  const loadCronFormData = useCallback(() => {
    const generation = ++cronFormGenerationRef.current;
    setCronMutation((current) => ({
      ...current,
      deliveryTargetsLoading: true,
      blueprintsLoading: true,
      error: null,
    }));
    void (async () => {
      try {
        const [deliveryTargets, blueprintsResponse] = await Promise.all([
          window.electronAPI.oriaCore.getCronDeliveryTargets({ profile: cronProfileRef.current }),
          window.electronAPI.oriaCore.getAutomationBlueprints({ profile: cronProfileRef.current }),
        ]);
        if (!mountedRef.current || cronFormGenerationRef.current !== generation) return;
        setCronMutation((current) => ({
          ...current,
          deliveryTargets,
          blueprints: blueprintsResponse.blueprints,
          deliveryTargetsLoading: false,
          blueprintsLoading: false,
        }));
      } catch (cause) {
        if (!mountedRef.current || cronFormGenerationRef.current !== generation) return;
        setCronMutation((current) => ({
          ...current,
          deliveryTargetsLoading: false,
          blueprintsLoading: false,
          error: messageFrom(cause),
        }));
      }
    })();
  }, []);

  const setCronProfile = useCallback(
    (profile: string | null) => {
      if (cronProfileRef.current === profile) return;
      cronProfileRef.current = profile;
      publishCronProfile(profile);
      cronScopeGenerationRef.current += 1;
      cronListGenerationRef.current += 1;
      cronFormGenerationRef.current += 1;
      detailGenerationRef.current += 1;
      listsRef.current = { ...listsRef.current, cron: null };
      setLists((current) => ({ ...current, cron: null }));
      setCronMutation(emptyCronMutation());
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      void loadHub('cron');
      loadCronFormData();
    },
    [loadCronFormData, loadHub]
  );

  const loadCuratorStatus = useCallback(() => {
    setCurator((current) => ({ ...current, statusLoading: true, error: null }));
    void (async () => {
      try {
        const status = await window.electronAPI.oriaCore.getCuratorStatus({ profile: null });
        if (!mountedRef.current) return;
        setCurator((current) => ({ ...current, status, statusLoading: false }));
      } catch (cause) {
        if (!mountedRef.current) return;
        setCurator((current) => ({ ...current, statusLoading: false, error: messageFrom(cause) }));
      }
    })();
  }, []);

  const selectHub = useCallback(
    (target: OriaCoreCapabilityHubKey, overlay: boolean) => {
      currentHubRef.current = target;
      setOpen(overlay);
      setHub(target);
      detailGenerationRef.current += 1;
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      setWebhookMutation((current) => ({ ...current, created: null, enableResult: null }));
      setCronMutation((current) => ({
        ...current,
        deleteTarget: null,
        deleting: false,
        error: null,
      }));
      setMcpMutation((current) => ({ ...current, error: null }));
      setMemoryMutation((current) => ({
        ...current,
        resetTarget: null,
        resetting: false,
        error: null,
      }));
      setCurator((current) => ({ ...current, error: null }));
      void loadHub(target, PRELOAD_FRESH_MS);
      if (target === 'cron') void loadCronFormData();
      if (target === 'memory') void loadCuratorStatus();
    },
    [loadCronFormData, loadCuratorStatus, loadHub]
  );
  const openHub = useCallback(
    (target: OriaCoreCapabilityHubKey) => selectHub(target, true),
    [selectHub]
  );
  const activateHub = useCallback(
    (target: OriaCoreCapabilityHubKey) => selectHub(target, false),
    [selectHub]
  );

  const refresh = useCallback(() => {
    if (!hub) return;
    void loadHub(hub);
  }, [hub, loadHub]);

  const close = useCallback(() => {
    currentHubRef.current = null;
    cronScopeGenerationRef.current += 1;
    cronListGenerationRef.current += 1;
    generationRef.current += 1;
    detailGenerationRef.current += 1;
    skillHubQueryRef.current += 1;
    skillHubPreviewRef.current += 1;
    skillHubScanRef.current += 1;
    skillActionGenerationRef.current += 1;
    cronFormGenerationRef.current += 1;
    backgroundActionGenerationRef.current += 1;
    mcpMutationGenerationRef.current += 1;
    mcpOAuthGenerationRef.current += 1;
    memoryOAuthGenerationRef.current += 1;
    setOpen(false);
    setHub(null);
    setLoading(false);
    setDetail(null);
    setDetailLoading(false);
    setDetailError(null);
    setWebhookMutation(emptyWebhookMutation());
    setSkillsHub(({ sources, sourcesLoading, sourcesOffline }) => ({
      ...emptySkillHub(),
      sources,
      sourcesLoading,
      sourcesOffline,
    }));
    setCronMutation(emptyCronMutation());
    setMcpMutation(emptyMcpMutation());
    setMemoryMutation(emptyMemoryMutation());
    setCurator(emptyCurator());
  }, []);

  const loadDetail = useCallback(async (fetchDetail: () => Promise<OriaCoreHubDetailRecord>) => {
    const generation = ++detailGenerationRef.current;
    setDetail(null);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const loaded = await fetchDetail();
      if (!mountedRef.current || detailGenerationRef.current !== generation) return;
      setDetail(loaded);
    } catch (cause) {
      if (!mountedRef.current || detailGenerationRef.current !== generation) return;
      setDetailError(messageFrom(cause));
    } finally {
      if (mountedRef.current && detailGenerationRef.current === generation) {
        setDetailLoading(false);
      }
    }
  }, []);

  const openSkillDetail = useCallback(
    (name: string) => {
      void loadDetail(async () => {
        const detailResponse = await window.electronAPI.oriaCore.getHubSkillDetail({
          profile: null,
          name,
        });
        return {
          hub: 'skills',
          name: detailResponse.name,
          detail: { content: detailResponse.content, path: detailResponse.path },
        };
      });
    },
    [loadDetail]
  );

  const openCronJobDetail = useCallback(
    (id: string) => {
      void loadDetail(async () => {
        const job = await window.electronAPI.oriaCore.getHubCronJob({
          profile: cronProfileRef.current,
          name: id,
        });
        return {
          hub: 'cron',
          name: job.id,
          detail: {
            prompt: job.prompt,
            scheduleDisplay: job.scheduleDisplay ?? job.schedule?.display ?? null,
            enabled: job.enabled,
            lastRunAt: job.lastRunAt,
            lastStatus: job.lastStatus ?? null,
            lastError: job.lastError,
            lastDeliveryError: job.lastDeliveryError ?? null,
            redelivery: job.redelivery ?? null,
            nextRunAt: job.nextRunAt,
            state: job.state,
            deliver: job.deliver,
            model: job.model,
            provider: job.provider,
            workdir: job.workdir,
            approvalPolicy: job.approvalPolicy,
            terminalBackend: job.terminalBackend,
          },
        };
      });
    },
    [loadDetail]
  );

  const openMemoryProviderDetail = useCallback(
    (name: string) => {
      void loadDetail(async () => {
        const config = await window.electronAPI.oriaCore.getHubMemoryProviderConfig({
          profile: null,
          name,
        });
        return {
          hub: 'memory',
          name: config.name,
          detail: { label: config.label, docsUrl: config.docsUrl, fields: config.fields },
        };
      });
    },
    [loadDetail]
  );

  const openWebhookDetail = useCallback(
    (name: string) => {
      void loadDetail(async () => {
        const route = await window.electronAPI.oriaCore.getWebhookDetail({ profile: null, name });
        return {
          hub: 'webhooks',
          name: route.name,
          detail: {
            description: route.description,
            events: route.events,
            deliver: route.deliver,
            deliverOnly: route.deliverOnly,
            prompt: route.prompt,
            script: route.script,
            skills: route.skills,
            createdAt: route.createdAt,
            url: route.url,
            secretSet: route.secretSet,
            enabled: route.enabled,
          },
        };
      });
    },
    [loadDetail]
  );

  const closeDetail = useCallback(() => {
    detailGenerationRef.current += 1;
    setDetail(null);
    setDetailLoading(false);
    setDetailError(null);
  }, []);

  const createCronJob = useCallback(
    (payload: HubCronJobCreatePayload) => {
      setCronMutation((current) => ({ ...current, saving: true, error: null }));
      const scopeGeneration = cronScopeGenerationRef.current;
      void (async () => {
        try {
          const job = await window.electronAPI.oriaCore.createHubCronJob({
            profile: cronProfileRef.current,
            payload,
          });
          oriaCoreInvalidationBus.emit(['cron']);
          if (!mountedRef.current || cronScopeGenerationRef.current !== scopeGeneration) return;
          setLists((current) =>
            current.cron && !current.cron.some((entry) => entry.id === job.id)
              ? { ...current, cron: [job, ...current.cron] }
              : current
          );
          setCronMutation((current) => ({
            ...current,
            saving: false,
            saveCount: current.saveCount + 1,
          }));
          refreshCronJobs();
        } catch (cause) {
          if (!mountedRef.current || cronScopeGenerationRef.current !== scopeGeneration) return;
          setCronMutation((current) => ({ ...current, saving: false, error: messageFrom(cause) }));
        }
      })();
    },
    [refreshCronJobs]
  );

  const updateCronJob = useCallback(
    (id: string, updates: HubCronJobUpdates) => {
      setCronMutation((current) => ({ ...current, saving: true, error: null }));
      const scopeGeneration = cronScopeGenerationRef.current;
      void (async () => {
        try {
          await window.electronAPI.oriaCore.updateHubCronJob({
            profile: cronProfileRef.current,
            id,
            updates,
          });
          oriaCoreInvalidationBus.emit(['cron']);
          if (!mountedRef.current || cronScopeGenerationRef.current !== scopeGeneration) return;
          setCronMutation((current) => ({
            ...current,
            saving: false,
            saveCount: current.saveCount + 1,
          }));
          refreshCronJobs();
        } catch (cause) {
          if (!mountedRef.current || cronScopeGenerationRef.current !== scopeGeneration) return;
          setCronMutation((current) => ({ ...current, saving: false, error: messageFrom(cause) }));
        }
      })();
    },
    [refreshCronJobs]
  );

  const runCronJobToggle = useCallback(
    (id: string, field: 'pausing' | 'triggering', call: () => Promise<HubCronJob>) => {
      setCronMutation((current) => ({
        ...current,
        [field]: { ...current[field], [id]: true },
        error: null,
      }));
      const scopeGeneration = cronScopeGenerationRef.current;
      void (async () => {
        try {
          await call();
          oriaCoreInvalidationBus.emit(['cron']);
          if (!mountedRef.current || cronScopeGenerationRef.current !== scopeGeneration) return;
          setCronMutation((current) => ({
            ...current,
            [field]: { ...current[field], [id]: false },
          }));
          refreshCronJobs();
        } catch (cause) {
          if (!mountedRef.current || cronScopeGenerationRef.current !== scopeGeneration) return;
          setCronMutation((current) => ({
            ...current,
            [field]: { ...current[field], [id]: false },
            error: messageFrom(cause),
          }));
          refreshCronJobs();
        }
      })();
    },
    [refreshCronJobs]
  );

  const pauseCronJob = useCallback(
    (id: string) => {
      runCronJobToggle(id, 'pausing', () =>
        window.electronAPI.oriaCore.pauseHubCronJob({ profile: cronProfileRef.current, id })
      );
    },
    [runCronJobToggle]
  );

  const resumeCronJob = useCallback(
    (id: string) => {
      runCronJobToggle(id, 'pausing', () =>
        window.electronAPI.oriaCore.resumeHubCronJob({ profile: cronProfileRef.current, id })
      );
    },
    [runCronJobToggle]
  );

  const triggerCronJob = useCallback(
    (id: string) => {
      runCronJobToggle(id, 'triggering', () =>
        window.electronAPI.oriaCore.triggerHubCronJob({ profile: cronProfileRef.current, id })
      );
    },
    [runCronJobToggle]
  );

  const runOncePausedCronJob = useCallback(
    (id: string) => {
      // Dedicated endpoint only: falling back to trigger would resume the paused schedule.
      if (typeof window.electronAPI?.oriaCore?.runOncePausedHubCronJob !== 'function') {
        setCronMutation((current) => ({
          ...current,
          error: messageFrom(
            new Error('This engine cannot run a paused routine once without resuming it.')
          ),
        }));
        return;
      }
      runCronJobToggle(id, 'triggering', () =>
        window.electronAPI.oriaCore.runOncePausedHubCronJob({
          profile: cronProfileRef.current,
          id,
        })
      );
    },
    [runCronJobToggle]
  );

  const requestCronDelete = useCallback((id: string) => {
    setCronMutation((current) => ({ ...current, deleteTarget: id, error: null }));
  }, []);

  const cancelCronDelete = useCallback(() => {
    setCronMutation((current) => ({ ...current, deleteTarget: null }));
  }, []);

  const confirmCronDelete = useCallback(() => {
    const target = cronMutation.deleteTarget;
    if (!target) return;
    setCronMutation((current) => ({ ...current, deleting: true, error: null }));
    const scopeGeneration = cronScopeGenerationRef.current;
    void (async () => {
      try {
        const result = await window.electronAPI.oriaCore.deleteHubCronJob({
          profile: cronProfileRef.current,
          id: target,
        });
        if (!result.ok) throw new Error('Cron job could not be deleted');
        oriaCoreInvalidationBus.emit(['cron']);
        if (!mountedRef.current || cronScopeGenerationRef.current !== scopeGeneration) return;
        setCronMutation((current) => ({ ...current, deleting: false, deleteTarget: null }));
        refreshCronJobs();
      } catch (cause) {
        if (!mountedRef.current || cronScopeGenerationRef.current !== scopeGeneration) return;
        setCronMutation((current) => ({ ...current, deleting: false, error: messageFrom(cause) }));
      }
    })();
  }, [cronMutation.deleteTarget, refreshCronJobs]);

  const instantiateBlueprint = useCallback(
    (blueprint: string, values: Record<string, string>) => {
      setCronMutation((current) => ({ ...current, instantiating: true, error: null }));
      const scopeGeneration = cronScopeGenerationRef.current;
      void (async () => {
        try {
          await window.electronAPI.oriaCore.instantiateAutomationBlueprint({
            profile: cronProfileRef.current,
            blueprint,
            values,
          });
          oriaCoreInvalidationBus.emit(['cron']);
          if (!mountedRef.current || cronScopeGenerationRef.current !== scopeGeneration) return;
          setCronMutation((current) => ({
            ...current,
            instantiating: false,
            saveCount: current.saveCount + 1,
          }));
          refreshCronJobs();
        } catch (cause) {
          if (!mountedRef.current || cronScopeGenerationRef.current !== scopeGeneration) return;
          setCronMutation((current) => ({
            ...current,
            instantiating: false,
            error: messageFrom(cause),
          }));
        }
      })();
    },
    [refreshCronJobs]
  );

  const testMcpServer = useCallback((name: string) => {
    const generation = mcpMutationGenerationRef.current;
    setMcpMutation((current) => ({
      ...current,
      tests: { ...current.tests, [name]: { testing: true, result: null, error: null } },
    }));
    void (async () => {
      try {
        const result = await window.electronAPI.oriaCore.testMcpServer({
          profile: mcpProfileRef.current,
          name,
        });
        if (!mountedRef.current || mcpMutationGenerationRef.current !== generation) return;
        setMcpMutation((current) => ({
          ...current,
          tests: { ...current.tests, [name]: { testing: false, result, error: null } },
        }));
      } catch (cause) {
        if (!mountedRef.current || mcpMutationGenerationRef.current !== generation) return;
        setMcpMutation((current) => ({
          ...current,
          tests: {
            ...current.tests,
            [name]: { testing: false, result: null, error: messageFrom(cause) },
          },
        }));
      }
    })();
  }, []);

  const toggleMcpServer = useCallback(
    (name: string, enabled: boolean) => {
      const generation = mcpMutationGenerationRef.current;
      setMcpMutation((current) => ({
        ...current,
        toggling: { ...current.toggling, [name]: true },
        error: null,
      }));
      void (async () => {
        try {
          const result = await window.electronAPI.oriaCore.setMcpServerEnabled({
            profile: mcpProfileRef.current,
            name,
            enabled,
          });
          if (result?.ok === false) throw new Error('MCP server update was rejected');
          oriaCoreInvalidationBus.emit(['mcp', 'config']);
          if (!mountedRef.current || mcpMutationGenerationRef.current !== generation) return;
          setMcpMutation((current) => ({
            ...current,
            toggling: { ...current.toggling, [name]: false },
          }));
        } catch (cause) {
          if (!mountedRef.current || mcpMutationGenerationRef.current !== generation) return;
          setMcpMutation((current) => ({
            ...current,
            toggling: { ...current.toggling, [name]: false },
            error: messageFrom(cause),
          }));
          if (currentHubRef.current === 'mcp') void loadHub('mcp');
        }
      })();
    },
    [loadHub]
  );

  const addMcpServer = useCallback<OriaCoreMcpManagement['addMcpServer']>(async (input) => {
    const api = window.electronAPI?.oriaCore;
    if (!api?.addHubMcpServer) throw new Error('Adding MCP servers is unavailable');
    await api.addHubMcpServer({ ...input, profile: mcpProfileRef.current });
    oriaCoreInvalidationBus.emit(['mcp', 'config']);
  }, []);

  const removeMcpServer = useCallback(async (name: string) => {
    const generation = mcpMutationGenerationRef.current;
    const result = await window.electronAPI?.oriaCore?.removeHubMcpServer?.({
      profile: mcpProfileRef.current,
      name,
    });
    if (!result?.ok) throw new Error('MCP server could not be removed');
    if (mountedRef.current && mcpMutationGenerationRef.current === generation) {
      setMcpMutation((current) => {
        const installs = { ...current.installs };
        delete installs[name];
        return { ...current, installs };
      });
    }
    oriaCoreInvalidationBus.emit(['mcp', 'config']);
  }, []);

  const installMcpEntry = useCallback((name: string, env: Record<string, string>) => {
    const pollGeneration = mcpMutationGenerationRef.current;
    setMcpMutation((current) => ({
      ...current,
      installs: {
        ...current.installs,
        [name]: { installing: true, status: null, result: null, error: null },
      },
    }));
    void (async () => {
      try {
        const result = await window.electronAPI.oriaCore.installHubMcpEntry({
          profile: mcpProfileRef.current,
          name,
          env,
        });
        if (!mountedRef.current || mcpMutationGenerationRef.current !== pollGeneration) {
          return;
        }
        if (!result.ok) throw new Error('MCP catalog install was not accepted by the runtime');
        if (result.background) {
          if (!result.action)
            throw new Error('MCP catalog install did not return a background action');
          let polls = 0;
          for (;;) {
            polls += 1;
            if (polls > BACKGROUND_ACTION_POLL_LIMIT) {
              setMcpMutation((current) => ({
                ...current,
                installs: {
                  ...current.installs,
                  [name]: {
                    installing: false,
                    status: current.installs[name]?.status ?? null,
                    result: null,
                    error: 'MCP catalog install status polling exceeded the limit',
                  },
                },
              }));
              return;
            }
            const status = await window.electronAPI.oriaCore.getHubActionStatus({
              profile: mcpProfileRef.current,
              name: result.action,
              lines: 200,
            });
            if (!mountedRef.current || mcpMutationGenerationRef.current !== pollGeneration) {
              return;
            }
            setMcpMutation((current) => ({
              ...current,
              installs: {
                ...current.installs,
                [name]: {
                  installing: status.running,
                  status,
                  result: null,
                  error: null,
                },
              },
            }));
            if (!status.running) {
              if (
                status.exitCode !== null &&
                status.exitCode !== undefined &&
                status.exitCode !== 0
              ) {
                throw backgroundActionError('MCP catalog install', status);
              }
              break;
            }
            await sleep(BACKGROUND_ACTION_POLL_MS);
            if (!mountedRef.current || mcpMutationGenerationRef.current !== pollGeneration) {
              return;
            }
          }
        }
        if (!mountedRef.current || mcpMutationGenerationRef.current !== pollGeneration) {
          return;
        }
        setMcpMutation((current) => ({
          ...current,
          installs: {
            ...current.installs,
            [name]: {
              installing: false,
              status: current.installs[name]?.status ?? null,
              result,
              error: null,
            },
          },
        }));
        oriaCoreInvalidationBus.emit(['mcp', 'config']);
      } catch (cause) {
        if (!mountedRef.current || mcpMutationGenerationRef.current !== pollGeneration) {
          return;
        }
        setMcpMutation((current) => ({
          ...current,
          installs: {
            ...current.installs,
            [name]: {
              installing: false,
              status: current.installs[name]?.status ?? null,
              result: null,
              error: messageFrom(cause),
            },
          },
        }));
      }
    })();
  }, []);

  const pollMcpOAuth = useCallback(async (name: string, flowId: string, generation: number) => {
    let polls = 0;
    let consecutiveFailures = 0;
    for (;;) {
      polls += 1;
      if (polls > MCP_OAUTH_POLL_LIMIT) {
        if (!mountedRef.current || mcpOAuthGenerationRef.current !== generation) return;
        setMcpMutation((current) => ({
          ...current,
          oauth: {
            ...current.oauth,
            [name]: {
              flow: current.oauth[name]?.flow ?? null,
              starting: false,
              polling: false,
              error: 'MCP OAuth status polling exceeded the limit',
            },
          },
        }));
        return;
      }
      let flow: HubMcpOAuthFlow;
      try {
        flow = await window.electronAPI.oriaCore.getMcpOAuthFlow({
          profile: mcpProfileRef.current,
          flowId,
        });
        consecutiveFailures = 0;
      } catch (cause) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= MCP_OAUTH_MAX_CONSECUTIVE_FAILURES) {
          if (!mountedRef.current || mcpOAuthGenerationRef.current !== generation) return;
          setMcpMutation((current) => ({
            ...current,
            oauth: {
              ...current.oauth,
              [name]: {
                flow: current.oauth[name]?.flow ?? null,
                starting: false,
                polling: false,
                error: messageFrom(cause),
              },
            },
          }));
          return;
        }
        await sleep(MCP_OAUTH_POLL_MS);
        if (!mountedRef.current || mcpOAuthGenerationRef.current !== generation) return;
        continue;
      }
      if (!mountedRef.current || mcpOAuthGenerationRef.current !== generation) return;
      setMcpMutation((current) => ({
        ...current,
        oauth: {
          ...current.oauth,
          [name]: { flow, starting: false, polling: true, error: null },
        },
      }));
      if (flow.status === 'approved' || flow.status === 'error') {
        setMcpMutation((current) => ({
          ...current,
          oauth: {
            ...current.oauth,
            [name]: {
              flow,
              starting: false,
              polling: false,
              error:
                flow.status === 'error' ? (flow.error ?? 'MCP OAuth authorization failed') : null,
            },
          },
        }));
        if (flow.status === 'approved') oriaCoreInvalidationBus.emit(['mcp', 'config']);
        return;
      }
      await sleep(MCP_OAUTH_POLL_MS);
      if (!mountedRef.current || mcpOAuthGenerationRef.current !== generation) return;
    }
  }, []);

  const startMcpOAuth = useCallback(
    (name: string) => {
      const existing = mcpMutation.oauth[name];
      if (
        existing?.starting ||
        existing?.polling ||
        existing?.flow?.status === 'starting' ||
        existing?.flow?.status === 'authorization_required'
      ) {
        return;
      }
      const pollGeneration = ++mcpOAuthGenerationRef.current;
      setMcpMutation((current) => ({
        ...current,
        error: null,
        oauth: {
          ...current.oauth,
          [name]: { flow: null, starting: true, polling: false, error: null },
        },
      }));
      void (async () => {
        try {
          const flow = await window.electronAPI.oriaCore.authMcpServer({
            profile: mcpProfileRef.current,
            name,
          });
          if (!mountedRef.current || mcpOAuthGenerationRef.current !== pollGeneration) return;
          if (flow.status === 'approved') {
            setMcpMutation((current) => ({
              ...current,
              oauth: {
                ...current.oauth,
                [name]: { flow, starting: false, polling: false, error: null },
              },
            }));
            oriaCoreInvalidationBus.emit(['mcp', 'config']);
            return;
          }
          if (flow.status === 'error') {
            setMcpMutation((current) => ({
              ...current,
              oauth: {
                ...current.oauth,
                [name]: {
                  flow,
                  starting: false,
                  polling: false,
                  error: flow.error ?? 'MCP OAuth failed to start',
                },
              },
            }));
            return;
          }
          if (!flow.authorizationUrl) {
            setMcpMutation((current) => ({
              ...current,
              oauth: {
                ...current.oauth,
                [name]: {
                  flow,
                  starting: false,
                  polling: false,
                  error: 'MCP OAuth did not provide an authorization URL',
                },
              },
            }));
            return;
          }
          if (window.electronAPI.openExternalUrl) {
            let opened = false;
            try {
              opened = (await window.electronAPI.openExternalUrl(flow.authorizationUrl)).ok;
            } catch {
              opened = false;
            }
            if (!mountedRef.current || mcpOAuthGenerationRef.current !== pollGeneration) return;
            if (!opened) {
              setMcpMutation((current) => ({
                ...current,
                oauth: {
                  ...current.oauth,
                  [name]: {
                    flow,
                    starting: false,
                    polling: false,
                    error: 'MCP OAuth authorization URL could not be opened',
                  },
                },
              }));
              return;
            }
          }
          setMcpMutation((current) => ({
            ...current,
            oauth: {
              ...current.oauth,
              [name]: { flow, starting: false, polling: true, error: null },
            },
          }));
          await pollMcpOAuth(name, flow.flowId, pollGeneration);
        } catch (cause) {
          if (!mountedRef.current || mcpOAuthGenerationRef.current !== pollGeneration) return;
          setMcpMutation((current) => ({
            ...current,
            oauth: {
              ...current.oauth,
              [name]: {
                flow: null,
                starting: false,
                polling: false,
                error: messageFrom(cause),
              },
            },
          }));
        }
      })();
    },
    [mcpMutation.oauth, pollMcpOAuth]
  );

  const pollMemoryOAuth = useCallback(async (provider: string, generation: number) => {
    let polls = 0;
    for (;;) {
      polls += 1;
      if (polls > MEMORY_OAUTH_POLL_LIMIT) {
        if (!mountedRef.current || memoryOAuthGenerationRef.current !== generation) return;
        setMemoryMutation((current) => ({
          ...current,
          oauth: {
            ...current.oauth,
            [provider]: {
              status: current.oauth[provider]?.status ?? null,
              starting: false,
              polling: false,
              error: 'Memory provider OAuth status polling exceeded the limit',
            },
          },
        }));
        return;
      }
      let status: HubMemoryOAuthStatus;
      try {
        status = await window.electronAPI.oriaCore.getMemoryProviderOAuthStatus({
          profile: null,
          provider,
        });
      } catch (cause) {
        if (!mountedRef.current || memoryOAuthGenerationRef.current !== generation) return;
        setMemoryMutation((current) => ({
          ...current,
          oauth: {
            ...current.oauth,
            [provider]: {
              status: current.oauth[provider]?.status ?? null,
              starting: false,
              polling: false,
              error: messageFrom(cause),
            },
          },
        }));
        return;
      }
      if (!mountedRef.current || memoryOAuthGenerationRef.current !== generation) return;
      setMemoryMutation((current) => ({
        ...current,
        oauth: {
          ...current.oauth,
          [provider]: { status, starting: false, polling: true, error: null },
        },
      }));
      if (status.state === 'connected' || status.state === 'error') {
        setMemoryMutation((current) => ({
          ...current,
          oauth: {
            ...current.oauth,
            [provider]: {
              status,
              starting: false,
              polling: false,
              error: status.state === 'error' ? status.detail : null,
            },
          },
        }));
        if (status.state === 'connected') oriaCoreInvalidationBus.emit(['memory', 'config']);
        return;
      }
      await sleep(MEMORY_OAUTH_POLL_MS);
      if (!mountedRef.current || memoryOAuthGenerationRef.current !== generation) return;
    }
  }, []);

  const startMemoryProviderOAuth = useCallback(
    (provider: string) => {
      const existing = memoryMutation.oauth[provider];
      if (existing?.starting || existing?.polling || existing?.status?.state === 'pending') {
        return;
      }
      const generation = ++memoryOAuthGenerationRef.current;
      setMemoryMutation((current) => ({
        ...current,
        error: null,
        oauth: {
          ...current.oauth,
          [provider]: { status: null, starting: true, polling: false, error: null },
        },
      }));
      void (async () => {
        try {
          const status = await window.electronAPI.oriaCore.startMemoryProviderOAuth({
            profile: null,
            provider,
          });
          if (!mountedRef.current || memoryOAuthGenerationRef.current !== generation) return;
          setMemoryMutation((current) => ({
            ...current,
            oauth: {
              ...current.oauth,
              [provider]: { status, starting: false, polling: true, error: null },
            },
          }));
          if (status.state === 'connected' || status.state === 'error') {
            setMemoryMutation((current) => ({
              ...current,
              oauth: {
                ...current.oauth,
                [provider]: {
                  status,
                  starting: false,
                  polling: false,
                  error: status.state === 'error' ? status.detail : null,
                },
              },
            }));
            if (status.state === 'connected') oriaCoreInvalidationBus.emit(['memory', 'config']);
            return;
          }
          await pollMemoryOAuth(provider, generation);
        } catch (cause) {
          if (!mountedRef.current || memoryOAuthGenerationRef.current !== generation) return;
          setMemoryMutation((current) => ({
            ...current,
            oauth: {
              ...current.oauth,
              [provider]: {
                status: null,
                starting: false,
                polling: false,
                error: messageFrom(cause),
              },
            },
          }));
        }
      })();
    },
    [memoryMutation.oauth, pollMemoryOAuth]
  );

  const refreshMemoryProviderOAuth = useCallback(
    (provider: string) => {
      const existing = memoryMutation.oauth[provider];
      if (existing?.starting || existing?.polling) return;
      setMemoryMutation((current) => ({
        ...current,
        oauth: {
          ...current.oauth,
          [provider]: {
            status: existing?.status ?? null,
            starting: false,
            polling: true,
            error: null,
          },
        },
      }));
      void (async () => {
        try {
          const status = await window.electronAPI.oriaCore.getMemoryProviderOAuthStatus({
            profile: null,
            provider,
          });
          if (!mountedRef.current) return;
          setMemoryMutation((current) => ({
            ...current,
            oauth: {
              ...current.oauth,
              [provider]: { status, starting: false, polling: false, error: null },
            },
          }));
        } catch (cause) {
          if (!mountedRef.current) return;
          setMemoryMutation((current) => ({
            ...current,
            oauth: {
              ...current.oauth,
              [provider]: {
                status: existing?.status ?? null,
                starting: false,
                polling: false,
                error: messageFrom(cause),
              },
            },
          }));
        }
      })();
    },
    [memoryMutation.oauth]
  );

  const requestMemoryReset = useCallback((target: 'all' | 'memory' | 'user') => {
    setMemoryMutation((current) => ({ ...current, resetTarget: target, error: null }));
  }, []);

  const cancelMemoryReset = useCallback(() => {
    setMemoryMutation((current) => ({ ...current, resetTarget: null }));
  }, []);

  const confirmMemoryReset = useCallback(() => {
    const target = memoryMutation.resetTarget;
    if (!target) return;
    setMemoryMutation((current) => ({
      ...current,
      resetting: true,
      resetResult: null,
      error: null,
    }));
    void (async () => {
      try {
        const resetResult = await window.electronAPI.oriaCore.resetHubMemory({
          profile: null,
          target,
        });
        if (!mountedRef.current) return;
        setMemoryMutation((current) => ({
          ...current,
          resetting: false,
          resetTarget: null,
          resetResult,
        }));
        oriaCoreInvalidationBus.emit(['memory']);
      } catch (cause) {
        if (!mountedRef.current) return;
        setMemoryMutation((current) => ({
          ...current,
          resetting: false,
          error: messageFrom(cause),
        }));
      }
    })();
  }, [memoryMutation.resetTarget]);

  const dismissMemoryResetResult = useCallback(() => {
    setMemoryMutation((current) => ({ ...current, resetResult: null }));
  }, []);

  const setCuratorPaused = useCallback(
    (paused: boolean) => {
      setCurator((current) => ({ ...current, toggling: true, error: null }));
      void (async () => {
        try {
          await window.electronAPI.oriaCore.setCuratorPaused({ profile: null, paused });
          if (!mountedRef.current) return;
          setCurator((current) => ({ ...current, toggling: false }));
          oriaCoreInvalidationBus.emit(['memory', 'config']);
          void loadCuratorStatus();
        } catch (cause) {
          if (!mountedRef.current) return;
          setCurator((current) => ({ ...current, toggling: false, error: messageFrom(cause) }));
        }
      })();
    },
    [loadCuratorStatus]
  );

  const requestRunCurator = useCallback(() => {
    setCurator((current) => ({ ...current, runConfirm: true, error: null }));
  }, []);

  const cancelRunCurator = useCallback(() => {
    setCurator((current) => ({ ...current, runConfirm: false }));
  }, []);

  const confirmRunCurator = useCallback(() => {
    if (!curator.runConfirm) return;
    const pollGeneration = backgroundActionGenerationRef.current;
    setCurator((current) => ({
      ...current,
      runConfirm: false,
      running: true,
      action: null,
      error: null,
    }));
    void (async () => {
      try {
        const action = await window.electronAPI.oriaCore.runCurator({ profile: null });
        if (!mountedRef.current || backgroundActionGenerationRef.current !== pollGeneration) {
          return;
        }
        let polls = 0;
        for (;;) {
          polls += 1;
          if (polls > BACKGROUND_ACTION_POLL_LIMIT) {
            setCurator((current) => ({
              ...current,
              running: false,
              action: current.action,
              error: 'Curator run status polling exceeded the limit',
            }));
            return;
          }
          const status = await window.electronAPI.oriaCore.getHubActionStatus({
            profile: null,
            name: action.name,
            lines: 200,
          });
          if (!mountedRef.current || backgroundActionGenerationRef.current !== pollGeneration) {
            return;
          }
          setCurator((current) => ({ ...current, running: status.running, action: status }));
          if (!status.running) {
            if (
              status.exitCode !== null &&
              status.exitCode !== undefined &&
              status.exitCode !== 0
            ) {
              throw backgroundActionError('Curator run', status);
            }
            break;
          }
          await sleep(BACKGROUND_ACTION_POLL_MS);
          if (!mountedRef.current || backgroundActionGenerationRef.current !== pollGeneration) {
            return;
          }
        }
        if (!mountedRef.current || backgroundActionGenerationRef.current !== pollGeneration) {
          return;
        }
        oriaCoreInvalidationBus.emit(['memory']);
        void loadCuratorStatus();
      } catch (cause) {
        if (!mountedRef.current || backgroundActionGenerationRef.current !== pollGeneration) {
          return;
        }
        setCurator((current) => ({ ...current, running: false, error: messageFrom(cause) }));
      }
    })();
  }, [curator.runConfirm, loadCuratorStatus]);

  const setUsageDays = useCallback(
    (days: number) => {
      if (!ORIA_CORE_USAGE_DAY_OPTIONS.includes(days) || days === usageDaysRef.current) return;
      usageDaysRef.current = days;
      setUsage((current) => ({ ...current, days }));
      if (hub === 'usage') void loadHub('usage');
    },
    [hub, loadHub]
  );

  const loadSkillHubSources = useCallback((force = false) => {
    const api = window.electronAPI?.oriaCore;
    if (!api) return;
    const generation = ++skillHubSourcesRef.current;
    if (force) skillSourcesResource.invalidate(api);
    const cached = skillSourcesResource.peek(api);
    setSkillsHub((current) => ({
      ...current,
      sources: cached ?? current.sources,
      sourcesLoading: true,
    }));
    void skillSourcesResource
      .read(api, PRELOAD_FRESH_MS)
      .then((sources) => {
        if (!mountedRef.current || skillHubSourcesRef.current !== generation) return;
        setSkillsHub((current) => ({
          ...current,
          sources,
          sourcesLoading: false,
          sourcesOffline: false,
        }));
      })
      .catch(() => {
        if (!mountedRef.current || skillHubSourcesRef.current !== generation) return;
        setSkillsHub((current) => ({ ...current, sourcesLoading: false, sourcesOffline: true }));
      });
  }, []);

  const searchSkillHub = useCallback((query: string) => {
    const trimmed = query.trim();
    const generation = ++skillHubQueryRef.current;
    setSkillsHub((current) => ({
      ...current,
      query: trimmed,
      search: current.query === trimmed ? current.search : null,
      searching: Boolean(trimmed),
      searchOffline: false,
      error: null,
    }));
    if (!trimmed) {
      setSkillsHub((current) => ({ ...current, search: null, searching: false }));
      return;
    }
    void (async () => {
      try {
        const search = await window.electronAPI.oriaCore.searchSkillsHub({
          profile: null,
          q: trimmed,
          limit: 50,
        });
        if (!mountedRef.current || skillHubQueryRef.current !== generation) return;
        setSkillsHub((current) => ({ ...current, search, searching: false }));
      } catch {
        if (!mountedRef.current || skillHubQueryRef.current !== generation) return;
        setSkillsHub((current) => ({
          ...current,
          searching: false,
          searchOffline: true,
        }));
      }
    })();
  }, []);

  const previewSkillHub = useCallback((identifier: string) => {
    const generation = ++skillHubPreviewRef.current;
    skillHubScanRef.current += 1;
    setSkillsHub((current) => ({
      ...current,
      preview: null,
      previewLoading: true,
      previewError: null,
      scan: null,
      scanError: null,
      error: null,
    }));
    void (async () => {
      try {
        const preview = await window.electronAPI.oriaCore.previewSkillHub({
          profile: null,
          identifier,
        });
        if (!mountedRef.current || skillHubPreviewRef.current !== generation) return;
        setSkillsHub((current) => ({ ...current, preview, previewLoading: false }));
      } catch (cause) {
        if (!mountedRef.current || skillHubPreviewRef.current !== generation) return;
        setSkillsHub((current) => ({
          ...current,
          previewLoading: false,
          previewError: messageFrom(cause),
        }));
      }
    })();
  }, []);

  const scanSkillHub = useCallback((identifier: string) => {
    const generation = ++skillHubScanRef.current;
    setSkillsHub((current) => ({ ...current, scanning: true, scanError: null, error: null }));
    void (async () => {
      try {
        const scan = await window.electronAPI.oriaCore.scanSkillHub({
          profile: null,
          identifier,
        });
        if (!mountedRef.current || skillHubScanRef.current !== generation) return;
        setSkillsHub((current) => ({ ...current, scan, scanning: false }));
      } catch (cause) {
        if (!mountedRef.current || skillHubScanRef.current !== generation) return;
        setSkillsHub((current) => ({
          ...current,
          scanning: false,
          scanError: messageFrom(cause),
        }));
      }
    })();
  }, []);

  const runSkillAction = useCallback(
    (key: string, spawn: () => Promise<HubSkillActionReceipt>) => {
      const pollGeneration = skillActionGenerationRef.current;
      setSkillsHub((current) => ({
        ...current,
        error: null,
        actions: { ...current.actions, [key]: { running: true, status: null, error: null } },
      }));
      void (async () => {
        try {
          const started = await spawn();
          if (!mountedRef.current || skillActionGenerationRef.current !== pollGeneration) return;
          let polls = 0;
          for (;;) {
            polls += 1;
            if (polls > SKILL_ACTION_POLL_LIMIT) {
              setSkillsHub((current) => ({
                ...current,
                actions: {
                  ...current.actions,
                  [key]: {
                    running: false,
                    status: current.actions[key]?.status ?? null,
                    error: 'Skill action status polling exceeded the limit',
                  },
                },
              }));
              return;
            }
            const status = await window.electronAPI.oriaCore.getHubActionStatus({
              profile: null,
              name: started.name,
              lines: SKILL_ACTION_LINES,
            });
            if (!mountedRef.current || skillActionGenerationRef.current !== pollGeneration) return;
            setSkillsHub((current) => ({
              ...current,
              actions: {
                ...current.actions,
                [key]: { running: status.running, status, error: null },
              },
            }));
            if (!status.running) {
              if (
                status.exitCode !== null &&
                status.exitCode !== undefined &&
                status.exitCode !== 0
              ) {
                throw backgroundActionError('Skill action', status);
              }
              break;
            }
            await sleep(SKILL_ACTION_POLL_MS);
            if (!mountedRef.current || skillActionGenerationRef.current !== pollGeneration) return;
          }
          if (!mountedRef.current || skillActionGenerationRef.current !== pollGeneration) return;
          oriaCoreInvalidationBus.emit(['skills', 'config']);
          loadSkillHubSources(true);
        } catch (cause) {
          if (!mountedRef.current || skillActionGenerationRef.current !== pollGeneration) return;
          setSkillsHub((current) => ({
            ...current,
            actions: {
              ...current.actions,
              [key]: {
                running: false,
                status: current.actions[key]?.status ?? null,
                error: messageFrom(cause),
              },
            },
          }));
        }
      })();
    },
    [loadSkillHubSources]
  );

  const installSkill = useCallback(
    (identifier: string) => {
      runSkillAction(identifier, () =>
        window.electronAPI.oriaCore.installSkillFromHub({ profile: null, identifier })
      );
    },
    [runSkillAction]
  );

  const requestSkillDelete = useCallback(
    (key: string, name: string, provenance: 'agent' | 'hub') => {
      setSkillsHub((current) => ({ ...current, pendingDelete: { key, name, provenance } }));
    },
    []
  );

  const cancelSkillDelete = useCallback(() => {
    setSkillsHub((current) => ({ ...current, pendingDelete: null }));
  }, []);

  const confirmSkillDelete = useCallback(() => {
    const pending = skillsHub.pendingDelete;
    if (!pending) return;
    setSkillsHub((current) => ({ ...current, pendingDelete: null }));
    if (pending.provenance === 'hub') {
      runSkillAction(pending.key, () =>
        window.electronAPI.oriaCore.uninstallSkillFromHub({ profile: null, name: pending.name })
      );
      return;
    }
    setSkillsHub((current) => ({
      ...current,
      toggling: { ...current.toggling, [pending.name]: true },
      error: null,
    }));
    void (async () => {
      try {
        await window.electronAPI.oriaCore.deleteLocalSkill({ profile: null, name: pending.name });
        if (!mountedRef.current) return;
        setSkillsHub((current) => ({
          ...current,
          toggling: { ...current.toggling, [pending.name]: false },
        }));
        oriaCoreInvalidationBus.emit(['skills', 'config']);
      } catch (cause) {
        if (!mountedRef.current) return;
        setSkillsHub((current) => ({
          ...current,
          toggling: { ...current.toggling, [pending.name]: false },
          error: messageFrom(cause),
        }));
        if (currentHubRef.current === 'skills') void loadHub('skills');
      }
    })();
  }, [loadHub, runSkillAction, skillsHub.pendingDelete]);

  const updateSkills = useCallback(() => {
    runSkillAction(ORIA_CORE_SKILL_UPDATE_ALL_KEY, () =>
      window.electronAPI.oriaCore.updateSkillsFromHub({ profile: null })
    );
  }, [runSkillAction]);

  const toggleSkill = useCallback(
    (name: string, enabled: boolean) => {
      setSkillsHub((current) => ({
        ...current,
        toggling: { ...current.toggling, [name]: true },
        error: null,
      }));
      void (async () => {
        try {
          await window.electronAPI.oriaCore.toggleHubSkill({ profile: null, name, enabled });
          if (!mountedRef.current) return;
          setSkillsHub((current) => ({
            ...current,
            toggling: { ...current.toggling, [name]: false },
          }));
          oriaCoreInvalidationBus.emit(['skills', 'config']);
        } catch (cause) {
          if (!mountedRef.current) return;
          setSkillsHub((current) => ({
            ...current,
            toggling: { ...current.toggling, [name]: false },
            error: messageFrom(cause),
          }));
          if (hub === 'skills') void loadHub('skills');
        }
      })();
    },
    [hub, loadHub]
  );

  const closeSkillHubPreview = useCallback(() => {
    skillHubPreviewRef.current += 1;
    skillHubScanRef.current += 1;
    setSkillsHub((current) => ({
      ...current,
      preview: null,
      previewLoading: false,
      previewError: null,
      scan: null,
      scanning: false,
      scanError: null,
    }));
  }, []);

  const enableWebhooks = useCallback(() => {
    setWebhookMutation((current) => ({
      ...current,
      enabling: true,
      enableResult: null,
      error: null,
    }));
    void (async () => {
      try {
        const enableResult = await window.electronAPI.oriaCore.enableHubWebhooks({
          profile: null,
        });
        if (!mountedRef.current) return;
        setWebhookMutation((current) => ({
          ...current,
          enabling: false,
          enableResult,
        }));
        if (hub === 'webhooks') void loadHub('webhooks');
      } catch (cause) {
        if (!mountedRef.current) return;
        setWebhookMutation((current) => ({
          ...current,
          enabling: false,
          error: messageFrom(cause),
        }));
      }
    })();
  }, [hub, loadHub]);

  const createWebhook = useCallback(
    (payload: WebhookCreatePayload) => {
      setWebhookMutation((current) => ({
        ...current,
        creating: true,
        created: null,
        error: null,
      }));
      void (async () => {
        try {
          const created = await window.electronAPI.oriaCore.createHubWebhook({
            profile: null,
            payload,
          });
          if (!mountedRef.current) return;
          setWebhookMutation((current) => ({ ...current, creating: false, created }));
          if (hub === 'webhooks') void loadHub('webhooks');
        } catch (cause) {
          if (!mountedRef.current) return;
          setWebhookMutation((current) => ({
            ...current,
            creating: false,
            error: messageFrom(cause),
          }));
        }
      })();
    },
    [hub, loadHub]
  );

  const requestWebhookDelete = useCallback((name: string) => {
    setWebhookMutation((current) => ({ ...current, deleteTarget: name, error: null }));
  }, []);

  const cancelWebhookDelete = useCallback(() => {
    setWebhookMutation((current) => ({ ...current, deleteTarget: null }));
  }, []);

  const confirmWebhookDelete = useCallback(() => {
    const target = webhookMutation.deleteTarget;
    if (!target) return;
    setWebhookMutation((current) => ({ ...current, deleting: true, error: null }));
    void (async () => {
      try {
        await window.electronAPI.oriaCore.deleteHubWebhook({ profile: null, name: target });
        if (!mountedRef.current) return;
        setWebhookMutation((current) => ({
          ...current,
          deleting: false,
          deleteTarget: null,
        }));
        if (hub === 'webhooks') void loadHub('webhooks');
      } catch (cause) {
        if (!mountedRef.current) return;
        setWebhookMutation((current) => ({
          ...current,
          deleting: false,
          error: messageFrom(cause),
        }));
      }
    })();
  }, [hub, loadHub, webhookMutation.deleteTarget]);

  const toggleWebhook = useCallback(
    (name: string, enabled: boolean) => {
      setWebhookMutation((current) => ({
        ...current,
        toggling: { ...current.toggling, [name]: true },
        error: null,
      }));
      void (async () => {
        try {
          await window.electronAPI.oriaCore.setHubWebhookEnabled({
            profile: null,
            name,
            enabled,
          });
          if (!mountedRef.current) return;
          setWebhookMutation((current) => ({
            ...current,
            toggling: { ...current.toggling, [name]: false },
          }));
          if (hub === 'webhooks') void loadHub('webhooks');
        } catch (cause) {
          if (!mountedRef.current) return;
          setWebhookMutation((current) => ({
            ...current,
            toggling: { ...current.toggling, [name]: false },
            error: messageFrom(cause),
          }));
          if (hub === 'webhooks') void loadHub('webhooks');
        }
      })();
    },
    [hub, loadHub]
  );

  const clearWebhookCreated = useCallback(() => {
    setWebhookMutation((current) => ({ ...current, created: null }));
  }, []);

  useEffect(
    () =>
      oriaCoreInvalidationBus.subscribe(['skills', 'mcp', 'cron', 'memory'], (domains) => {
        const active = currentHubRef.current;
        const api = window.electronAPI?.oriaCore;
        if (api && domains.includes('skills')) skillsResource.invalidate(api, active === 'skills');
        if (api && domains.includes('mcp') && warmMentions && active !== 'mcp') {
          // Retain this profile's last usable snapshot on transient failure.
          void readMcpCatalog(PRELOAD_FRESH_MS).catch(() => undefined);
        }
        const expired: Partial<OriaCoreHubListState> = {};
        for (const domain of domains) {
          if (domain === 'skills' || domain === 'mcp' || domain === 'cron' || domain === 'memory') {
            if (domain !== active && domain !== 'cron' && !(warmMentions && domain === 'mcp'))
              expired[domain] = null;
          }
        }
        if (Object.keys(expired).length) {
          listsRef.current = { ...listsRef.current, ...expired };
          setLists((current) => ({ ...current, ...expired }));
        }
        // Sidebar automations consume cron even when its hub is closed.
        if (domains.includes('cron')) {
          cronListGenerationRef.current += 1;
          refreshCronJobs();
        }
        if (active && domains.some((domain) => domain === active)) {
          if (active !== 'cron') void loadHub(active, active === 'mcp' ? PRELOAD_FRESH_MS : 0);
          if (active === 'memory') loadCuratorStatus();
        }
      }),
    [loadCuratorStatus, loadHub, readMcpCatalog, refreshCronJobs, warmMentions]
  );

  // Child renders must never see the previous profile's data, even before
  // the layout effect has cleared it and started the new catalog request.
  const changingMcpProfile = mcpProfileRef.current !== mcpProfile;
  return {
    open,
    hub,
    loading,
    error: changingMcpProfile && hub === 'mcp' ? null : error,
    usage,
    lists: changingMcpProfile ? { ...lists, mcp: null } : lists,
    detail,
    detailLoading,
    detailError,
    skillsHub,
    webhookMutation,
    cronMutation,
    cronProfile,
    setCronProfile,
    mcpProfile,
    mcpMutation: changingMcpProfile ? emptyMcpMutation() : mcpMutation,
    memoryMutation,
    curator,
    openHub,
    activateHub,
    refresh,
    refreshCronJobs,
    close,
    openSkillDetail,
    openCronJobDetail,
    openMemoryProviderDetail,
    openWebhookDetail,
    closeDetail,
    setUsageDays,
    toggleSkill,
    loadSkillHubSources,
    searchSkillHub,
    previewSkillHub,
    scanSkillHub,
    installSkill,
    requestSkillDelete,
    cancelSkillDelete,
    confirmSkillDelete,
    updateSkills,
    closeSkillHubPreview,
    enableWebhooks,
    createWebhook,
    requestWebhookDelete,
    cancelWebhookDelete,
    confirmWebhookDelete,
    toggleWebhook,
    clearWebhookCreated,
    loadCronFormData,
    createCronJob,
    updateCronJob,
    pauseCronJob,
    resumeCronJob,
    triggerCronJob,
    runOncePausedCronJob,
    requestCronDelete,
    cancelCronDelete,
    confirmCronDelete,
    instantiateBlueprint,
    testMcpServer,
    toggleMcpServer,
    addMcpServer,
    removeMcpServer,
    installMcpEntry,
    startMcpOAuth,
    startMemoryProviderOAuth,
    refreshMemoryProviderOAuth,
    requestMemoryReset,
    cancelMemoryReset,
    confirmMemoryReset,
    dismissMemoryResetResult,
    loadCuratorStatus,
    setCuratorPaused,
    requestRunCurator,
    cancelRunCurator,
    confirmRunCurator,
  };
}
