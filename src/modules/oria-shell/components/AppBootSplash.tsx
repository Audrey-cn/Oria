import { isOriaCoreCompatibilityFailure } from '../../../../electron/shared/oria-initialization';
import { isTransientBridgeFailure } from '../../../shared/lib/bridgeRead';
import {
  GATEWAY_STARTUP_MS,
  STARTUP_RECOVERY_MS,
} from '../../../../electron/shared/startup-budgets';
import { WorkspaceBootContext } from '../model/workspaceBoot';
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAppStore } from '../../../stores/useAppStore';
import { OriaEmblem } from '../../../shared/ui/OriaLogo';
import { BRAND } from '../../../shared/brand';
import './app-boot-splash.css';

type RuntimeStatus = Awaited<ReturnType<ElectronAPI['oriaCoreRuntime']['getStatus']>>;
type BootRuntimeApi = Partial<
  Pick<ElectronAPI['oriaCoreRuntime'], 'getStatus' | 'onStatus' | 'onStatusChanged'>
> & {
  restart?: () => Promise<unknown>;
  start?: () => Promise<unknown>;
};
type BootView = {
  phase: 'checking' | 'waiting' | 'hydrating' | 'leaving' | 'revealed';
  connecting: boolean;
  recovery: boolean;
  retrying: boolean;
};
type StatusRead = { id: number; timeout?: ReturnType<typeof setTimeout> };
const INITIAL_VIEW: BootView = {
  phase: 'checking',
  connecting: false,
  recovery: false,
  retrying: false,
};
const STATUS_QUERY_TIMEOUT_MS = 1_000;
const UNRESPONSIVE_BRIDGE_MS = 35_000;
const OFFER_EARLY_ENTRY_MS = 3_000;
const WORKSPACE_BUDGET_MS = 12_000;
const copy = {
  zh: {
    preparing: '正在准备工作台…',
    connecting: '正在连接本地内核…',
    hydrating: '正在载入会话和伙伴…',
    enterEarly: '先进入工作台',
    ready: '准备就绪',
    recovery: '启动需要一点帮助，你可以重试或先进入工作台。',
    retry: '重试启动',
    enter: '仍要进入',
  },
  en: {
    preparing: 'Preparing workspace…',
    connecting: 'Connecting local kernel…',
    hydrating: 'Loading conversations and companions…',
    enterEarly: 'Enter workspace now',
    ready: 'Ready',
    recovery: 'Startup needs a little help. Retry, or enter your workspace for now.',
    retry: 'Retry',
    enter: 'Enter anyway',
  },
};

