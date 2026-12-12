import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Copy } from 'lucide-react';
import { sanitizeBrandDisplayText } from '../../../shared/brand';
import {
  classifyDiscoveredModel,
  visibleProviderModels,
} from '../../../shared/lib/modelDiscoveryFilter';
import {
  defaultRoutingSelection,
  isModelCompatibleWithCliEngine,
  localCliEngines,
  auxiliaryTasksByRoutingSlot,
  parseApiRoutingTarget,
  routingSlots,
} from '../../../shared/lib/oria-core/routingTarget';
import { Button, Select, SettingsCard, SettingsSection } from '../../../shared/ui';
import { SettingsDisclosureCard } from '../../../shared/ui/SettingsPage';
import type {
  CliAgentBinaryStatus,
  CliAgentBotApi,
  CliAgentEngine,
  CliRoutingEngine,
  CliRoutingModel,
  CliRoutingPolicy,
  CliRoutingSlot,
} from '../../../types/electron-api-features';

const localEngines = {
  'codex-cli': { label: 'OpenAI CLI', install: 'npm install -g @openai/codex' },
  'claude-code': {
    label: 'Claude Code',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
  },
  'antigravity-cli': {
    label: 'Antigravity CLI',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
  },
  'grok-cli': { label: 'Grok Build', install: 'curl -fsSL https://x.ai/cli/install.sh | bash' },
} satisfies Record<CliAgentEngine, { label: string; install: string }>;

const copy = {
  zh: {
    engines: '本机执行引擎',
    scan: '重新扫描',
    scanning: '正在扫描…',
    ready: '就绪',
    test: '测试',
    testing: '测试中…',
    passed: '版本探测通过',
    failed: '版本探测失败',
    more: (count: number) => `更多可用本机引擎（${count}）`,
    copy: (engine: string) => `复制 ${engine} 安装命令`,
    copied: '已复制',
    copyFailed: '无法复制，请手动选择命令。',
    routes: '任务路由',
    engine: '执行引擎',
    model: '模型选择',
    core: 'Oria 核心（默认）',
    followPrimary: '跟随主对话模型（默认）',
    followLocal: '跟随本机配置（默认）',
    pool: 'Oria 模型池',
    architecture: '深度推理与架构',
    frontend: '审美交互与视觉',
    coding: '主力编码与执行',
    docs: '长文写作与调研',
    fast_utility: '极速轻量后台',
    reset: '恢复默认',
    fallback: '外部 CLI 不可用或异常时，将自动静默回退至 Oria 核心完成任务。',
    unavailableEngine: (engine: string) => `已保存的 ${engine} 当前不可用`,
    unavailableModel: '已保存的模型当前不可用',
    loadError: '无法读取任务路由。',
    saveError: '无法保存任务路由。',
    scanError: '无法扫描本机执行引擎。',
    modelsError: '无法读取模型池。',
    syncError: '路由已保存，但辅助模型同步未完成。',
    retrySync: '重试同步',
  },
  en: {
    engines: 'Local Execution Engines',
    scan: 'Rescan',
    scanning: 'Scanning…',
    ready: 'Ready',
    test: 'Test',
    testing: 'Testing…',
    passed: 'Version check passed',
    failed: 'Version check failed',
    more: (count: number) => `More available local engines (${count})`,
    copy: (engine: string) => `Copy ${engine} install command`,
    copied: 'Copied',
    copyFailed: 'Could not copy. Select the command to copy it manually.',
    routes: 'Task Routing',
    engine: 'Engine',
    model: 'Model',
    core: 'Oria Core (default)',
    followPrimary: 'Follow primary chat model (default)',
    followLocal: 'Follow local configuration (default)',
    pool: 'Oria model pool',
    architecture: 'Deep reasoning & architecture',
    frontend: 'Design, UI & vision',
    coding: 'Everyday coding & execution',
    docs: 'Writing, docs & research',
    fast_utility: 'Fast background utility',
    reset: 'Reset defaults',
    fallback:
      'When an external CLI is unavailable or fails, Oria automatically falls back to Oria Core.',
    unavailableEngine: (engine: string) => `Saved engine ${engine} is unavailable`,
    unavailableModel: 'Saved model is unavailable',
    loadError: 'Could not load task routing.',
    saveError: 'Could not save task routing.',
    scanError: 'Could not scan local execution engines.',
    modelsError: 'Could not load the model pool.',
    syncError: 'Routing was saved, but auxiliary model sync is incomplete.',
    retrySync: 'Retry sync',
  },
};

type Language = keyof typeof copy;
type Labels = (typeof copy)['en'];
type ModelCatalog = Awaited<ReturnType<ElectronAPI['oriaCore']['listModelOptions']>>;
type ModelOption = { value: CliRoutingModel; provider: string; label: string };

