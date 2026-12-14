import { isOriaCoreCompatibilityFailure } from '../../../../electron/shared/oria-initialization';
import {
  OriaEngineStoppedPanel,
  OriaRecoveryInstances,
  shouldShowOriaCoreStoppedPanel,
  type OriaCoreRestoreSettledResult,
  useOriaRecoveryTranslation,
} from '../../../features/oria-engine-recovery';
import { ImportResultPanel } from './ImportResultPanel';
import {
  dismissOriaCoreImportResult,
  useOriaCoreImportProgressSubscription,
  useOriaCoreImportResult,
} from '../model/oriaCoreImportResultStore';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Stethoscope } from 'lucide-react';

import { Button } from '../../../shared/ui';
import { useAppStore } from '../../../stores/useAppStore';
import type { OriaCoreRuntimeStatusView } from '../model/types';

type HubOpsStatus = Awaited<ReturnType<ElectronAPI['oriaCore']['getHubOpStatus']>>;
type CrashReport = Awaited<ReturnType<ElectronAPI['oriaCore']['getCrashForensics']>>[number];

const DOCTOR_POLL_MS = 1_200;
const DOCTOR_POLL_LIMIT = 300; // ~6 minutes before giving up.
const DOCTOR_STATUS_LINES = 200;
const FORENSICS_HISTORY_LIMIT = 5;

const runtimeStateLabels = {
  stopped: { en: 'Stopped', zh: '已停止' },
  starting: { en: 'Starting', zh: '启动中' },
  ready: { en: 'Ready', zh: '已就绪' },
  stopping: { en: 'Stopping', zh: '停止中' },
  restarting: { en: 'Restarting', zh: '重启中' },
  crashed: { en: 'Crashed', zh: '已崩溃' },
  invalid: { en: 'Invalid', zh: '不可用' },
  running: { en: 'Running', zh: '运行中' },
  failed: { en: 'Failed', zh: '失败' },
  unknown: { en: 'Unknown state', zh: '未知状态' },
} satisfies Record<
  OriaCoreRuntimeStatusView['state'] | 'running' | 'failed' | 'unknown',
  Record<'en' | 'zh', string>
>;

function runtimeStateLabel(state: keyof typeof runtimeStateLabels, locale: 'en' | 'zh') {
  return Object.hasOwn(runtimeStateLabels, state)
    ? runtimeStateLabels[state][locale]
    : runtimeStateLabels.unknown[locale];
}

/**
 * Repair-gate doctor action. Unlike the capability-hub panels this gate runs
 * when the gateway is already down, so it talks to the ops runner directly —
 * no hubs controller, no REST sidecar. A spawn failure (e.g. the bundled
 * Python runtime itself is broken) keeps its raw message verbatim inside
 * marked diagnostic details — it is the diagnosis — while the surrounding
 * chrome shows a translated generic summary.
 */
