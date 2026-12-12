import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import { BRAND, sanitizeBrandDisplayText } from '../../../shared/brand';
import { Loader2, Search, Trash2 } from 'lucide-react';
import { tLang } from '../../../shared/i18n';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog';
import {
  SettingsActionGroup,
  SettingsRow,
  SettingsRowStack,
  SettingsStateRow,
} from '../../../shared/ui';
import Toggle from '../../../shared/ui/Toggle';
import {
  ORIA_CORE_SKILL_UPDATE_ALL_KEY,
  type OriaCoreCapabilityHubsController,
  type OriaCoreSkillHubState,
} from '../hooks/useOriaCoreCapabilityHubs';
import {
  OriaCoreHubDetailState,
  OriaCoreHubEmptyState,
  OriaCoreHubErrorState,
  OriaCoreHubLoadingState,
  HubPanelChrome,
  type HubPanelChromeCopy,
} from './HubPanelChrome';

const hubCopy = {
  en: {
    title: 'Skills Hub',
    close: 'Close Skills Hub',
    refresh: 'Refresh skills',
    loading: 'Loading skills…',
    empty: 'No skills are installed for this profile.',
    failed: 'Failed to load the skills inventory.',
    retry: 'Retry',
    installedView: 'Installed',
    hubView: 'Skill marketplace',
    viewAria: 'Skills view',
    enabled: 'Enabled',
    disabled: 'Disabled',
    usage: 'uses',
    provenanceAgent: 'Agent',
    provenanceBundled: 'Bundled',
    provenanceHub: 'Hub',
    toggleOn: 'Enable skill',
    toggleOff: 'Disable skill',
    delete: 'Delete',
    deleteGuide:
      'Built-in skills can be disabled. Agent / Oria Core-learned skills and marketplace skills can be deleted.',
    deleteAgentOrigin: 'This is an Agent / Oria Core-learned skill.',
    deleteHubOrigin: 'This skill was installed from the skill marketplace.',
    deleteWarning: 'Deleting it removes this capability from the Agent.',
    deleteUnavailable: 'Built-in app skills cannot be deleted. Disable this skill instead.',
    confirmDelete: 'Delete skill',
    uninstalling: 'Uninstalling…',
    confirmUninstall: 'Confirm',
    cancel: 'Cancel',
    searchPlaceholder: 'Search the skill hub…',
    searchAria: 'Search the skill hub',
    search: 'Search',
    searching: 'Searching…',
    searchEmpty: 'No hub skills matched your search.',
    marketplaceIntro:
      'Search, preview, and install new skills from connected marketplaces. Installed marketplace skills can be updated here.',
    marketplaceEmpty: 'Search the marketplace by capability or skill name to find more skills.',
    sources: 'Connected sources',
    sourcesOffline: 'Marketplace sources are temporarily unavailable.',
    searchOffline: 'Marketplace search is temporarily unavailable.',
    featured: 'Featured',
    updateAll: 'Update installed',
    updating: 'Updating…',
    installedBadge: 'Installed',
    preview: 'Preview',
    scan: 'Scan',
    scanning: 'Scanning…',
    back: 'Back to hub',
    files: 'Files',
    skillMd: 'SKILL.md',
    detailPath: 'Path',
    trustBuiltin: 'Built-in',
    trustTrusted: 'Trusted',
    trustCommunity: 'Community',
    noReadme: 'No SKILL.md preview available.',
    noFindings: 'No security findings.',
    scanDetails: 'Scan details',
    verdictSafe: 'Safe',
    verdictCaution: 'Caution',
    verdictBlocked: 'Blocked',
    install: 'Install',
    installing: 'Installing…',
    actionFailed: 'The skill hub action failed.',
  },
  zh: {
    title: '技能枢纽',
    close: '关闭技能枢纽',
    refresh: '刷新技能',
    loading: '正在加载技能…',
    empty: '该 Profile 暂未安装技能。',
    failed: '技能清单加载失败。',
    retry: '重试',
    installedView: '已安装',
    hubView: '技能市场',
    viewAria: '技能视图',
    enabled: '已启用',
    disabled: '已停用',
    usage: '次使用',
    provenanceAgent: 'Agent',
    provenanceBundled: '内置',
    provenanceHub: 'Hub',
    toggleOn: '启用技能',
    toggleOff: '停用技能',
    delete: '删除',
    deleteGuide: '内置技能可停用但不删除；Agent / Oria Core 学习技能与技能市场安装的技能可删除。',
    deleteAgentOrigin: '该技能属于 Agent / Oria Core 学习技能。',
    deleteHubOrigin: '该技能来自技能市场。',
    deleteWarning: '删除后 Agent 将失去这项能力。',
    deleteUnavailable: '内置技能不能删除，请改用停用开关。',
    confirmDelete: '删除技能',
    uninstalling: '正在卸载…',
    confirmUninstall: '确认',
    cancel: '取消',
    searchPlaceholder: '搜索技能 Hub…',
    searchAria: '搜索技能 Hub',
    search: '搜索',
    searching: '正在搜索…',
    searchEmpty: '没有匹配的技能。',
    marketplaceIntro:
      '这里是可下载的技能市场：搜索、预览并安装新技能，也可一键更新已安装的市场技能。',
    marketplaceEmpty: '输入能力或技能名称搜索市场，发现更多可安装技能。',
    sources: '已连接来源',
    sourcesOffline: '暂时无法连接技能市场来源。',
    searchOffline: '暂时无法搜索技能市场。',
    featured: '精选',
    updateAll: '更新已安装',
    updating: '正在更新…',
    installedBadge: '已安装',
    preview: '预览',
    scan: '扫描',
    scanning: '正在扫描…',
    back: '返回 Hub',
    files: '文件',
    skillMd: 'SKILL.md',
    detailPath: '路径',
    trustBuiltin: '内置',
    trustTrusted: '可信',
    trustCommunity: '社区',
    noReadme: '暂无 SKILL.md 预览。',
    noFindings: '无安全发现。',
    verdictSafe: '安全',
    verdictCaution: '谨慎',
    verdictBlocked: '已阻止',
    scanDetails: '扫描详情',
    install: '安装',
    installing: '正在安装…',
    actionFailed: '技能 Hub 操作失败。',
  },
} as const;