// Navigation can remount the section while a write is being committed.
let policyWrites = Promise.resolve();

function modelOptions(catalog: ModelCatalog, language: Language): ModelOption[] {
  const options = new Map<CliRoutingModel, ModelOption>();
  for (const provider of catalog.providers) {
    if (!provider.configured || !/^[^/\s]+$/u.test(provider.slug)) continue;
    for (const model of visibleProviderModels(provider)) {
      // Curation can explicitly enable specialized models for their own settings.
      if (classifyDiscoveredModel(model.model).category === 'non-chat') continue;
      const value = `api:${provider.slug}/${model.model}` as const;
      if (!parseApiRoutingTarget(value)) continue;
      options.set(value, {
        value,
        provider: provider.slug,
        label: sanitizeBrandDisplayText(
          `${provider.name} · ${model.name || model.model}`,
          language
        ),
      });
    }
  }
  return [...options.values()];
}

function EngineCard({
  info,
  labels,
  api,
}: {
  info: CliAgentBinaryStatus;
  labels: Labels;
  api: CliAgentBotApi;
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; version?: string }>();
  const { label } = localEngines[info.engine];
  async function test() {
    setTesting(true);
    setResult(undefined);
    try {
      setResult(await api.testEngine({ engine: info.engine }));
    } catch {
      setResult({ ok: false });
    } finally {
      setTesting(false);
    }
  }
  return (
    <SettingsCard
      data-cli-engine={info.engine}
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
    >
      <div className="min-w-0">
        <h3 className="text-sm font-medium">{label}</h3>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-text-400">
          {result?.ok !== false && (
            <span className="inline-flex items-center gap-1.5 text-success">
              <span aria-hidden className="size-1.5 rounded-full bg-success" />
              {labels.ready}
            </span>
          )}
          <span className="break-all">{result?.version ?? info.version}</span>
        </p>
      </div>
      <div className="flex items-center gap-2">
        {result && (
          <span
            role="status"
            className={result.ok ? 'text-xs text-success' : 'text-xs text-danger'}
          >
            {result.ok ? labels.passed : labels.failed}
          </span>
        )}
        <Button
          size="sm"
          variant="secondary"
          aria-label={`${labels.test} ${label}`}
          disabled={testing}
          onClick={() => void test()}
        >
          {testing ? labels.testing : labels.test}
        </Button>
      </div>
    </SettingsCard>
  );
}

function EngineInstall({ engine, labels }: { engine: CliAgentEngine; labels: Labels }) {
  const { label, install } = localEngines[engine];
  const [status, setStatus] = useState<'copied' | 'copyFailed'>();
  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(install);
      setStatus('copied');
    } catch {
      setStatus('copyFailed');
    }
  }
  return (
    <div className="min-w-0 py-2">
      <h3 className="text-sm font-medium">{label}</h3>
      <div className="mt-1 flex min-w-0 items-center gap-2">
        <code className="min-w-0 overflow-x-auto whitespace-nowrap text-xs text-text-400 select-all">
          {install}
        </code>
        <Button
          size="sm"
          variant="ghost"
          aria-label={labels.copy(label)}
          onClick={() => void copyCommand()}
        >
          <Copy aria-hidden className="size-4" />
        </Button>
      </div>
      {status && (
        <p role="status" className="text-xs text-text-400">
          {labels[status]}
        </p>
      )}
    </div>
  );
}

