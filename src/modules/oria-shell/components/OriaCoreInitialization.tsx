import { isTransientBridgeFailure, readBridgeStatus } from '../../../shared/lib/bridgeRead';
import { useOriaRecoveryTranslation } from '../../../features/oria-engine-recovery';
import { isValidElement, useCallback, useEffect, useState, type ReactNode } from 'react';
import { Bot, Code2 } from 'lucide-react';
import { activateBundledSuperpowers } from '../../../shared/lib/capabilityLifecycle';
import Button from '../../../shared/ui/Button';
import { OriaEmblem } from '../../../shared/ui/OriaLogo';
import { onboardingCompletionPendingKey, useAppStore } from '../../../stores/useAppStore';
import {
  beginOriaCoreImportRun,
  dismissOriaCoreImportResult,
  importFailureErrorKey,
  recordOriaCoreImportCancelled,
  recordOriaCoreImportFailure,
  recordOriaCoreImportSuccess,
  useOriaCoreImportProgressSubscription,
  useOriaCoreImportResult,
} from '../model/oriaCoreImportResultStore';
import { ImportResultPanel } from './ImportResultPanel';
import { AppBootSplash, AppBootSplashFallback } from './AppBootSplash';
import type {
  OriaCoreInitializationStatus,
  OriaCoreImportDiagnostic,
} from '../../../../electron/shared/oria-initialization';

import type {
  WorkspaceMigrationSource,
  WorkspaceMigrationSourceId,
  WorkspaceMigrationCategory,
  WorkspaceMigrationImportResult,
} from '../../../types/electron-api-features';

/** Language-neutral technical line: `stage · reason · entry`; never a path or message. */
function formatImportDiagnostic(diagnostic?: OriaCoreImportDiagnostic): string | undefined {
  if (!diagnostic) return undefined;
  const parts = [diagnostic.stage, diagnostic.reason];
  if (diagnostic.entry) parts.push(diagnostic.entry);
  if (diagnostic.errno) parts.push(diagnostic.errno);
  if (diagnostic.helperExit)
    parts.push(
      diagnostic.helperExit.code !== null
        ? `exit=${diagnostic.helperExit.code}`
        : `signal=${diagnostic.helperExit.signal ?? 'unknown'}`
    );
  return parts.join(' · ');
}

const choiceCardClass =
  'rounded-xl border border-border-default bg-[var(--oria-surface-card)] p-4 text-left';
const actionButtonClass =
  'rounded-lg border border-border-default px-3 py-2 text-sm transition-colors hover:border-border-strong disabled:opacity-60';

/** Step 2: persist the default landing surface chosen during first-run setup. */
function LandingChoice({ language, onChosen }: { language?: string; onChosen(): void }) {
  const storedLanguage = useAppStore((s) => s.settings.language);
  const selected = useAppStore((s) => s.settings.defaultLandingMode) ?? 'workbench';
  const updateSettings = useAppStore((s) => s.updateSettings);
  const zh = (language ?? storedLanguage) === 'zh';
  const options = [
    {
      mode: 'workbench' as const,
      icon: Code2,
      title: zh ? '工作台 (Workbench)' : 'Workbench',
      desc: zh ? '代码、文件、Diff、终端与 RPE' : 'Code, files, diff, terminal and RPE',
    },
    {
      mode: 'bots' as const,
      icon: Bot,
      title: zh ? 'Bots (自治团队)' : 'Bots (autonomous team)',
      desc: zh ? 'Chief 与自治 Bot 团队' : 'Chief + autonomous Bot team',
    },
  ];
  return (
    <div
      role="radiogroup"
      aria-label={zh ? '默认落地视图' : 'Default landing view'}
      className="grid gap-3 sm:grid-cols-2"
    >
      {options.map(({ mode, icon: Icon, title, desc }) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={selected === mode}
          data-landing-mode={mode}
          className={`${choiceCardClass} transition-colors ${
            selected === mode
              ? 'border-accent bg-[var(--oria-active-item-bg)]'
              : 'hover:border-border-strong'
          }`}
          onClick={() => {
            updateSettings({ defaultLandingMode: mode });
            onChosen();
          }}
        >
          <Icon size={18} aria-hidden="true" className="text-accent" />
          <span className="mt-2 block text-sm font-medium">{title}</span>
          <span className="mt-1 block text-xs text-text-200">{desc}</span>
        </button>
      ))}
    </div>
  );
}

