import { isTransientBridgeFailure, readBridgeStatus } from '../../../shared/lib/bridgeRead';
import {
  GATEWAY_STARTUP_MS,
  STARTUP_RECOVERY_MS,
} from '../../../../electron/shared/startup-budgets';
import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';

type GatewayState =
  'stopped' | 'starting' | 'ready' | 'stopping' | 'restarting' | 'crashed' | 'invalid' | 'unknown';

interface GatewaySnapshot {
  state: string;
  version?: string;
}

interface GatewayAction {
  ok?: boolean;
  name?: string;
  pid?: number | null;
}

// The shipped preload calls this restartOriaCoreGateway. Keep the requested
// restartGateway alias local until it is part of the public preload contract.
interface GatewayBridge {
  getStatus?: () => Promise<GatewaySnapshot>;
  onStatus?: (listener: (status: GatewaySnapshot) => void) => (() => void) | void;
  restartGateway?: () => Promise<GatewayAction | void>;
  restartOriaCoreGateway?: () => Promise<GatewayAction>;
  getHubActionStatus?: (input: { profile: null; name: string; lines: number }) => Promise<{
    running: boolean;
    exitCode: number | null;
    pid?: number | null;
    name?: string;
  }>;
}

const RESTART_MANAGEMENT_EVENT = 'oria-core:gateway-restart-request';
const STATUS_INTERVAL = 15_000;
const ACTION_INTERVAL = 1_000;
const STATES = new Set<GatewayState>([
  'stopped',
  'starting',
  'ready',
  'stopping',
  'restarting',
  'crashed',
  'invalid',
]);

const COPY = {
  zh: {
    title: 'Oria Core 网关',
    states: {
      stopped: '已停止',
      starting: '启动中',
      ready: '运行中',
      stopping: '停止中',
      restarting: '重启中',
      crashed: '已崩溃',
      invalid: '运行异常',
      unknown: '状态不可用',
    },
    manage: '点击管理',
    version: '版本',
    unavailable: '不可用',
    restart: '重启网关',
    confirm: '确认重启',
    cancel: '取消',
    question: '重启 Oria Core 网关？正在进行的操作可能中断。',
    busy: '正在重启…',
    complete: '重启请求已执行，请查看上方网关状态。',
    requested: '已请求重启，暂时无法确认完成状态。',
    unconfirmed: '暂时无法确认重启请求，请先查看网关状态。',
    failed: '网关重启失败。',
    exitCode: '退出码',
    apiUnavailable: '网关管理暂不可用。',
    logs: '打开运行日志',
    logFailed: '无法打开日志。',
  },
  en: {
    title: 'Oria Core gateway',
    states: {
      stopped: 'Stopped',
      starting: 'Starting',
      ready: 'Running',
      stopping: 'Stopping',
      restarting: 'Restarting',
      crashed: 'Crashed',
      invalid: 'Invalid',
      unknown: 'Status unavailable',
    },
    manage: 'Click to manage',
    version: 'Version',
    unavailable: 'Unavailable',
    restart: 'Restart gateway',
    confirm: 'Confirm restart',
    cancel: 'Cancel',
    question: 'Restart the Oria Core gateway? Active operations may be interrupted.',
    busy: 'Restarting…',
    complete: 'Restart request completed. See gateway status above.',
    requested: 'Restart requested. Completion status is unavailable.',
    unconfirmed: 'Could not confirm the request. Check the gateway status first.',
    failed: 'Gateway restart failed.',
    exitCode: 'exit code',
    apiUnavailable: 'Gateway management is unavailable.',
    logs: 'View logs',
    logFailed: 'Unable to open logs.',
  },
};

function getBridge(): GatewayBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
}

function visibleOwner(): HTMLButtonElement | undefined {
  const candidates = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-gateway-status-trigger]')
  ).filter((element) => {
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      const style = window.getComputedStyle(node);
      if (
        node.hidden ||
        node.getAttribute('aria-hidden') === 'true' ||
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse'
      ) {
        return false;
      }
    }
    return true;
  });
  // Prefer a laid-out trigger when both sidebar variants are mounted. The fallback
  // also allows hosts without layout (including jsdom) to manage the gateway.
  return candidates.find((element) => element.getClientRects().length > 0) ?? candidates[0];
}