export function EnginesRoutingSettingsSection({
  language,
  profile,
  view,
}: {
  language: Language;
  profile: string | null;
  view: 'engines' | 'routing' | 'engines-routing';
}) {
  const api = window.electronAPI?.cliAgentBot;
  const modelApi = window.electronAPI?.oriaCore;
  const labels = copy[language];
  const showEngines = view !== 'routing';
  const showRouting = view !== 'engines';
  const [policy, setPolicy] = useState<CliRoutingPolicy>();
  const [statuses, setStatuses] = useState<CliAgentBinaryStatus[]>();
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [pendingScan, setPendingScan] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [scanFailed, setScanFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [modelsFailed, setModelsFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const failedSync = useRef<CliRoutingSlot[]>([]);
  const scanId = useRef(0);

  const scan = useCallback(async () => {
    if (!api?.detect) return;
    const id = ++scanId.current;
    setPendingScan(true);
    setScanFailed(false);
    try {
      const results = await api.detect();
      if (id === scanId.current) setStatuses(results);
    } catch {
      if (id === scanId.current) setScanFailed(true);
    } finally {
      if (id === scanId.current) setPendingScan(false);
    }
  }, [api]);

  useEffect(() => {
    void scan();
    return () => {
      scanId.current += 1;
    };
  }, [scan, view]);

  useEffect(() => {
    if (!showRouting || !api) return;
    let current = true;
    setLoadFailed(false);
    void policyWrites
      .then(() => api.getRoutingPolicy())
      .then(
        (value) => {
          if (current) setPolicy(value);
        },
        () => {
          if (current) setLoadFailed(true);
        }
      );
    return () => {
      current = false;
    };
  }, [api, showRouting]);

  useEffect(() => {
    if (!showRouting || !modelApi?.listModelOptions) return;
    let current = true;
    setCatalog(undefined);
    setModelsFailed(false);
    const loadModels = async () => {
      const explicit = await modelApi.listModelOptions({ profile, explicitOnly: true });
      if (!current) return;
      const next = modelOptions(explicit, language).length
        ? explicit
        : await modelApi.listModelOptions({ profile, explicitOnly: false });
      if (current) setCatalog(next);
    };
    void loadModels().catch(() => {
      if (current) setModelsFailed(true);
    });
    return () => {
      current = false;
    };
  }, [modelApi, language, profile, showRouting]);

  async function syncAuxiliaryModels(saved: CliRoutingPolicy, slots: readonly CliRoutingSlot[]) {
    const failures: CliRoutingSlot[] = [];
    const saveModel = modelApi?.saveAuxiliaryModel ?? modelApi?.setAuxiliaryModel;
    if (!saveModel) return;
    for (const slot of new Set(slots)) {
      const { engine, model } = saved.slots[slot];
      const route = engine === 'oria-core' ? parseApiRoutingTarget(model) : undefined;
      for (const task of auxiliaryTasksByRoutingSlot[slot] ?? []) {
        try {
          // Each call merges Oria Core config. Wait before changing the next task.
          await saveModel({
            profile,
            task,
            provider: route?.provider ?? null,
            model: route?.model ?? null,
          });
        } catch {
          failures.push(slot);
        }
      }
    }
    failedSync.current = failures;
    setSyncFailed(failures.length > 0);
  }

  function update(
    patch: (current: CliRoutingPolicy['slots']) => CliRoutingPolicy['slots'],
    changed: readonly CliRoutingSlot[]
  ) {
    if (!api) return;
    setSaving(true);
    const write = policyWrites.then(async () => {
      try {
        const current = await api.getRoutingPolicy();
        const saved = await api.saveRoutingPolicy({ ...current, slots: patch(current.slots) });
        setPolicy(saved);
        setSaveFailed(false);
        await syncAuxiliaryModels(saved, [...failedSync.current, ...changed]);
      } catch {
        setSaveFailed(true);
      } finally {
        setSaving(false);
      }
    });
    policyWrites = write;
  }

  function retrySync() {
    if (!api) return;
    setSaving(true);
    policyWrites = policyWrites.then(async () => {
      try {
        await syncAuxiliaryModels(await api.getRoutingPolicy(), failedSync.current);
      } catch {
        setSyncFailed(true);
      } finally {
        setSaving(false);
      }
    });
  }

  const installed = localCliEngines.flatMap(
    (engine) =>
      statuses?.filter((item) => item.engine === engine && item.available).slice(0, 1) ?? []
  );
  const missing = statuses
    ? localCliEngines.filter((engine) => !installed.some((item) => item.engine === engine))
    : [];
  const models = catalog ? modelOptions(catalog, language) : [];
  const modified =
    policy &&
    routingSlots.some((slot) => {
      const { engine, model } = policy.slots[slot];
      return engine !== 'oria-core' || model !== 'default';
    });

  return (
    <div
      data-settings-view="engines-routing"
      className="flex min-w-0 flex-col gap-[var(--settings-section-gap)]"
    >
      {showEngines && (
        <SettingsSection
          data-settings-view="engines"
          title={labels.engines}
          actions={
            <Button
              size="sm"
              variant="secondary"
              disabled={pendingScan}
              onClick={() => void scan()}
            >
              {pendingScan ? labels.scanning : labels.scan}
            </Button>
          }
        >
          {scanFailed && (
            <p role="alert" className="text-sm text-danger">
              {labels.scanError}
            </p>
          )}
          {api &&
            installed.map((info) => (
              <EngineCard
                key={`${info.engine}:${info.path}:${info.version}`}
                info={info}
                labels={labels}
                api={api}
              />
            ))}
          {missing.length > 0 && (
            <SettingsDisclosureCard heading={labels.more(missing.length)}>
              {missing.map((engine) => (
                <EngineInstall key={engine} engine={engine} labels={labels} />
              ))}
            </SettingsDisclosureCard>
          )}
        </SettingsSection>
      )}
      {showRouting && (
        <SettingsSection
          data-settings-view="routing"
          title={labels.routes}
          actions={
            modified && (
              <Button
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() =>
                  update(
                    (current) => ({
                      ...current,
                      architecture: { ...defaultRoutingSelection },
                      frontend: { ...defaultRoutingSelection },
                      coding: { ...defaultRoutingSelection },
                      docs: { ...defaultRoutingSelection },
                      fast_utility: { ...defaultRoutingSelection },
                    }),
                    routingSlots
                  )
                }
              >
                {labels.reset}
              </Button>
            )
          }
        >
          {loadFailed && (
            <p role="alert" className="text-sm text-danger">
              {labels.loadError}
            </p>
          )}
          {saveFailed && (
            <p role="alert" className="text-sm text-danger">
              {labels.saveError}
            </p>
          )}
          {modelsFailed && (
            <p role="alert" className="text-sm text-danger">
              {labels.modelsError}
            </p>
          )}
          {scanFailed && !showEngines && (
            <p role="alert" className="text-sm text-danger">
              {labels.scanError}
            </p>
          )}
          {policy && (
            <SettingsCard>
              <table className="w-full table-fixed border-collapse text-start text-sm">
                <thead className="text-xs text-text-400">
                  <tr className="border-b border-border-subtle">
                    <th scope="col" className="px-3 py-2.5 text-start font-medium">
                      {labels.engine}
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-start font-medium">
                      {labels.model}
                    </th>
                  </tr>
                </thead>
                {routingSlots.map((slot) => {
                  const { engine, model } = policy.slots[slot];
                  const engineMissing =
                    engine !== 'oria-core' && !installed.some((item) => item.engine === engine);
                  const pool = models.filter((item) =>
                    isModelCompatibleWithCliEngine(engine, item.provider)
                  );
                  const modelMissing =
                    model !== 'default' && !pool.some((item) => item.value === model);
                  const follow = engine === 'oria-core' ? labels.followPrimary : labels.followLocal;
                  return (
                    <tbody key={slot} className="border-b border-border-subtle last:border-b-0">
                      <tr>
                        <th colSpan={2} className="px-3 pt-3 text-start font-medium">
                          {labels[slot]}
                        </th>
                      </tr>
                      <tr>
                        <td className="px-3 pb-3 pt-1.5 align-top">
                          <Select
                            aria-label={`${labels[slot]} ${labels.engine}`}
                            value={engineMissing ? '' : engine}
                            disabled={saving}
                            placeholder={
                              engineMissing
                                ? labels.unavailableEngine(localEngines[engine].label)
                                : ''
                            }
                            options={[
                              { value: 'oria-core', label: labels.core },
                              ...installed.map(({ engine }) => ({
                                value: engine,
                                label: localEngines[engine].label,
                              })),
                            ]}
                            onChange={(value) => {
                              const next = value as CliRoutingEngine;
                              update(
                                (current) => {
                                  const selected = current[slot].model;
                                  const provider = parseApiRoutingTarget(selected)?.provider;
                                  return {
                                    ...current,
                                    [slot]: {
                                      engine: next,
                                      model:
                                        provider && isModelCompatibleWithCliEngine(next, provider)
                                          ? selected
                                          : 'default',
                                    },
                                  };
                                },
                                [slot]
                              );
                            }}
                          />
                        </td>
                        <td className="px-3 pb-3 pt-1.5 align-top">
                          <div className="relative w-full">
                            <select
                              aria-label={`${labels[slot]} ${labels.model}`}
                              className="h-9 w-full appearance-none rounded-md border border-border bg-control px-3 pr-8 text-sm text-text-primary shadow-control transition-colors hover:bg-control-hover focus:outline-none focus:ring-1 focus:ring-accent/15 disabled:cursor-not-allowed disabled:opacity-50"
                              value={modelMissing ? '' : model}
                              disabled={saving || engineMissing}
                              onChange={(event) => {
                                const next = event.currentTarget.value as CliRoutingModel;
                                update(
                                  (current) => ({
                                    ...current,
                                    [slot]: { engine: current[slot].engine, model: next },
                                  }),
                                  [slot]
                                );
                              }}
                            >
                              <optgroup label={follow}>
                                {modelMissing && (
                                  <option value="" disabled>
                                    {labels.unavailableModel}
                                  </option>
                                )}
                                <option value="default">{follow}</option>
                              </optgroup>
                              <optgroup label={labels.pool}>
                                {pool.map((item) => (
                                  <option key={item.value} value={item.value}>
                                    {item.label}
                                  </option>
                                ))}
                              </optgroup>
                            </select>
                            <ChevronDown
                              aria-hidden="true"
                              className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-text-500"
                            />
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  );
                })}
              </table>
            </SettingsCard>
          )}
          <p className="text-xs text-text-400">{labels.fallback}</p>
          {syncFailed && (
            <div className="flex flex-wrap items-center gap-2">
              <span role="alert" className="text-xs text-danger">
                {labels.syncError}
              </span>
              <Button size="sm" variant="ghost" disabled={saving} onClick={retrySync}>
                {labels.retrySync}
              </Button>
            </div>
          )}
        </SettingsSection>
      )}
    </div>
  );
}