function useRepairDoctor() {
  const [status, setStatus] = useState<HubOpsStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  const run = useCallback(async () => {
    setStarting(true);
    setLaunchError(null);
    try {
      const started = await window.electronAPI.oriaCore.startHubOp({ action: 'doctor' });
      if (mountedRef.current) setStatus(started);
    } catch (cause) {
      if (mountedRef.current) {
        setLaunchError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (mountedRef.current) setStarting(false);
    }
  }, []);

  const running = status?.running === true;

  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let polls = 0;
    const interval = window.setInterval(() => {
      polls += 1;
      if (polls > DOCTOR_POLL_LIMIT) {
        window.clearInterval(interval);
        return;
      }
      void (async () => {
        try {
          const next = await window.electronAPI.oriaCore.getHubOpStatus({
            action: 'doctor',
            lines: DOCTOR_STATUS_LINES,
          });
          if (!cancelled && mountedRef.current) setStatus(next);
        } catch {
          // Status hiccup — keep the last known tail.
        }
      })();
    }, DOCTOR_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [running]);

  return { status, starting, launchError, run };
}

/** Bounded crash-history tail (newest last), loaded on demand. */
function useCrashForensicsHistory() {
  const [reports, setReports] = useState<CrashReport[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const records = await window.electronAPI.oriaCore.getCrashForensics({
        limit: FORENSICS_HISTORY_LIMIT,
      });
      setReports(records);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  return { reports, loadError, loading, load };
}

function useRevalidateConnection() {
  const [result, setResult] = useState<{ ok: boolean; rebuilt: boolean } | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  const run = useCallback(async () => {
    setChecking(true);
    setCheckError(null);
    try {
      const next = await window.electronAPI.oriaCore.revalidateConnection();
      if (mountedRef.current) setResult(next);
    } catch (cause) {
      if (mountedRef.current) {
        setCheckError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (mountedRef.current) setChecking(false);
    }
  }, []);

  return { result, checking, checkError, run };
}

type Translator = (key: string, params?: Record<string, string>) => string;

/**
 * Raw diagnosis kept verbatim inside marked diagnostic details — user-visible,
 * but excluded from the translated chrome around it (see the repair i18n
 * tests). Used for failure summaries and for raw Error.message text.
 */
function RepairErrorDetail({ tk, raw }: { tk: Translator; raw: string }) {
  return (
    <details data-oria-core-repair-error-detail className="mt-2">
      <summary className="cursor-pointer text-[11px] text-text-400">
        {tk('shell.oriaCoreRepair.errorDetails')}
      </summary>
      <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border-subtle bg-control/60 p-2 font-mono text-[11px] leading-relaxed text-text-300">
        {raw}
      </pre>
    </details>
  );
}

/** Translated generic summary for a raw action failure, with the raw details. */
function RepairActionError({ tk, raw }: { tk: Translator; raw: string }) {
  return (
    <div className="mt-2">
      <p role="alert" className="break-all text-[11px] text-danger">
        {tk('shell.oriaCoreRepair.actionFailed')}
      </p>
      <RepairErrorDetail tk={tk} raw={raw} />
    </div>
  );
}

export function OriaEngineRepair({
  status,
  error,
  language,
}: {
  language?: string;
  status: OriaCoreRuntimeStatusView;
  error?: string | null;
}) {
  const tk = useOriaRecoveryTranslation(language);
  const storedLanguage = useAppStore((state) => state.settings.language);
  const locale = (language ?? storedLanguage) === 'zh' ? 'zh' : 'en';
  // Latest import/reimport run state: an import that was in flight (or just
  // finished) must stay visible when the runtime flips to invalid/crashed and
  // this page replaces the whole settings overlay.
  const importResult = useOriaCoreImportResult();
  useOriaCoreImportProgressSubscription();
  const doctor = useRepairDoctor();
  const doctorRunning = doctor.starting || doctor.status?.running === true;
  const forensics = useCrashForensicsHistory();
  const revalidate = useRevalidateConnection();
  const lastCrash = status.lastCrash;
  // Raw failure diagnosis (status message or the chat error prop). Never shown
  // as chrome: it may be an untranslated diagnostic — kept in marked details.
  const rawFailureMessage = status.failure?.message || error || null;
  const compatibilityBlocked = isOriaCoreCompatibilityFailure(status.failure?.code);
  const [backups, setBackups] = useState<Array<{ id: string; createdAt: number; schema: number }>>(
    []
  );
  const [restoring, setRestoring] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);
  const runtimeSettingsLabel = locale === 'zh' ? '打开运行时设置' : 'Open runtime settings';
  const restartLabel = locale === 'zh' ? '一键重启并修复引擎' : 'Restart & Repair Engine';
  const openRuntimeSettings = () => {
    window.dispatchEvent(
      new CustomEvent('oria:open-settings', { detail: { view: 'terminal-execution' } })
    );
  };
  const restart = async () => {
    if (restarting || restoring || compatibilityBlocked) return;
    setRestarting(true);
    setRestartFailed(false);
    try {
      const result = await window.electronAPI.oriaCoreInitialization.startGateway();
      const latest = result.ok ? await window.electronAPI.oriaCore.getStatus() : null;
      setRestartFailed(latest?.state !== 'ready');
    } catch {
      setRestartFailed(true);
    } finally {
      setRestarting(false);
    }
  };
  // R8B-GUI-01: after a successful compatibility restore the initiating prompt
  // and the backup list must clear to the success state. The F-8 compat gate
  // itself survives the restore (the composition keeps the failure code until
  // the app restarts), so `compatibilityBlocked` alone can never unmount this
  // chrome — the post-success state is tracked here instead.
  const [restored, setRestored] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState<{
    key: string;
    params?: Record<string, string>;
  } | null>(null);
  useEffect(() => {
    if (!compatibilityBlocked || restored) return;
    void window.electronAPI?.oriaCoreInitialization
      ?.status?.()
      .then((result) => setBackups(result.backups ?? []))
      .catch(() => undefined);
  }, [compatibilityBlocked, restored]);
  const restore = async (backupId: string) => {
    setRestoring(true);
    try {
      const result = await window.electronAPI.oriaCoreInitialization.initialize({
        mode: 'restore',
        backupId,
      });
      const latest = await window.electronAPI.oriaCoreInitialization.status();
      if (result.ok) {
        // Success state: clear the stale prompt and backup list once, and let
        // the recovery-instances list (refreshKey below) pick up the new one.
        setRestored(true);
        setBackups([]);
      }
      setRecoveryMessage(
        result.ok
          ? {
              key: 'settings.oriaCoreRepair.restored',
              params: { name: latest.recoveredName ?? '—' },
            }
          : {
              key: result.code
                ? `settings.oriaCoreInit.error.${result.code}`
                : 'settings.oriaCoreRepair.restoreFailed',
            }
      );
    } catch {
      setRecoveryMessage({ key: 'settings.oriaCoreRepair.restoreError' });
    } finally {
      setRestoring(false);
    }
  };
  // R8B-GUI-01 (G1 stale-UI): a stopped-banner restore settles after its
  // banner may already be gone (a successful restore clears stopReason and
  // unmounts it), so the outcome lands here — repair-page-owned state that
  // survives the banner's removal. Success replaces any obsolete failure text
  // and flips `restored` (clears the stale compat prompt / backup list);
  // `refreshKey` below then reloads the recovery-instances list.
  const handleRestoreSettled = useCallback((settled: OriaCoreRestoreSettledResult) => {
    setRecoveryMessage(settled.message);
    if (settled.ok) {
      setRestored(true);
      setBackups([]);
    }
  }, []);
  return (
    <main
      data-oria-core-runtime-repair
      className="flex h-full min-h-0 overflow-y-auto bg-app px-6 py-6 text-text-100"
    >
      <section className="m-auto w-full max-w-2xl rounded-2xl border border-border-subtle bg-panel-elevated p-6">
        <h1 className="text-xl font-semibold">
          {compatibilityBlocked
            ? tk('settings.oriaCoreRepair.compatibility')
            : tk('settings.oriaCoreRepair.title')}
        </h1>
        {compatibilityBlocked ? null : (
          <p className="mt-2 text-sm text-text-400">
            {locale === 'zh'
              ? '引擎暂时无法使用。可以重启引擎以恢复工作。'
              : 'The engine is temporarily unavailable. Restart it to get back to work.'}
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button
            size="lg"
            disabled={!compatibilityBlocked && (restarting || restoring)}
            onClick={compatibilityBlocked ? openRuntimeSettings : () => void restart()}
          >
            {compatibilityBlocked
              ? runtimeSettingsLabel
              : restarting
                ? locale === 'zh'
                  ? '正在重启引擎…'
                  : 'Restarting engine…'
                : restartLabel}
          </Button>
          {restartFailed && !compatibilityBlocked ? (
            <button
              type="button"
              className="rounded-md bg-control px-3 py-2 text-sm text-text-200 hover:bg-control-hover"
              onClick={openRuntimeSettings}
            >
              {runtimeSettingsLabel}
            </button>
          ) : null}
        </div>
        {restartFailed && !compatibilityBlocked ? (
          <p role="status" className="mt-2 text-sm text-text-400">
            {locale === 'zh'
              ? '引擎暂时无法启动。请重试，或打开运行时设置查看恢复选项。'
              : 'The engine couldn’t start. Try again or open Runtime Settings for recovery options.'}
          </p>
        ) : null}
        {/* Failed-restore follow-through: stopped status + start / restore-another
            actions. The compat block below keeps its own backup list (F-8 copy
            untouched); this banner is what makes the runtime startable again. */}
        {shouldShowOriaCoreStoppedPanel(status) ? (
          <div data-oria-core-repair-stopped-banner className="mt-4">
            <OriaEngineStoppedPanel
              language={language}
              stopReason={status.stopReason}
              onRestoreSettled={handleRestoreSettled}
            />
          </div>
        ) : null}
        {/* Latest import result (success report, failure diagnostic or
            in-progress status) lifted into the module store by ImportChoice.
            Dismiss is explicit-only: Done here, or a new run replacing it. */}
        {importResult ? (
          <div
            data-oria-core-repair-import-result
            className="mt-4 rounded-xl border border-border-subtle bg-control/40 p-4"
          >
            <p className="text-xs font-semibold text-text-300">
              {tk('settings.oriaCoreImport.resultTitle')}
            </p>
            <div className="mt-2 space-y-2">
              <ImportResultPanel language={language} />
            </div>
            {importResult.status !== 'running' ? (
              <button
                type="button"
                data-oria-core-repair-import-dismiss
                className="mt-3 rounded bg-control px-3 py-2 text-xs text-text-200 transition-colors hover:bg-control-hover"
                onClick={() => dismissOriaCoreImportResult()}
              >
                {tk('settings.oriaCoreInit.done')}
              </button>
            ) : null}
          </div>
        ) : null}
        {compatibilityBlocked ? (
          <div className="mt-4 text-sm">
            {restored ? null : (
              <>
                <p data-oria-core-repair-compat-prompt>
                  {tk('settings.oriaCoreRepair.compatibilityDesc')}
                </p>
                {backups.length === 0 ? (
                  <p data-oria-core-repair-no-backups>{tk('settings.oriaCoreRepair.noBackups')}</p>
                ) : (
                  backups.map((backup) => (
                    <button
                      key={backup.id}
                      type="button"
                      disabled={restoring}
                      className="mt-2 block rounded bg-control px-3 py-2"
                      onClick={() => void restore(backup.id)}
                    >
                      {tk('settings.oriaCoreRepair.restore', {
                        date: new Date(backup.createdAt * 1000).toLocaleString(language ?? 'en'),
                        schema: String(backup.schema),
                      })}
                    </button>
                  ))
                )}
              </>
            )}
          </div>
        ) : null}
        {recoveryMessage ? (
          <p role="status" data-oria-core-repair-recovery-message className="mt-4 text-sm">
            {tk(recoveryMessage.key, recoveryMessage.params)}
          </p>
        ) : null}
        <OriaRecoveryInstances language={language} refreshKey={JSON.stringify(recoveryMessage)} />
        <details className="mt-5 border-t border-border-subtle pt-3">
          <summary className="cursor-pointer text-sm text-text-400">
            {locale === 'zh' ? '技术诊断详情' : 'Technical diagnostics'}
          </summary>
          <h2 className="mt-3 text-xs font-medium text-text-300">
            {tk('settings.oriaCoreRepair.eyebrow')}
          </h2>
          <dl className="mt-2 grid gap-2 rounded-xl bg-control/60 p-4 font-mono text-xs text-text-300">
            <div>
              {tk('settings.oriaCoreRepair.state')}: {runtimeStateLabel(status.state, locale)}
            </div>
            <div>
              {tk('settings.oriaCoreRepair.version')}: {status.version}
            </div>
            <div>
              {tk('settings.oriaCoreRepair.commit')}: {status.commit}
            </div>
            <div data-oria-core-repair-evidence>
              {tk('settings.oriaCoreRepair.failure')}: {status.failure?.code ?? 'UNKNOWN'} —{' '}
              {compatibilityBlocked
                ? tk(`settings.oriaCoreRepair.failure.${status.failure?.code}`)
                : rawFailureMessage
                  ? tk('shell.oriaCoreRepair.failureSummary')
                  : tk('settings.oriaCoreRepair.unavailable')}
              {!compatibilityBlocked && rawFailureMessage ? (
                <RepairErrorDetail tk={tk} raw={rawFailureMessage} />
              ) : null}
            </div>
          </dl>
          {lastCrash ? (
            <div
              data-oria-core-repair-forensics
              className="mt-4 rounded-xl border border-border-subtle bg-control/40 p-4"
            >
              <p className="text-xs font-semibold text-text-300">
                {tk('settings.oriaCoreRepair.forensics')}
                {lastCrash.restartAttempt > 0
                  ? tk('settings.oriaCoreRepair.restartAttempts', {
                      count: String(lastCrash.restartAttempt),
                    })
                  : ''}
              </p>
              <dl className="mt-2 grid gap-1 font-mono text-[11px] text-text-400">
                <div>
                  {tk('settings.oriaCoreRepair.at')}: {lastCrash.at} ·{' '}
                  {tk('settings.oriaCoreRepair.exit')}: {lastCrash.failure.exitCode ?? '—'} ·{' '}
                  {tk('settings.oriaCoreRepair.signal')}: {lastCrash.failure.signal ?? '—'}
                </div>
                {lastCrash.uptimeMs !== undefined ? (
                  <div>
                    {tk('settings.oriaCoreRepair.uptime')}: {Math.round(lastCrash.uptimeMs / 1000)}s
                  </div>
                ) : null}
                {lastCrash.lastRpc?.method ? (
                  <div>
                    {tk('settings.oriaCoreRepair.lastRpc')}: {lastCrash.lastRpc.method}
                  </div>
                ) : null}
              </dl>
              {lastCrash.stderrTail.length > 0 ? (
                <details className="mt-2">
                  <summary className="cursor-pointer text-[11px] text-text-400">
                    {tk('settings.oriaCoreRepair.stderr', {
                      count: String(lastCrash.stderrTail.length),
                    })}
                  </summary>
                  <pre
                    data-oria-core-repair-forensics-log
                    className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border-subtle bg-control/60 p-3 font-mono text-[11px] leading-relaxed text-text-300"
                  >
                    {lastCrash.stderrTail.join('\n')}
                  </pre>
                </details>
              ) : null}
            </div>
          ) : null}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-oria-core-repair-doctor
              disabled={doctorRunning || compatibilityBlocked}
              onClick={() => void doctor.run()}
              className="inline-flex items-center gap-2 rounded-md bg-control px-3 py-2 text-xs text-text-200 transition-colors hover:bg-control-hover disabled:opacity-50"
            >
              <Stethoscope size={13} />
              {doctorRunning
                ? tk('settings.oriaCoreRepair.doctorRunning')
                : tk('settings.oriaCoreRepair.doctor')}
            </button>
            <button
              type="button"
              data-oria-core-repair-forensics-toggle
              disabled={forensics.loading}
              onClick={() => void forensics.load()}
              className="inline-flex items-center gap-2 rounded-md bg-control px-3 py-2 text-xs text-text-200 transition-colors hover:bg-control-hover disabled:opacity-50"
            >
              {forensics.loading
                ? tk('settings.oriaCoreRepair.loading')
                : tk('settings.oriaCoreRepair.history')}
            </button>
            <button
              type="button"
              data-oria-core-repair-revalidate
              disabled={revalidate.checking || compatibilityBlocked}
              onClick={() => void revalidate.run()}
              className="inline-flex items-center gap-2 rounded-md bg-control px-3 py-2 text-xs text-text-200 transition-colors hover:bg-control-hover disabled:opacity-50"
            >
              {revalidate.checking
                ? tk('settings.oriaCoreRepair.checking')
                : tk('settings.oriaCoreRepair.revalidate')}
            </button>
          </div>
          {revalidate.result ? (
            <p
              data-oria-core-repair-revalidate-result
              className={`mt-2 text-[11px] ${revalidate.result.ok ? 'text-success' : 'text-danger'}`}
            >
              {revalidate.result.ok
                ? tk('settings.oriaCoreRepair.connectionOk')
                : tk('settings.oriaCoreRepair.connectionFailed')}
            </p>
          ) : null}
          {revalidate.checkError ? <RepairActionError tk={tk} raw={revalidate.checkError} /> : null}
          {doctor.launchError ? <RepairActionError tk={tk} raw={doctor.launchError} /> : null}
          {forensics.loadError ? <RepairActionError tk={tk} raw={forensics.loadError} /> : null}
          {forensics.reports !== null ? (
            <div
              data-oria-core-repair-forensics-history
              className="mt-3 grid gap-1 rounded-xl border border-border-subtle bg-control/60 p-4 font-mono text-[11px] text-text-300"
            >
              {forensics.reports.length === 0 ? (
                <div>{tk('settings.oriaCoreRepair.noCrashes')}</div>
              ) : (
                forensics.reports.map((report) => (
                  <div key={report.id}>
                    {report.at} · {runtimeStateLabel(report.state, locale)} · {report.failure.code}{' '}
                    · {tk('settings.oriaCoreRepair.exit')} {report.failure.exitCode ?? '—'}
                    {report.failure.signal
                      ? ` · ${tk('settings.oriaCoreRepair.signal')} ${report.failure.signal}`
                      : ''}
                  </div>
                ))
              )}
            </div>
          ) : null}
          {doctor.status ? (
            <pre
              data-oria-core-repair-doctor-log
              className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-border-subtle bg-control/60 p-4 font-mono text-[11px] leading-relaxed text-text-300"
            >
              {doctor.status.lines.join('\n')}
            </pre>
          ) : null}
        </details>
      </section>
    </main>
  );
}