/**
 * Opens the visible sidebar's inline restart confirmation. This event is a UI
 * request only; every restart still requires the user's explicit confirmation.
 */
export function requestGatewayRestartManagement(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(RESTART_MANAGEMENT_EVENT));
  }
}

export function GatewayStatusDot({
  language,
  className = '',
}: {
  language: string;
  className?: string;
}) {
  const t = COPY[language === 'zh' ? 'zh' : 'en'];
  const [status, setStatus] = useState<{ state: GatewayState; version: string }>({
    state: 'unknown',
    version: '',
  });
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<
    'idle' | 'confirm' | 'busy' | 'complete' | 'requested' | 'unconfirmed' | 'error'
  >('idle');
  const [error, setError] = useState('');
  const [position, setPosition] = useState({ left: 12, top: 12 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const restartRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  const busy = useRef(false);
  const actionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actionController = useRef<AbortController | null>(null);
  const actionDeadline = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dialogId = useId();
  const confirming = phase === 'confirm';
  const bridge = getBridge();
  const canRestart = Boolean(bridge?.restartGateway ?? bridge?.restartOriaCoreGateway);
  const healthy = status.state === 'ready';
  const failed = status.state === 'crashed' || status.state === 'invalid';
  const tooltip =
    language === 'zh'
      ? `Oria Core 网关${t.states[status.state]} · ${t.manage}`
      : `Oria Core gateway ${healthy ? 'is running' : t.states[status.state].toLowerCase()} · ${t.manage}`;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      actionController.current?.abort();
      if (actionDeadline.current !== null) clearTimeout(actionDeadline.current);
      if (actionTimer.current !== null) clearTimeout(actionTimer.current);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    let recheck: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let reading = false;
    let revision = 0;
    let subscribedBridge: GatewayBridge | undefined;
    let unsubscribe: (() => void) | void;
    const acceptStatus = (next: GatewaySnapshot) => {
      if (!active) return;
      clearTimeout(recheck);
      failures = 0;
      setStatus({
        state: STATES.has(next?.state as GatewayState) ? (next.state as GatewayState) : 'unknown',
        version: typeof next?.version === 'string' ? next.version : '',
      });
    };
    const read = async () => {
      if (!active || reading) return;
      const api = getBridge();
      if (subscribedBridge !== api) {
        try {
          unsubscribe?.();
        } catch {
          // A partial bridge must not prevent polling or cleanup.
        }
        unsubscribe = undefined;
        subscribedBridge = api;
        try {
          unsubscribe = api?.onStatus?.((next) => {
            if (!active || subscribedBridge !== api) return;
            revision += 1;
            acceptStatus(next);
          });
        } catch {
          // Older preload versions can still supply status through polling.
        }
      }
      if (!api?.getStatus) return;
      clearTimeout(recheck);
      reading = true;
      const readRevision = revision;
      try {
        const next = await readBridgeStatus(() => api.getStatus!(), 6000, controller.signal);
        if (active && revision === readRevision && api === getBridge()) acceptStatus(next);
      } catch (cause) {
        if (!active || revision !== readRevision || api !== getBridge()) return;
        if (isTransientBridgeFailure(cause) && ++failures < 3) {
          recheck = setTimeout(() => void read(), ACTION_INTERVAL);
        } else {
          setStatus((previous) => ({ ...previous, state: 'unknown' }));
        }
      } finally {
        reading = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), STATUS_INTERVAL);
    return () => {
      active = false;
      controller.abort();
      clearTimeout(recheck);
      clearInterval(timer);
      try {
        unsubscribe?.();
      } catch {
        // Unmounting must remain safe with a partially implemented bridge.
      }
    };
  }, []);

  const close = (restoreFocus = true) => {
    setOpen(false);
    if (!busy.current && confirming) setPhase('idle');
    if (restoreFocus) triggerRef.current?.focus();
  };

  useBrowserViewOcclusion(open);
  useEscapeDismissLayer({ enabled: open, onDismiss: () => close(), priority: 9999 });

  useEffect(() => {
    const onRequest = () => {
      if (visibleOwner() !== triggerRef.current) {
        setOpen(false);
        return;
      }
      setOpen(true);
      if (!busy.current) {
        setError('');
        setPhase('confirm');
      }
    };
    window.addEventListener(RESTART_MANAGEMENT_EVENT, onRequest);
    return () => window.removeEventListener(RESTART_MANAGEMENT_EVENT, onRequest);
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const anchor = triggerRef.current?.getBoundingClientRect();
      const panel = panelRef.current;
      if (!anchor || !panel) return;
      const rect = panel.getBoundingClientRect();
      setPosition({
        left: Math.max(12, Math.min(anchor.left, window.innerWidth - rect.width - 12)),
        top:
          anchor.top < window.innerHeight / 2
            ? Math.min(window.innerHeight - rect.height - 12, anchor.bottom + 8)
            : Math.max(12, anchor.top - rect.height - 10),
      });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePosition);
    if (panelRef.current) observer?.observe(panelRef.current);
    if (triggerRef.current) observer?.observe(triggerRef.current);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      observer?.disconnect();
    };
  }, [open]);

  // Passive focus runs after a closing command palette releases its focus trap.
  useEffect(() => {
    if (!open) return;
    const target = confirming ? confirmRef.current : restartRef.current;
    if (target && !target.disabled) target.focus();
    else panelRef.current?.focus();
  }, [open, confirming]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!panelRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        setOpen(false);
        if (!busy.current) setPhase((previous) => (previous === 'confirm' ? 'idle' : previous));
      }
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);

  const restart = async () => {
    if (busy.current) return;
    const api = getBridge();
    const method = api?.restartGateway ?? api?.restartOriaCoreGateway;
    if (!api || !method) {
      setError(t.apiUnavailable);
      setPhase('error');
      return;
    }
    busy.current = true;
    const controller = new AbortController();
    actionController.current = controller;
    const isCurrent = () => mounted.current && !controller.signal.aborted;
    const finish = (next: 'complete' | 'requested' | 'unconfirmed' | 'error', message = '') => {
      if (!isCurrent()) return;
      controller.abort();
      if (actionDeadline.current !== null) clearTimeout(actionDeadline.current);
      if (actionTimer.current !== null) clearTimeout(actionTimer.current);
      busy.current = false;
      setError(message);
      setPhase(next);
    };
    setError('');
    setPhase('busy');
    let accepted = false;
    actionDeadline.current = setTimeout(
      () => finish(accepted ? 'requested' : 'unconfirmed'),
      GATEWAY_STARTUP_MS + STARTUP_RECOVERY_MS
    );
    try {
      const action = await method.call(api);
      if (!isCurrent()) return;
      if (action?.ok === false) {
        finish('error', t.failed);
        return;
      }
      accepted = true;
      const getActionStatus = api.getHubActionStatus;
      const name = action?.name;
      if (!getActionStatus || !name) {
        finish('requested');
        return;
      }
      let failures = 0;
      const pollAction = async () => {
        if (!isCurrent()) return;
        actionTimer.current = null;
        try {
          const next = await readBridgeStatus(
            () => getActionStatus.call(api, { profile: null, name, lines: 20 }),
            6000,
            controller.signal
          );
          if (!isCurrent()) return;
          failures = 0;
          // The management API indexes by action name. A different process
          // may now own that name, so its exit code cannot confirm our request.
          if (
            (next.name && next.name !== name) ||
            (action.pid != null && next.pid != null && action.pid !== next.pid)
          ) {
            finish('requested');
          } else if (next.running) {
            actionTimer.current = setTimeout(() => void pollAction(), ACTION_INTERVAL);
          } else if (next.exitCode === 0) {
            finish('complete');
          } else if (Number.isInteger(next.exitCode)) {
            finish('error', `${t.failed} (${t.exitCode}: ${next.exitCode})`);
          } else {
            finish('requested');
          }
        } catch (cause) {
          if (!isCurrent()) return;
          if (isTransientBridgeFailure(cause) && ++failures < 3) {
            actionTimer.current = setTimeout(() => void pollAction(), ACTION_INTERVAL);
          } else {
            finish('requested');
          }
        }
      };
      void pollAction();
    } catch (cause) {
      if (isTransientBridgeFailure(cause)) finish('unconfirmed');
      else finish('error', t.failed);
    }
  };

  const viewLogs = async () => {
    try {
      const logger = window.electronAPI?.logger;
      if (!logger?.openLogFile) throw new Error(t.logFailed);
      await logger.openLogFile();
      if (mounted.current) setError('');
    } catch {
      if (mounted.current) setError(t.logFailed);
    }
  };

  return (
    <>
      <style>{`
        @keyframes oria-core-gateway-breathe { 0%, 100% { opacity: .7; } 50% { opacity: 1; } }
        @keyframes oria-core-gateway-pulse { 0%, 100% { opacity: .5; } 50% { opacity: 1; } }
        .oria-core-gateway-dot-ready { animation: oria-core-gateway-breathe 4s ease-in-out infinite; }
        .oria-core-gateway-dot-attention { animation: oria-core-gateway-pulse 2.4s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) {
          .oria-core-gateway-dot-ready, .oria-core-gateway-dot-attention { animation: none; }
        }
        .reduce-motion .oria-core-gateway-dot-ready,
        .reduce-motion .oria-core-gateway-dot-attention { animation: none; }
      `}</style>
      <button
        ref={triggerRef}
        type="button"
        data-gateway-status-trigger="true"
        data-gateway-state={status.state}
        title={open ? undefined : tooltip}
        aria-label={tooltip}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => (open ? close() : setOpen(true))}
        className={`no-drag flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus motion-reduce:transition-none ${
          healthy
            ? 'hover:bg-control-hover'
            : failed
              ? 'bg-danger/5 hover:bg-danger/10'
              : 'bg-warning/5 hover:bg-warning/10'
        } ${className}`}
      >
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 rounded-full ${
            healthy
              ? 'oria-core-gateway-dot-ready bg-success'
              : `oria-core-gateway-dot-attention ${failed ? 'bg-danger' : 'bg-warning'}`
          }`}
        />
      </button>
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            id={dialogId}
            role="dialog"
            aria-label={t.title}
            aria-modal="false"
            aria-busy={phase === 'busy'}
            tabIndex={-1}
            data-gateway-status-popover="true"
            className="no-drag fixed z-[10000] max-h-[calc(100vh-24px)] w-[256px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-2xl border border-border-subtle surface-floating p-3 text-text-200 shadow-popover outline-none"
            style={{ left: position.left, top: position.top }}
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-xs font-medium">{t.title}</h2>
              <span
                className={`text-[11px] ${healthy ? 'text-success' : failed ? 'text-danger' : 'text-warning'}`}
              >
                {t.states[status.state]}
              </span>
            </div>
            <p className="mt-1.5 text-[11px] text-text-400">
              {t.version} · {status.version || t.unavailable}
            </p>
            {confirming ? (
              <div className="mt-3 border-t border-border-subtle pt-2.5">
                <p className="text-xs leading-5 text-text-300">{t.question}</p>
                <div className="mt-2 flex gap-2">
                  <button
                    ref={confirmRef}
                    type="button"
                    disabled={!canRestart}
                    onClick={() => void restart()}
                    className="rounded-lg bg-warning/10 px-2.5 py-1.5 text-xs text-warning hover:bg-warning/15 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {t.confirm}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPhase('idle')}
                    className="rounded-lg px-2.5 py-1.5 text-xs hover:bg-control-hover"
                  >
                    {t.cancel}
                  </button>
                </div>
                {!canRestart && <p className="mt-2 text-xs text-text-400">{t.apiUnavailable}</p>}
              </div>
            ) : (
              <button
                ref={restartRef}
                type="button"
                disabled={!canRestart || phase === 'busy'}
                onClick={() => {
                  setError('');
                  setPhase('confirm');
                }}
                className="mt-3 w-full rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {phase === 'busy' ? t.busy : t.restart}
              </button>
            )}
            <button
              type="button"
              onClick={() => void viewLogs()}
              className="mt-1 w-full rounded-lg px-2 py-1.5 text-left text-xs text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
            >
              {t.logs}
            </button>
            <div aria-live="polite" className="text-[11px] leading-5">
              {phase === 'busy' && <p className="mt-2 text-text-400">{t.busy}</p>}
              {phase === 'complete' && <p className="mt-2 text-text-400">{t.complete}</p>}
              {phase === 'unconfirmed' && <p className="mt-2 text-text-400">{t.unconfirmed}</p>}
              {phase === 'requested' && <p className="mt-2 text-text-400">{t.requested}</p>}
              {error && (
                <p role="alert" className="mt-2 text-danger">
                  {error}
                </p>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