type SkillHubCopy = (typeof hubCopy)['en'] | (typeof hubCopy)['zh'];

function trustLabel(t: SkillHubCopy, level: string): string {
  switch (level) {
    case 'builtin':
      return t.trustBuiltin;
    case 'trusted':
      return t.trustTrusted;
    case 'community':
      return t.trustCommunity;
    default:
      return level;
  }
}

function ActionProgress({
  state,
  busyLabel,
  t,
  language,
}: {
  state?: OriaCoreSkillHubState['actions'][string];
  busyLabel: string;
  t: SkillHubCopy;
  language: 'zh' | 'en';
}) {
  if (!state) return null;
  if (state.error) {
    return (
      <p className="mt-1 text-[11px] text-danger" data-oria-core-skill-action-error>
        {t.actionFailed}:{' '}
        {sanitizeBrandDisplayText(formatOriaCoreComposerError(state.error, language), language)}
      </p>
    );
  }
  if (!state.running) return null;
  return (
    <p
      className="mt-1 flex items-center gap-1.5 text-[11px] text-text-400"
      data-oria-core-skill-action-progress
    >
      <Loader2 size={12} className="animate-spin" aria-hidden="true" />
      {busyLabel}
      {state.status?.lines?.length
        ? ` · ${sanitizeBrandDisplayText(state.status.lines[state.status.lines.length - 1], language)}`
        : ''}
    </p>
  );
}