const STATUS_RECHECK_MS = [300, 800, 1500, 3000, 5000];

function useInitialization(purpose?: 'launch') {
  const [status, setStatus] = useState<OriaCoreInitializationStatus>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    let failures = 0;
    const recheck = () => {
      timer = setTimeout(() => void check(), STATUS_RECHECK_MS[retries++]);
    };
    const check = async () => {
      const api = window.electronAPI?.oriaCoreInitialization;
      if (!api) {
        if (typeof window.electronAPI?.oriaCore?.getAuthority === 'function') {
          setError('settings.oriaCoreInit.statusError');
        } else {
          setStatus({ initialized: true, busy: false, sourceAvailable: false });
        }
        return;
      }
      try {
        const value = await readBridgeStatus(
          () => (purpose ? api.status(purpose) : api.status()),
          6000,
          signal
        );
        if (signal.aborted) return;
        if (typeof value?.initialized !== 'boolean' || typeof value.busy !== 'boolean') {
          setError('settings.oriaCoreInit.statusError');
          return;
        }
        // A brief import/upgrade lock is not first run. Give longer maintenance
        // a visible status and keep checking for release without reinitializing.
        if (
          purpose === 'launch' &&
          value.busy &&
          !value.error &&
          retries < STATUS_RECHECK_MS.length
        ) {
          recheck();
          if (retries < 3) return;
        }
        setStatus(value);
        setError(value.error ? 'settings.oriaCoreInit.needsRecovery' : '');
      } catch (reason) {
        if (signal.aborted) return;
        if (
          isTransientBridgeFailure(reason) &&
          ++failures < 3 &&
          retries < STATUS_RECHECK_MS.length
        ) {
          recheck();
          return;
        }
        setError('settings.oriaCoreInit.statusError');
      }
    };
    void check();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [purpose, revision]);
  return { status, error, refresh };
}

function onboardingPending() {
  try {
    return localStorage.getItem(onboardingCompletionPendingKey) === '1';
  } catch {
    // An unavailable renderer preference must not override the verified instance.
    return false;
  }
}