function BootScreen({
  language,
  view = INITIAL_VIEW,
  onRetry,
  onEnter,
  onEnterEarly,
}: {
  language?: string;
  view?: BootView;
  onRetry?: () => void;
  onEnter?: () => void;
  onEnterEarly?: () => void;
}) {
  const storedLanguage = useAppStore((s) => s.settings.language);
  const t = copy[(language ?? storedLanguage) === 'zh' ? 'zh' : 'en'];
  const ready = view.phase === 'leaving';
  const stage = ready ? 'ready' : view.connecting ? 'connecting' : view.phase;
  return (
    <main
      className="app-boot-splash"
      data-phase={view.phase}
      data-stage={stage}
      aria-busy={!ready && !view.recovery}
    >
      <section className="app-boot-splash-brand" aria-label={BRAND.brandName}>
        <div className="app-boot-splash-optic" data-stage={stage}>
          <OriaEmblem className="app-boot-splash-logo" />
        </div>
        <h1 className="app-boot-splash-name">{BRAND.brandName}</h1>
        <div className="app-boot-splash-progress" aria-hidden="true">
          <span />
        </div>
        <p className="app-boot-splash-status" role="status" aria-live="polite">
          {ready
            ? t.ready
            : view.phase === 'hydrating'
              ? t.hydrating
              : view.connecting
                ? t.connecting
                : t.preparing}
        </p>
        {onEnterEarly && (
          <div className="app-boot-splash-actions app-boot-splash-early">
            <button type="button" onClick={onEnterEarly}>
              {t.enterEarly}
            </button>
          </div>
        )}
        {view.recovery && (
          <div className="app-boot-splash-recovery">
            <p>{t.recovery}</p>
            <div className="app-boot-splash-actions">
              <button type="button" onClick={onRetry} disabled={view.retrying}>
                {t.retry}
              </button>
              <button type="button" onClick={onEnter}>
                {t.enter}
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}

/** Shares the brand surface while lazy routes are being downloaded. */
export function AppBootSplashFallback({ language }: { language?: string }) {
  return <BootScreen language={language} />;
}

/** Mount startup consumers only after the local runtime is ready or explicitly bypassed. */
export function AppBootSplash({
  children,
  language,
  prepareWorkspace,
}: {
  children: ReactNode;
  language?: string;
  prepareWorkspace?: () => Promise<unknown>;
}) {
  const api: BootRuntimeApi | undefined = window.electronAPI?.oriaCoreRuntime;
  const [view, setView] = useState<BootView>(INITIAL_VIEW);
  const [attempt, setAttempt] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const bootTiming = useRef({ startedAt: performance.now(), waited: false });
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const reportReady = useCallback(() => setWorkspaceReady(true), []);
  const [codeReady, setCodeReady] = useState(false);
  const [canEnterEarly, setCanEnterEarly] = useState(false);
  useEffect(() => {
    if (!prepareWorkspace) return;
    let active = true;
    void Promise.resolve()
      .then(() => active && prepareWorkspace())
      .catch(() => undefined)
      .then(() => {
        if (active) setCodeReady(true);
      });
    return () => {
      active = false;
    };
  }, [prepareWorkspace]);

  const hydrating = view.phase === 'hydrating';
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(fadeTimer.current), []);
  const reveal = useCallback((reason: 'ready' | 'budget' | 'early') => {
    console.info(
      `[BootTiming] splash-${reason} ${Math.round(performance.now() - bootTiming.current.startedAt)}ms (renderer)`
    );
    const fade =
      reason === 'ready' &&
      bootTiming.current.waited &&
      !document.documentElement.classList.contains('reduce-motion') &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    setView({ ...INITIAL_VIEW, phase: fade ? 'leaving' : 'revealed' });
    if (fade) {
      clearTimeout(fadeTimer.current);
      fadeTimer.current = setTimeout(() => setView({ ...INITIAL_VIEW, phase: 'revealed' }), 250);
    }
  }, []);
  useEffect(() => {
    if (!hydrating) return;
    const early = setTimeout(() => setCanEnterEarly(true), OFFER_EARLY_ENTRY_MS);
    const timeout = setTimeout(() => reveal('budget'), WORKSPACE_BUDGET_MS);
    return () => {
      clearTimeout(early);
      clearTimeout(timeout);
    };
  }, [hydrating, reveal]);
  useEffect(() => {
    if (hydrating && workspaceReady && codeReady) reveal('ready');
  }, [hydrating, workspaceReady, codeReady, reveal]);

  useEffect(() => {
    if (typeof api?.getStatus !== 'function' || dismissed) return;
    let active = true;
    let finished = false;
    let pendingRead: StatusRead | undefined;
    let nextReadId = 0;
    let acceptedReadId = 0;
    let transientFailures = 0;
    const initialization = window.electronAPI?.oriaCoreInitialization;
    const start = api.restart
      ? () => api.restart!()
      : api.start
        ? () => api.start!()
        : initialization?.startGateway
          ? () => initialization.startGateway()
          : undefined;
    let retrying = attempt > 0 && start !== undefined;
    let awaitingStart = retrying;
    let expired = false;
    let revision = 0;
    let terminalRevision = 0;
    let unsubscribe: (() => void) | undefined;
    let stalled: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    let stage: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    setView({ ...INITIAL_VIEW, retrying });

    const clearWaiting = () => {
      clearTimeout(pendingRead?.timeout);
      pendingRead = undefined;
      clearInterval(poll);
      clearTimeout(stage);
      clearTimeout(deadline);
      clearTimeout(stalled);
      unsubscribe?.();
      unsubscribe = undefined;
    };
    const recover = () => {
      if (active && !finished) setView((previous) => ({ ...previous, recovery: true, retrying }));
    };
    const acceptStatus = (status: RuntimeStatus) => {
      if (!active || finished) return;
      transientFailures = 0;
      if (status.state === 'invalid' && isOriaCoreCompatibilityFailure(status.failure?.code)) {
        finished = true;
        clearWaiting();
        setDismissed(true);
        return;
      }
      const failed = ['crashed', 'invalid', 'stopped', 'stopping'].includes(status.state);
      // Starting maintenance first echoes the old terminal status. That echo
      // is not a failure of this new attempt; its result/deadline still is.
      if (awaitingStart && failed) return;
      if (status.state === 'ready') {
        finished = true;
        clearWaiting();
        if (prepareWorkspace) {
          console.info(
            `[BootTiming] kernel-ready ${Math.round(performance.now() - bootTiming.current.startedAt)}ms (renderer)`
          );
          setView({ ...INITIAL_VIEW, phase: 'hydrating' });
        } else reveal('ready');
      } else {
        clearTimeout(stalled);
        stalled = setTimeout(recover, UNRESPONSIVE_BRIDGE_MS);
        bootTiming.current.waited = true;
        if (!failed) awaitingStart = false;
        setView((previous) => ({
          ...previous,
          phase: 'waiting',
          recovery: expired || failed,
          retrying,
        }));
      }
    };
    const refresh = async () => {
      if (!active || finished || pendingRead) return;
      const read: StatusRead = { id: ++nextReadId };
      pendingRead = read;
      const requestedAtRevision = revision;
      const requestedAtTerminalRevision = terminalRevision;
      // IPC cannot be cancelled, but an unresponsive read must release the
      // polling slot. Reply ordering below still permits a slow, useful read.
      read.timeout = setTimeout(() => {
        if (pendingRead === read) pendingRead = undefined;
      }, STATUS_QUERY_TIMEOUT_MS);
      try {
        const status = await api.getStatus!();
        if (!active || finished || read.id < acceptedReadId) return;
        // A delayed starting/restarting event can follow a newer ready read.
        // Terminal events still fence old readiness, and every other snapshot
        // must remain newer than the most recently delivered live event.
        if (
          status.state === 'ready'
            ? requestedAtTerminalRevision === terminalRevision
            : requestedAtRevision === revision
        ) {
          acceptedReadId = read.id;
          acceptStatus(status);
        }
      } catch (reason) {
        if (pendingRead !== read || requestedAtRevision !== revision || awaitingStart) return;
        // Give short-lived IPC failures two normal poll intervals. Terminal
        // status events and the overall watchdog remain authoritative.
        if (!isTransientBridgeFailure(reason) || ++transientFailures >= 3) recover();
      } finally {
        clearTimeout(read.timeout);
        if (pendingRead === read) pendingRead = undefined;
      }
    };

    stage = setTimeout(() => {
      if (active && !finished) setView((previous) => ({ ...previous, connecting: true }));
    }, 5_000);
    // A live starting gateway can still be inside its legitimate cold start.
    // A silent bridge should offer recovery sooner.
    stalled = setTimeout(recover, UNRESPONSIVE_BRIDGE_MS);
    deadline = setTimeout(() => {
      expired = true;
      awaitingStart = false;
      retrying = false;
      recover();
    }, GATEWAY_STARTUP_MS + STARTUP_RECOVERY_MS);
    // Keep checking through recovery too: a missed ready event must not leave
    // an otherwise healthy gateway behind a stale terminal snapshot.
    poll = setInterval(() => void refresh(), 800);
    try {
      const subscribe = api.onStatusChanged ?? api.onStatus;
      unsubscribe = subscribe?.call(api, (status) => {
        if (typeof status?.state !== 'string') return;
        revision += 1;
        if (['crashed', 'invalid', 'stopped', 'stopping'].includes(status.state))
          terminalRevision += 1;
        acceptStatus(status);
      });
      // Some bridges can synchronously deliver a cached status during subscribe.
      if (finished) clearWaiting();
    } catch {
      // A missing event bridge still has the lightweight status poll above.
    }
    if (retrying && start) {
      void Promise.resolve()
        .then(() => (active && !finished ? start() : undefined))
        .then((result) => {
          if (!active || finished) return;
          retrying = false;
          setView((previous) => ({ ...previous, retrying: false }));
          if (result && typeof result === 'object' && 'ok' in result && !result.ok) {
            awaitingStart = false;
            recover();
          } else void refresh();
        })
        .catch(() => {
          retrying = false;
          awaitingStart = false;
          recover();
        });
    }
    void refresh();
    return () => {
      active = false;
      clearWaiting();
    };
  }, [api, attempt, dismissed, prepareWorkspace, reveal]);

  if (typeof api?.getStatus !== 'function' || dismissed) return <>{children}</>;
  const revealed = view.phase === 'revealed';
  const mountShell = revealed || (prepareWorkspace && (hydrating || view.phase === 'leaving'));
  return (
    <>
      {mountShell && (
        <WorkspaceBootContext.Provider value={hydrating ? reportReady : null}>
          <div
            className="app-boot-workspace"
            inert={!revealed}
            aria-hidden={!revealed || undefined}
          >
            <Suspense fallback={revealed ? <AppBootSplashFallback language={language} /> : null}>
              {children}
            </Suspense>
          </div>
        </WorkspaceBootContext.Provider>
      )}
      {!revealed && (
        <BootScreen
          language={language}
          view={view}
          onRetry={() => setAttempt((value) => value + 1)}
          onEnter={() => setDismissed(true)}
          onEnterEarly={hydrating && canEnterEarly ? () => reveal('early') : undefined}
        />
      )}
    </>
  );
}