export function SkillsPanel({
  controller,
  language,
  onClose,
  mode = 'dialog',
}: {
  controller: OriaCoreCapabilityHubsController;
  language: 'zh' | 'en';
  onClose(): void;
  mode?: 'dialog' | 'embedded';
}) {
  const [view, setView] = useState<'installed' | 'hub'>('installed');
  const [query, setQuery] = useState('');
  const [localizedDescriptions, setLocalizedDescriptions] = useState<Record<string, string>>({});
  const retrySkillChange = useRef<(() => void) | null>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const copy: HubPanelChromeCopy = {
    close: hubCopy[language].close,
    refresh: hubCopy[language].refresh,
    loading: hubCopy[language].loading,
    empty: hubCopy[language].empty,
    failed: hubCopy[language].failed,
    retry: hubCopy[language].retry,
  };
  const t = hubCopy[language];
  const skills = controller.lists.skills;
  const hub = controller.skillsHub;
  const scan = hub.scan;
  const scanBlocked = scan?.policy === 'block';
  const scanSafe = !scanBlocked && scan?.verdict === 'safe';
  const scanBadge = scanBlocked
    ? { label: t.verdictBlocked, color: 'bg-danger/10 text-danger' }
    : scanSafe
      ? { label: t.verdictSafe, color: 'bg-success/10 text-success' }
      : { label: t.verdictCaution, color: 'bg-warning/10 text-warning' };
  const preview = view === 'hub' ? hub.preview : null;
  const detail = controller.detail?.hub === 'skills' ? controller.detail : null;
  const pendingDelete = hub.pendingDelete;
  const updateAllAction = hub.actions[ORIA_CORE_SKILL_UPDATE_ALL_KEY];
  const installedMap = hub.sources?.installed ?? hub.search?.installed ?? {};
  const results = useMemo(
    () => (hub.query ? (hub.search?.results ?? []) : (hub.sources?.featured ?? [])),
    [hub.query, hub.search, hub.sources]
  );

  useEffect(() => {
    setLocalizedDescriptions({});
    if (language !== 'zh') return;
    const entries =
      view === 'installed'
        ? (skills ?? []).map((skill) => ({ name: skill.name, description: skill.description }))
        : [
            ...results.map((skill) => ({
              name: `market:${skill.identifier}`,
              description: skill.description,
            })),
            ...(preview
              ? [
                  {
                    name: `preview:${preview.identifier}`,
                    description: preview.description,
                  },
                ]
              : []),
          ];
    const localize = window.electronAPI?.oriaCore?.localizeSkillDescriptions;
    if (!entries.length || !localize) return;

    let cancelled = false;
    void localize({ language, entries })
      .then((translations) => {
        if (!cancelled) setLocalizedDescriptions(translations);
      })
      .catch(() => {
        if (!cancelled) setLocalizedDescriptions({});
      });
    return () => {
      cancelled = true;
    };
  }, [preview, language, results, skills, view]);

  const localizedDescription = (key: string, original: string): string =>
    sanitizeBrandDisplayText(
      language === 'zh' ? (localizedDescriptions[key] ?? original) : original,
      language
    );
  const sourceDisplay = (source: string) =>
    sanitizeBrandDisplayText(
      hub.sources?.sources.find(({ id }) => id === source)?.label ??
        (source === 'hermes-index' ? `${BRAND.engineDisplayName[language]} Index` : source),
      language
    );

  const openHubView = () => {
    setView('hub');
    if (!hub.sourcesLoading) controller.loadSkillHubSources();
  };

  const marketplaceControls =
    view === 'hub' && !detail && !preview ? (
      <SettingsActionGroup className="w-full">
        <label className="relative min-w-0 flex-1">
          <Search
            aria-hidden="true"
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-500"
          />
          <input
            type="search"
            data-oria-core-skill-hub-search-input
            aria-label={t.searchAria}
            placeholder={t.searchPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && query.trim()) controller.searchSkillHub(query);
            }}
            className="h-8 w-full rounded-md border border-border bg-control pl-8 pr-2 text-xs text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
          />
        </label>
        <button
          type="button"
          data-oria-core-skill-hub-search
          onClick={() => controller.searchSkillHub(query)}
          disabled={hub.searching || !query.trim()}
          className="inline-flex items-center gap-1.5 rounded-md bg-control px-2.5 py-1.5 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
        >
          {hub.searching ? (
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
          ) : (
            <Search size={12} aria-hidden="true" />
          )}
          {t.search}
        </button>
      </SettingsActionGroup>
    ) : null;

  return (
    <HubPanelChrome
      mode={mode}
      title={t.title}
      language={language}
      copy={copy}
      refreshing={controller.loading}
      onClose={onClose}
      onRefresh={controller.refresh}
      subtitle={view === 'installed' ? t.deleteGuide : undefined}
      tabs={
        detail || preview
          ? undefined
          : [
              { value: 'installed', label: t.installedView },
              { value: 'hub', label: t.hubView },
            ]
      }
      activeTab={view}
      onTabChange={(next) => (next === 'hub' ? openHubView() : setView('installed'))}
      marketplaceTab="hub"
      marketplaceDescription={t.marketplaceIntro}
      controls={marketplaceControls}
      headerActions={
        view === 'hub' && Object.keys(installedMap).length > 0 && !detail && !preview ? (
          <button
            type="button"
            data-oria-core-skill-update-all
            onClick={controller.updateSkills}
            disabled={updateAllAction?.running}
            className="inline-flex items-center gap-1.5 rounded-md bg-control px-2.5 py-1 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
          >
            {updateAllAction?.running ? (
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            ) : null}
            {updateAllAction?.running ? t.updating : t.updateAll}
          </button>
        ) : null
      }
      flushContent
    >
      {detail ? (
        <OriaCoreHubDetailState
          loading={controller.detailLoading}
          error={
            controller.detailError &&
            sanitizeBrandDisplayText(
              formatOriaCoreComposerError(controller.detailError, language),
              language
            )
          }
          copy={copy}
        >
          <div data-oria-core-hub-detail className="p-4">
            <button
              type="button"
              onClick={controller.closeDetail}
              className="mb-2 rounded-md bg-control px-2 py-1 text-xs text-text-200 hover:bg-control-hover"
            >
              {tLang(language, 'oriaCore.backToList')}
            </button>
            <p className="text-sm font-medium text-text-100">
              {sanitizeBrandDisplayText(detail.name, language)}
            </p>
            {detail.detail.path ? (
              <p className="mt-1 break-all text-[11px] text-text-400">
                {t.detailPath}: {detail.detail.path}
              </p>
            ) : null}
            <pre className="mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap rounded-md border border-border-subtle bg-surface-950 p-3 text-[11px] text-text-200">
              {sanitizeBrandDisplayText(detail.detail.content, language)}
            </pre>
          </div>
        </OriaCoreHubDetailState>
      ) : preview ? (
        <div data-oria-core-skill-hub-preview className="p-4">
          <button
            type="button"
            onClick={controller.closeSkillHubPreview}
            className="mb-2 rounded-md bg-control px-2 py-1 text-xs text-text-200 hover:bg-control-hover"
          >
            {t.back}
          </button>
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="text-sm font-medium text-text-100">
              {sanitizeBrandDisplayText(preview.name, language)}
            </p>
            <span className="rounded bg-control px-1.5 py-0.5 text-[10px] text-text-400">
              {trustLabel(t, preview.trustLevel)}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-text-400">
            {localizedDescription(`preview:${preview.identifier}`, preview.description)}
          </p>
          <p className="mt-0.5 text-[10px] text-text-500">
            {sourceDisplay(preview.source)} ·{' '}
            {sanitizeBrandDisplayText(preview.identifier, language)}
          </p>
          {scan ? (
            <div
              data-oria-core-skill-scan
              className="mt-2 rounded-md border border-border-subtle bg-surface-950 p-3"
            >
              <span
                className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${scanBadge.color}`}
              >
                {scanBadge.label}
              </span>
              {scan.findings.length ? (
                <details className="mt-2 text-xs text-text-400">
                  <summary className="cursor-pointer">
                    {t.scanDetails} ({scan.findings.length})
                  </summary>
                  <ul className="mt-1 space-y-1">
                    {scan.findings.map((finding, index) => (
                      <li key={index} className="break-all font-mono text-[10px] text-text-500">
                        [{finding.severity}] {finding.file}
                        {finding.line !== null ? `:${finding.line}` : ''} —{' '}
                        {sanitizeBrandDisplayText(finding.description, language)}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : (
                <p className="mt-1 text-xs text-text-400">{t.noFindings}</p>
              )}
            </div>
          ) : null}
          {hub.scanError ? (
            <p className="mt-2 text-[11px] text-danger" data-oria-core-skill-scan-error>
              {sanitizeBrandDisplayText(
                formatOriaCoreComposerError(hub.scanError, language),
                language
              )}
            </p>
          ) : null}
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => controller.scanSkillHub(preview!.identifier)}
              disabled={hub.scanning}
              className="inline-flex items-center gap-1.5 rounded-md bg-control px-2.5 py-1.5 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
            >
              {hub.scanning ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : null}
              {hub.scanning ? t.scanning : t.scan}
            </button>
            <button
              type="button"
              data-oria-core-skill-install
              onClick={() => controller.installSkill(preview!.identifier)}
              disabled={
                Boolean(installedMap[preview.identifier]) ||
                Boolean(hub.actions[preview.identifier]?.running)
              }
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-xs text-accent-fg hover:bg-accent-hover disabled:opacity-50"
            >
              {installedMap[preview.identifier]
                ? t.installedBadge
                : hub.actions[preview.identifier]?.running
                  ? t.installing
                  : t.install}
            </button>
          </div>
          <ActionProgress
            state={hub.actions[preview.identifier]}
            busyLabel={t.installing}
            t={t}
            language={language}
          />
          <pre className="mt-3 max-h-80 overflow-y-auto whitespace-pre-wrap rounded-md border border-border-subtle bg-surface-950 p-3 text-[11px] text-text-200">
            {sanitizeBrandDisplayText(preview.skillMd || t.noReadme, language)}
          </pre>
          {preview.files.length ? (
            <p className="mt-2 text-[10px] text-text-500">
              {t.files}: {preview.files.join(', ')}
            </p>
          ) : null}
        </div>
      ) : controller.loading && !skills ? (
        <OriaCoreHubLoadingState copy={copy} />
      ) : controller.error && !skills ? (
        <OriaCoreHubErrorState
          copy={copy}
          error={sanitizeBrandDisplayText(
            formatOriaCoreComposerError(controller.error, language),
            language
          )}
          onRetry={controller.refresh}
        />
      ) : (
        <>
          {view === 'hub' && updateAllAction ? (
            <ActionProgress
              state={updateAllAction}
              busyLabel={t.updating}
              t={t}
              language={language}
            />
          ) : null}
          {hub.error ? (
            <div data-oria-core-skill-hub-error>
              <OriaCoreHubErrorState
                copy={{ ...copy, failed: t.actionFailed }}
                error={sanitizeBrandDisplayText(
                  /network|timeout|offline|ECONN/i.test(hub.error)
                    ? language === 'zh'
                      ? '请检查网络连接后重试。'
                      : 'Check your connection and try again.'
                    : language === 'zh'
                      ? '暂时无法更新技能，请重试。'
                      : 'The skill could not be updated. Try again.',
                  language
                )}
                onRetry={() => {
                  if (retrySkillChange.current) retrySkillChange.current();
                  else if (view === 'installed') controller.refresh();
                  else if (hub.query) controller.searchSkillHub(hub.query);
                  else controller.loadSkillHubSources(true);
                }}
              />
            </div>
          ) : null}
          {view === 'installed' ? (
            !skills?.length ? (
              <OriaCoreHubEmptyState copy={copy} />
            ) : (
              <div data-oria-core-hub-list data-oria-core-skill-installed-stack>
                <SettingsRowStack>
                  {skills.map((skill) => {
                    const action = hub.actions[skill.name];
                    const toggling = Boolean(hub.toggling[skill.name]);
                    const deletable = skill.provenance !== 'bundled';
                    const deleteProvenance = skill.provenance === 'agent' ? 'agent' : 'hub';
                    const provenance =
                      skill.provenance === 'bundled'
                        ? t.provenanceBundled
                        : skill.provenance === 'hub'
                          ? t.provenanceHub
                          : t.provenanceAgent;
                    return (
                      <SettingsRow
                        key={skill.name}
                        title={
                          <button
                            type="button"
                            onClick={() => controller.openSkillDetail(skill.name)}
                            className="text-left"
                          >
                            {sanitizeBrandDisplayText(skill.name, language)}
                          </button>
                        }
                        description={
                          <span className="block">
                            <span className="line-clamp-2 block">
                              {localizedDescription(skill.name, skill.description)}
                            </span>
                            <span className="mt-0.5 block text-xs text-text-500">
                              {provenance}
                              {skill.category
                                ? ` · ${sanitizeBrandDisplayText(skill.category, language)}`
                                : ''}
                              {skill.usage > 0 ? ` · ${skill.usage} ${t.usage}` : ''}
                            </span>
                          </span>
                        }
                      >
                        <SettingsActionGroup className="justify-end">
                          <button
                            type="button"
                            data-oria-core-skill-delete
                            data-skill-provenance={skill.provenance}
                            aria-label={`${t.delete} ${sanitizeBrandDisplayText(skill.name, language)}`}
                            title={deletable ? t.delete : t.deleteUnavailable}
                            onClick={(event) => {
                              if (!deletable) return;
                              if (event?.currentTarget)
                                deleteTriggerRef.current = event.currentTarget;
                              controller.requestSkillDelete(
                                skill.name,
                                skill.name,
                                deleteProvenance
                              );
                            }}
                            disabled={!deletable || Boolean(action?.running) || toggling}
                            className="rounded p-1.5 text-text-500 transition-colors hover:bg-danger/10 hover:text-danger disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {action?.running ? (
                              <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                            ) : (
                              <Trash2 size={13} aria-hidden="true" />
                            )}
                          </button>
                          <Toggle
                            checked={skill.enabled}
                            disabled={toggling}
                            aria-label={skill.enabled ? t.toggleOff : t.toggleOn}
                            onChange={(next) => {
                              const toggle = () => controller.toggleSkill(skill.name, next);
                              retrySkillChange.current = toggle;
                              toggle();
                            }}
                          />
                          <ActionProgress
                            state={action}
                            busyLabel={action?.running ? t.uninstalling : ''}
                            t={t}
                            language={language}
                          />
                        </SettingsActionGroup>
                      </SettingsRow>
                    );
                  })}
                </SettingsRowStack>
              </div>
            )
          ) : (
            <>
              {hub.previewError ? (
                <div data-oria-core-skill-preview-error>
                  <SettingsStateRow
                    state="error"
                    title={sanitizeBrandDisplayText(
                      formatOriaCoreComposerError(hub.previewError, language),
                      language
                    )}
                  />
                </div>
              ) : null}
              {hub.sourcesOffline || hub.searchOffline ? (
                <div className="flex items-center gap-2 text-xs text-text-400">
                  <span role="status">
                    {hub.searchOffline ? t.searchOffline : t.sourcesOffline}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      hub.searchOffline
                        ? controller.searchSkillHub(hub.query)
                        : controller.loadSkillHubSources(true)
                    }
                    disabled={hub.sourcesLoading || hub.searching}
                    className="rounded px-2 py-1 hover:bg-control-hover"
                  >
                    {t.retry}
                  </button>
                </div>
              ) : null}
              {hub.sources ? (
                <SettingsRow
                  size="compact"
                  title={t.sources}
                  description={
                    <span className="flex flex-wrap gap-1.5 pt-1">
                      {hub.sources.sources.map((source) => (
                        <span
                          key={source.id}
                          data-oria-core-skill-source={source.id}
                          className={`rounded px-1.5 py-0.5 text-[10px] ${
                            source.available === false || source.rateLimited
                              ? 'bg-warning/10 text-warning'
                              : 'bg-control text-text-400'
                          }`}
                        >
                          {sanitizeBrandDisplayText(source.label, language)}
                        </span>
                      ))}
                    </span>
                  }
                >
                  {null}
                </SettingsRow>
              ) : hub.sourcesLoading ? (
                <OriaCoreHubLoadingState copy={copy} />
              ) : null}
              {hub.searching ? (
                <div data-oria-core-skill-hub-searching>
                  <SettingsStateRow state="loading" title={t.searching} />
                </div>
              ) : results.length ? (
                <div data-oria-core-skill-hub-results>
                  <SettingsRowStack>
                    {results.map((skill) => {
                      const action = hub.actions[skill.identifier];
                      const installed = Boolean(installedMap[skill.identifier]);
                      const installedName = installedMap[skill.identifier]?.name ?? null;
                      return (
                        <SettingsRow
                          key={skill.identifier}
                          title={sanitizeBrandDisplayText(skill.name, language)}
                          description={
                            <span className="block">
                              <span className="line-clamp-2 block">
                                {localizedDescription(
                                  `market:${skill.identifier}`,
                                  skill.description
                                )}
                              </span>
                              <span className="mt-0.5 block text-xs text-text-500">
                                {trustLabel(t, skill.trustLevel)} · {sourceDisplay(skill.source)} ·{' '}
                                {sanitizeBrandDisplayText(skill.identifier, language)}
                              </span>
                            </span>
                          }
                        >
                          <SettingsActionGroup className="justify-end">
                            {installed ? (
                              <span className="text-xs text-text-400">{t.installedBadge}</span>
                            ) : null}
                            <button
                              type="button"
                              data-oria-core-skill-preview
                              onClick={() => controller.previewSkillHub(skill.identifier)}
                              className="rounded bg-control px-2 py-1 text-xs text-text-300 hover:bg-control-hover"
                            >
                              {t.preview}
                            </button>
                            {installed ? (
                              <button
                                type="button"
                                data-oria-core-skill-delete
                                data-skill-provenance="hub"
                                onClick={(event) => {
                                  if (event?.currentTarget) {
                                    deleteTriggerRef.current = event.currentTarget;
                                  }
                                  controller.requestSkillDelete(
                                    skill.identifier,
                                    installedName ?? skill.name,
                                    'hub'
                                  );
                                }}
                                disabled={action?.running}
                                className="rounded bg-control px-2 py-1 text-xs text-text-300 hover:bg-danger/10 hover:text-danger disabled:opacity-50"
                              >
                                {t.delete}
                              </button>
                            ) : (
                              <button
                                type="button"
                                data-oria-core-skill-install
                                onClick={() => controller.installSkill(skill.identifier)}
                                disabled={action?.running}
                                className="rounded bg-accent px-2 py-1 text-xs text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                              >
                                {action?.running ? t.installing : t.install}
                              </button>
                            )}
                            <ActionProgress
                              state={action}
                              busyLabel={
                                action?.running ? (installed ? t.uninstalling : t.installing) : ''
                              }
                              t={t}
                              language={language}
                            />
                          </SettingsActionGroup>
                        </SettingsRow>
                      );
                    })}
                  </SettingsRowStack>
                </div>
              ) : hub.query ? (
                hub.searchOffline ? null : (
                  <SettingsStateRow state="empty" title={t.searchEmpty} />
                )
              ) : hub.sources ? (
                <SettingsStateRow state="empty" title={t.marketplaceEmpty} />
              ) : null}
            </>
          )}
          {pendingDelete ? (
            <ConfirmDialog
              message={`${
                pendingDelete.provenance === 'agent' ? t.deleteAgentOrigin : t.deleteHubOrigin
              } ${t.deleteWarning}`}
              confirmLabel={t.confirmDelete}
              cancelLabel={t.cancel}
              onCancel={() => {
                controller.cancelSkillDelete();
                requestAnimationFrame(() => deleteTriggerRef.current?.focus());
              }}
              onConfirm={() => {
                retrySkillChange.current = () =>
                  controller.requestSkillDelete(
                    pendingDelete.key,
                    pendingDelete.name,
                    pendingDelete.provenance
                  );
                controller.confirmSkillDelete();
              }}
            />
          ) : null}
        </>
      )}
    </HubPanelChrome>
  );
}