function ImportChoice({
  sourceAvailable,
  onComplete,
  reimport = false,
  language,
}: {
  language?: string;
  sourceAvailable: boolean;
  onComplete(): void;
  reimport?: boolean;
}) {
  const tk = useOriaRecoveryTranslation(language);
  const storedLanguage = useAppStore((s) => s.settings.language);
  // The latest run state lives in the module store, not local state: it must
  // survive sub-page switches, the repair-page early return and close/reopen
  // Settings, and an in-flight run must settle into the store even when this
  // component unmounts first (same idea as backupPinErrorStore / F-11).
  const result = useOriaCoreImportResult();
  const [config, setConfig] = useState(true);
  const [history, setHistory] = useState(true);
  const [memories, setMemories] = useState(true);
  const [cron, setCron] = useState(false);
  const [credentials, setCredentials] = useState(false);
  const [extensions, setExtensions] = useState(false);
  const [nativeSelected, setNativeSelected] = useState(sourceAvailable);
  const [sources, setSources] = useState<WorkspaceMigrationSource[]>([]);
  const [selectedSources, setSelectedSources] = useState<WorkspaceMigrationSourceId[]>([]);
  const [externalBusy, setExternalBusy] = useState(false);
  const [externalResult, setExternalResult] = useState<WorkspaceMigrationImportResult>();
  const [externalError, setExternalError] = useState(false);
  useEffect(() => {
    let active = true;
    void window.electronAPI?.workspaceMigration
      ?.scan?.()
      .then((found) => {
        if (!active) return;
        const detected = found.filter((source) => source.detected);
        setSources(detected);
        if (!sourceAvailable) setSelectedSources(detected.map((source) => source.id));
      })
      .catch(() => {
        if (active) setExternalError(true);
      });
    return () => {
      active = false;
    };
  }, [sourceAvailable]);
  useOriaCoreImportProgressSubscription();
  const cancel = useCallback(() => {
    void window.electronAPI?.oriaCoreInitialization.cancel?.();
  }, []);
  const initialize = async (mode: 'fresh' | 'import', deferred = false, hold = false) => {
    // A new run replaces whatever the previous run left behind.
    beginOriaCoreImportRun();
    try {
      const outcome = await window.electronAPI.oriaCoreInitialization.initialize(
        mode === 'fresh'
          ? { mode, ...(deferred ? { deferred: true } : {}) }
          : {
              mode,
              credentials,
              extensions,
              config,
              history,
              memories,
              cron,
              ...(reimport ? { reimport: true } : {}),
            }
      );
      if (!outcome.ok) {
        if (outcome.diagnostic?.reason === 'CANCELLED') {
          // Cancel is a user choice, not a failure: say so, keep retrying open.
          recordOriaCoreImportCancelled();
          return false;
        }
        recordOriaCoreImportFailure({
          code: outcome.code,
          // The sanitized reason picks cap-specific copy: composition's public
          // code for import failures is always IMPORT_FAILED, while the
          // diagnostic distinguishes SESSION_LIMIT (history caps) from the
          // shared SIZE_LIMIT (snapshot / instance size caps).
          errorKey: importFailureErrorKey(outcome.code, outcome.diagnostic),
          diagnostic: formatImportDiagnostic(outcome.diagnostic),
          space: outcome.diagnostic?.space
            ? {
                neededBytes: outcome.diagnostic.space.neededBytes,
                availableBytes: outcome.diagnostic.space.availableBytes,
              }
            : undefined,
        });
        return false;
      }
      if (mode === 'import' && outcome.report) {
        // The report keeps the workspace gate closed until Done dismisses it.
        recordOriaCoreImportSuccess(outcome.report);
        return true;
      }
      recordOriaCoreImportSuccess();
      if (!hold) onComplete();
      return true;
    } catch {
      recordOriaCoreImportFailure({ errorKey: 'settings.oriaCoreInit.importError' });
      return false;
    }
  };
  const importSelected = async () => {
    if (!selectedSources.length) {
      await initialize('import');
      return;
    }
    setExternalBusy(true);
    setExternalError(false);
    setExternalResult(undefined);
    try {
      if (nativeSelected || !reimport) {
        const ok = await initialize(nativeSelected ? 'import' : 'fresh', false, true);
        if (!ok) return;
      }
      const categories: WorkspaceMigrationCategory[] = [];
      if (config) categories.push('config');
      if (history) categories.push('history');
      if (memories) categories.push('memories');
      if (cron) categories.push('tasks');
      const imported = await window.electronAPI.workspaceMigration!.import({
        sourceIds: selectedSources,
        categories,
      });
      setExternalResult(imported);
    } catch {
      setExternalError(true);
    } finally {
      setExternalBusy(false);
    }
  };
  const busy = result?.status === 'running' || externalBusy;
  if (
    result?.status === 'success' &&
    result.report &&
    !externalBusy &&
    !externalResult &&
    !externalError
  )
    return (
      <div className="space-y-3" role="status">
        <ImportResultPanel language={language} />
        <button
          className={actionButtonClass}
          onClick={() => {
            dismissOriaCoreImportResult();
            onComplete();
          }}
        >
          {tk('settings.oriaCoreInit.done')}
        </button>
      </div>
    );
  const zh = (language ?? storedLanguage) === 'zh';
  return (
    <div className="space-y-4" aria-busy={busy}>
      <p>{tk('settings.oriaCoreInit.desc')}</p>
      <p>{tk('settings.oriaCoreInit.importDesc')}</p>
      <div className={`grid items-start gap-3 ${reimport ? 'grid-cols-1' : 'sm:grid-cols-2'}`}>
        {!reimport && (
          <button
            type="button"
            className={`${choiceCardClass} transition-colors hover:border-border-strong disabled:opacity-60`}
            disabled={busy}
            onClick={() => void initialize('fresh')}
          >
            <span className="block text-sm font-medium">{tk('settings.oriaCoreInit.fresh')}</span>
            <span className="mt-1 block text-xs text-text-200">
              {zh
                ? '从零创建独立实例，之后可随时导入。'
                : 'Create a fresh instance; import anytime later.'}
            </span>
          </button>
        )}
        <div className={`${choiceCardClass} space-y-3`}>
          <div>
            <span className="block text-sm font-medium">
              {zh ? '导入已有本地数据' : 'Import existing local data'}
            </span>
            <span className="mt-1 block text-xs text-text-200">
              {zh ? '只读复制所选数据，不改动原生目录。' : 'Read-only copy of the selected data.'}
            </span>
          </div>
          {sourceAvailable && (
            <label className="block">
              <input
                type="checkbox"
                checked={nativeSelected}
                disabled={busy}
                onChange={(e) => setNativeSelected(e.target.checked)}
              />{' '}
              Oria Core
            </label>
          )}
          {sources.map((source) => (
            <label
              key={source.id}
              className="block rounded-lg border border-border-default p-2 text-sm"
            >
              <input
                type="checkbox"
                checked={selectedSources.includes(source.id)}
                disabled={busy}
                onChange={(e) =>
                  setSelectedSources((current) =>
                    e.target.checked
                      ? [...current, source.id]
                      : current.filter((id) => id !== source.id)
                  )
                }
              />{' '}
              {source.label}
              <span className="block text-xs text-text-200">
                {zh
                  ? `配置 ${source.configCount} · 会话 ${source.historyFileCount} · 记忆 ${source.memoryCount} · 技能 ${source.skillCount} · 敏感项 ${source.redactedSecretCount}`
                  : `Config ${source.configCount} · Sessions ${source.historyFileCount} · Memories ${source.memoryCount} · Skills ${source.skillCount} · Secrets ${source.redactedSecretCount}`}
              </span>
            </label>
          ))}
          <p className="text-xs text-text-200">
            {zh
              ? '记忆与提示词经分类器提炼后进入记忆星图；外部配置中的密钥会自动脱敏。'
              : 'Memories and prompts are distilled by a classifier into Memory Starmap; secrets in external configurations are automatically redacted.'}
          </p>
          <label className="block">
            <input
              type="checkbox"
              checked={config}
              disabled={busy}
              onChange={(e) => setConfig(e.target.checked)}
            />{' '}
            {tk('settings.oriaCoreInit.config')}
          </label>
          <label className="block">
            <input
              type="checkbox"
              checked={history}
              disabled={busy}
              onChange={(e) => setHistory(e.target.checked)}
            />{' '}
            {tk('settings.oriaCoreInit.history')}
          </label>
          <label className="block">
            <input
              type="checkbox"
              checked={memories}
              disabled={busy}
              onChange={(e) => setMemories(e.target.checked)}
            />{' '}
            {tk('settings.oriaCoreInit.memories')}
          </label>
          <label className="block">
            <input
              type="checkbox"
              checked={cron}
              disabled={busy}
              onChange={(e) => setCron(e.target.checked)}
            />{' '}
            {zh ? '任务与技能' : 'Tasks & skills'}{' '}
            <span className="text-xs">({tk('settings.oriaCoreInit.cron')})</span>
          </label>
          {nativeSelected && (
            <label className="block">
              <input
                type="checkbox"
                checked={credentials}
                disabled={busy}
                onChange={(event) => setCredentials(event.target.checked)}
              />{' '}
              {tk('settings.oriaCoreInit.credentials')}
            </label>
          )}
          {nativeSelected && (
            <label className="block">
              <input
                type="checkbox"
                checked={extensions}
                disabled={busy}
                onChange={(event) => setExtensions(event.target.checked)}
              />{' '}
              {tk('settings.oriaCoreInit.extensions')}
            </label>
          )}
          <ImportResultPanel language={language} />
          {result && result.status !== 'running' && (
            <button
              className={actionButtonClass}
              data-oria-core-import-dismiss
              onClick={() => dismissOriaCoreImportResult()}
            >
              {tk('settings.oriaCoreInit.done')}
            </button>
          )}
          {externalResult && (
            <div role="status">
              {zh
                ? `已导入 ${externalResult.imported} 项 · 提炼记忆 ${externalResult.memoriesDistilled} 条 · 跳过重复 ${externalResult.duplicates} 项 · 脱敏 ${externalResult.redactedSecretCount} 项`
                : `Imported ${externalResult.imported} · Distilled ${externalResult.memoriesDistilled} memories · Skipped ${externalResult.duplicates} duplicates · Redacted ${externalResult.redactedSecretCount} secrets`}
              {!reimport && (
                <button
                  className={actionButtonClass}
                  onClick={() => {
                    dismissOriaCoreImportResult();
                    onComplete();
                  }}
                >
                  {tk('settings.oriaCoreInit.done')}
                </button>
              )}
            </div>
          )}
          {externalError && (
            <p role="alert">
              {zh
                ? '外部数据扫描或导入失败，请重试。'
                : 'External data scan or import failed. Please retry.'}
            </p>
          )}
          {!sourceAvailable && sources.length === 0 && (
            <p>{tk('settings.oriaCoreInit.noSource')}</p>
          )}
          <div className="flex flex-wrap gap-3">
            <button
              className={actionButtonClass}
              disabled={busy || (!nativeSelected && selectedSources.length === 0)}
              onClick={() => void importSelected()}
            >
              {selectedSources.length
                ? zh
                  ? '导入所选数据'
                  : 'Import selected data'
                : tk('settings.oriaCoreInit.import')}
            </button>
            {!reimport && (
              <button
                className={actionButtonClass}
                disabled={busy}
                onClick={() => void initialize('fresh', true)}
              >
                {tk('settings.oriaCoreInit.later')}
              </button>
            )}
            {result?.status === 'running' && (
              <button className={actionButtonClass} onClick={cancel} data-oria-core-import-cancel>
                {tk('settings.oriaCoreInit.cancel')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function InitializationEmblem() {
  return <OriaEmblem className="h-10 w-10 shrink-0" />;
}

/** Keep the shell unmounted: its startup effects must not race the first-run choice. */
export function OriaCoreInitializationGate({
  children,
  language,
  renderFirstRun,
}: {
  children: ReactNode;
  language?: string;
  renderFirstRun?: (onComplete: () => void) => ReactNode;
}) {
  const tk = useOriaRecoveryTranslation(language);
  const storedLanguage = useAppStore((s) => s.settings.language);
  const landingMode = useAppStore((s) => s.settings.defaultLandingMode) ?? 'workbench';
  const updateSettings = useAppStore((s) => s.updateSettings);
  const { status, error, refresh } = useInitialization('launch');
  const [completed, setCompleted] = useState(false);
  const [repairMode, setRepairMode] = useState(false);
  const [landingChosen, setLandingChosen] = useState(false);
  const completeFirstRun = useCallback(() => {
    void activateBundledSuperpowers().catch(() => undefined);
    // Arm the one-time coachmark for brand-new users only; existing users and
    // tests keep the default dismissed=true and are never interrupted.
    updateSettings({ onboardingCoachmarkDismissed: false });
    setCompleted(true);
  }, [updateSettings]);
  if (repairMode) {
    // A failed runtime would stop the user at the readiness splash again.
    const shell =
      isValidElement<{ children: ReactNode }>(children) && children.type === AppBootSplash
        ? children.props.children
        : children;
    return <>{shell}</>;
  }
  if (completed) return <>{children}</>;
  if (
    renderFirstRun &&
    status &&
    !status.busy &&
    !error &&
    (!status.initialized || (status.onboardingPending ?? onboardingPending()))
  ) {
    return <>{renderFirstRun(completeFirstRun)}</>;
  }
  if (!error && status?.initialized && !status.busy) return <>{children}</>;
  if (!status && !error) return <AppBootSplashFallback language={language} />;
  const zh = (language ?? storedLanguage) === 'zh';
  const steps = zh ? ['数据起点', '落地视图', '准备启动'] : ['Data', 'Landing', 'Launch'];
  const activeStep = landingChosen ? 3 : 1;
  return (
    <main className="flex min-h-screen items-center justify-center bg-app p-8 text-text-100">
      <section
        className="w-full max-w-2xl space-y-6 rounded-2xl border border-border-default bg-panel-elevated p-8 shadow-[var(--oria-active-item-shadow)]"
        aria-label={tk('settings.oriaCoreInit.firstRun')}
      >
        <header className="flex items-center gap-4">
          <InitializationEmblem />
          <div>
            <h1 className="text-xl">{tk('settings.oriaCoreInit.title')}</h1>
            <p className="mt-1 text-sm text-text-200">
              {zh ? '三步完成设置，视图随时可切换。' : 'Three quick steps; switch views anytime.'}
            </p>
          </div>
        </header>
        <ol
          className="flex flex-wrap items-center gap-4"
          aria-label={zh ? '设置步骤' : 'Setup steps'}
        >
          {steps.map((label, index) => {
            const n = index + 1;
            const done = landingChosen && n === 2;
            return (
              <li
                key={label}
                aria-current={activeStep === n ? 'step' : undefined}
                className="flex items-center gap-2"
              >
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-full border text-xs ${
                    activeStep === n || done
                      ? 'border-accent text-accent'
                      : 'border-border-default text-text-200'
                  }`}
                >
                  {done ? '✓' : n}
                </span>
                <span className="text-sm">{label}</span>
              </li>
            );
          })}
        </ol>
        {error ? (
          <>
            <p role="alert">{tk(error)}</p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={refresh}>{tk('settings.oriaCoreInit.retry')}</Button>
              <Button variant="secondary" onClick={() => setRepairMode(true)}>
                {zh ? '跳过并进入修复模式' : 'Enter Repair Mode'}
              </Button>
            </div>
          </>
        ) : status?.busy ? (
          <div>
            <p role="status">{tk('settings.oriaCoreInit.maintenance')}</p>
            <button onClick={refresh}>{tk('settings.oriaCoreInit.retry')}</button>
          </div>
        ) : status ? (
          <>
            <section aria-label={steps[0]} className="space-y-3">
              <ImportChoice
                language={language}
                sourceAvailable={status.sourceAvailable}
                onComplete={completeFirstRun}
              />
            </section>
            <section
              aria-label={steps[1]}
              className="space-y-3 border-t border-border-default pt-5"
            >
              <LandingChoice language={language} onChosen={() => setLandingChosen(true)} />
            </section>
            <section aria-label={steps[2]} className="border-t border-border-default pt-5">
              <p className="text-sm text-text-200" data-onboarding-ready>
                {zh
                  ? `准备就绪：启动后进入${landingMode === 'bots' ? 'Bots' : '工作台'}。`
                  : `Ready to launch into ${landingMode === 'bots' ? 'Bots' : 'Workbench'}.`}
              </p>
            </section>
          </>
        ) : (
          <p role="status">{tk('settings.oriaCoreInit.checking')}</p>
        )}
      </section>
    </main>
  );
}

export function OriaCoreImportSettings({ language }: { language?: string } = {}) {
  const tk = useOriaRecoveryTranslation(language);
  const { status, error, refresh } = useInitialization();
  return (
    <section
      className="space-y-3 rounded-xl border border-border-subtle p-4"
      aria-label={tk('settings.oriaCoreInit.settingsTitle')}
    >
      <h3>{tk('settings.oriaCoreInit.settingsTitle')}</h3>
      {error && (
        <>
          <p role="alert">{tk(error)}</p>
          <button onClick={refresh}>{tk('settings.oriaCoreInit.retry')}</button>
        </>
      )}
      {status?.initialized && <p>{tk('settings.oriaCoreInit.reimportDesc')}</p>}
      {status && (
        <ImportChoice
          language={language}
          sourceAvailable={status.sourceAvailable}
          reimport={status.initialized}
          onComplete={refresh}
        />
      )}
    </section>
  );
}
