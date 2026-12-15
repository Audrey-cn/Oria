import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// 不可复用原因：无源码形态（browser tab 仅存在于 minified bundle；证据 = 右栏契约 §1.1
// `thread.sidePanel.openBrowserTab` E1 逐字 + tab 集枚举含 browser，见
// docs/codex-alignment/2026-08-24-right-sidebar-contract.md）。
import type { BrowserViewWorkspaceApi } from '../../../types/electron-api-features';
import { AnimatePresence } from 'motion/react';
import { Globe2, ChevronDown, ChevronUp, X } from 'lucide-react';
import {
  useBrowserViewOcclusion,
  useIsBrowserViewOccluded,
} from '../../../shared/lib/browserViewOcclusion';
import { isHttpOrHttpsUrl } from '../../../shared/lib/artifactPreviewKind';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import { copyText } from '../../../shared/utils';
import {
  getBrowserSubagentApi,
  type BrowserSubagentSessionSummary,
} from '../../../shared/types/browser-subagent';
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { BotSurfaceVisibleContext } from '../../bot-shell';
import type { OriaCoreResolvedPreviewTarget } from '../model/desktop-workspace-state';
import { useOriaCorePreviewConsole } from '../hooks/useOriaCorePreviewConsole';
import { PreviewConsole } from './PreviewConsole';
import { ConsoleErrorAction } from './ConsoleErrorAction';
import { OriaCorePreviewBoundsGate, openOriaCoreUrlPreview } from './OriaCoreDesktopWorkspace';

import { previewCopy, viewportPresets } from '../../../widgets/detail-panel';
import type {
  BrowserPlaywrightEvent,
  PreviewTabItem,
  ViewportPreset,
} from '../../../widgets/detail-panel';
import { PreviewToolbar, PreviewBrowserEventStrip } from '../../../widgets/detail-panel';
import { useOriaCoreBrowserEvidence } from '../hooks/useOriaCoreBrowserEvidence';
import { useOriaCoreAnnotation } from '../hooks/useOriaCoreAnnotation';
import { AnnotationOverlay } from './AnnotationOverlay';

type BrowserToolbarActions = NonNullable<Parameters<typeof PreviewToolbar>[0]['browserActions']>;

// ── Helpers ─────────────────────────────────────────────

function normalizeUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) return trimmed;
  if (/^(?:localhost|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(trimmed)) return `http://${trimmed}`;
  // Preserve local preview routes and explicit non-hierarchical URLs.
  if (/^(?:\/|\.\.?\/)/.test(trimmed)) return trimmed;
  if (!/\s/.test(trimmed) && /^[\w.-]+(?::\d+)?(?:[/?#].*)?$/.test(trimmed)) {
    if (trimmed.includes('.') || /^[\w-]+:\d+(?:[/?#]|$)/.test(trimmed)) {
      return `http://${trimmed}`;
    }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) return trimmed;
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

function isConsoleUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'file:' || protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function browserContentBounds(node: HTMLElement) {
  const full = node.getBoundingClientRect();
  const scrollport = node.closest('[data-oria-core-browser-scrollport]')?.getBoundingClientRect();
  const left = Math.max(0, full.left, scrollport?.left ?? 0);
  const top = Math.max(0, full.top, scrollport?.top ?? 0);
  const right = Math.min(full.right, scrollport?.right ?? full.right, window.innerWidth);
  const bottom = Math.min(full.bottom, scrollport?.bottom ?? full.bottom, window.innerHeight);
  if (right <= left || bottom <= top) return { bounds: null };
  const visualViewport = window.visualViewport;
  const bounds = {
    x: left + (visualViewport?.offsetLeft ?? 0),
    y: top + (visualViewport?.offsetTop ?? 0),
    width: right - left,
    height: bottom - top,
  };
  const clipped = left > full.left || top > full.top || right < full.right || bottom < full.bottom;
  return {
    bounds,
    ...(clipped
      ? {
          viewport: {
            width: full.width,
            height: full.height,
            offsetX: full.left - left,
            offsetY: full.top - top,
          },
        }
      : {}),
  };
}

function readScopedZoom(scopeId: string): number | null {
  try {
    const stored = readMigratedStorageItem(
      `oria:browser-zoom:${scopeId}`,
      `browser-zoom:${scopeId}`,
      sessionStorage
    );
    const factor = stored === null ? NaN : Number(stored);
    return Number.isFinite(factor) && factor >= 0.5 && factor <= 2 ? factor : null;
  } catch {
    return null;
  }
}

// ── BrowserView host (bounds management) ────────────────

function BrowserViewHost({
  sessionId,
  tabId,
  url,
  previewVisible,
  zoomFactor,
  interactive,
  requestNonce,
  shouldBootstrapWhenHidden = false,
  onUrlChanged,
  onReady,
  onError,
}: {
  sessionId: string;
  tabId: string;
  url: string;
  previewVisible: boolean;
  zoomFactor: number;
  interactive: boolean;
  requestNonce: number;
  shouldBootstrapWhenHidden?: boolean;
  onUrlChanged?(url: string): void;
  onReady?(): void;
  onError?(message: string | null): void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const isSurfaceVisible = useContext(BotSurfaceVisibleContext);
  const isOccluded = useIsBrowserViewOccluded();
  const scopeId = `oria-core-preview:${sessionId}:${tabId}`;
  const readyRef = useRef(false);
  const openedScopeRef = useRef<string | null>(null);
  const openedNonceRef = useRef<number | null>(null);
  const settingsRef = useRef({ zoomFactor, interactive });
  settingsRef.current = { zoomFactor, interactive };
  const hostLifetimeRef = useRef({ epoch: 0, active: false });
  useLayoutEffect(() => {
    const lifetime = hostLifetimeRef.current;
    lifetime.epoch += 1;
    lifetime.active = true;
    return () => {
      lifetime.epoch += 1;
      lifetime.active = false;
    };
  }, [scopeId]);

  const boundsSync = useMemo(
    () => ({ scopeId, frame: null as number | null, lastLayout: null as string | null }),
    [scopeId]
  );
  const cancelBoundsFrame = useCallback(() => {
    if (boundsSync.frame !== null) cancelAnimationFrame(boundsSync.frame);
    boundsSync.frame = null;
  }, [boundsSync]);

  const showBounds = useCallback(() => {
    if (boundsSync.frame !== null || !hostLifetimeRef.current.active) return;
    const epoch = hostLifetimeRef.current.epoch;
    const current = () => hostLifetimeRef.current.active && hostLifetimeRef.current.epoch === epoch;
    boundsSync.frame = requestAnimationFrame(() => {
      boundsSync.frame = null;
      const node = hostRef.current;
      if (!node || !current()) return;
      const layout = browserContentBounds(node);
      const layoutKey = JSON.stringify(layout);
      if (layoutKey === boundsSync.lastLayout) return;
      boundsSync.lastLayout = layoutKey;
      void window.electronAPI.browserView
        ?.setBounds({ scopeId, ...layout })
        .then((result) => {
          if (current() && !result.ok) {
            boundsSync.lastLayout = null;
            onError?.(result.error || 'Unable to position browser.');
          }
        })
        .catch((error) => {
          if (current()) {
            boundsSync.lastLayout = null;
            onError?.(String(error));
          }
        });
    });
  }, [scopeId, onError, boundsSync]);

  const hideBounds = useCallback(() => {
    // Native views sit above DOM overlays: hiding must never wait for a frame.
    cancelBoundsFrame();
    boundsSync.lastLayout = null;
    const epoch = hostLifetimeRef.current.epoch;
    void window.electronAPI.browserView?.setBounds({ scopeId, bounds: null }).catch((error) => {
      if (hostLifetimeRef.current.active && hostLifetimeRef.current.epoch === epoch)
        onError?.(String(error));
    });
  }, [scopeId, onError, cancelBoundsFrame, boundsSync]);

  const gate = useMemo(
    () => new OriaCorePreviewBoundsGate(hideBounds, showBounds),
    [hideBounds, showBounds]
  );
  useLayoutEffect(() => {
    gate.setVisible(isSurfaceVisible && previewVisible && !isOccluded);
  }, [gate, isSurfaceVisible, previewVisible, isOccluded]);

  useEffect(() => {
    const api = window.electronAPI.browserView;
    let disposed = false;
    const unsubscribe = api?.onUrlChanged?.((event) => {
      if (!disposed && event.scopeId === scopeId) onUrlChanged?.(event.url);
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [scopeId, onUrlChanged]);

  // Opening is independent from overlay visibility: closing an overlay must
  // restore the existing native view, without navigating or losing its state.
  const shouldOpen = previewVisible || shouldBootstrapWhenHidden;
  useLayoutEffect(() => {
    const api = window.electronAPI.browserView;
    if (!api || !shouldOpen) return;
    const generation = gate.beginOpen();
    readyRef.current = false;
    const reportError = (message: string | null) => {
      if (!gate.isCurrent(generation)) return;
      onError?.(message);
      if (message) gate.fail(generation);
    };
    void (async () => {
      // Mount/reveal is idempotent; explicit address submissions must navigate
      // even when returning to a previously requested URL after an in-page link.
      const requestApi =
        openedScopeRef.current === scopeId &&
        openedNonceRef.current !== requestNonce &&
        api.navigate
          ? { open: api.navigate }
          : api;
      const opened = await openOriaCoreUrlPreview(requestApi, scopeId, url, () => {}, reportError);
      if (!gate.isCurrent(generation)) return;
      if (!opened) {
        openedScopeRef.current = null;
        return;
      }
      openedScopeRef.current = scopeId;
      openedNonceRef.current = requestNonce;
      const zoom = await api.setZoom?.({ scopeId, zoomFactor: settingsRef.current.zoomFactor });
      if (!gate.isCurrent(generation)) return;
      if (zoom && !zoom.ok) throw new Error(zoom.error || 'Unable to set browser zoom.');
      const mode = await api.setInteractive?.({
        scopeId,
        interactive: settingsRef.current.interactive,
      });
      if (!gate.isCurrent(generation)) return;
      if (mode && !mode.ok) throw new Error(mode.error || 'Unable to set browser interaction.');
      readyRef.current = true;
      gate.markReady(generation);
      onReady?.();
    })().catch((error) => reportError(error instanceof Error ? error.message : String(error)));
    return () => {
      readyRef.current = false;
      // Late completions cannot reattach a closed tab or a previous session.
      gate.invalidate(generation);
    };
  }, [gate, scopeId, url, onError, onReady, shouldOpen, requestNonce]);

  useEffect(() => {
    const api = window.electronAPI.browserView;
    if (!readyRef.current || !api) return;
    let disposed = false;
    void api
      .setZoom?.({ scopeId, zoomFactor })
      .then((result) => {
        if (!disposed && !result.ok) onError?.(result.error || 'Unable to set browser zoom.');
      })
      .catch((error) => {
        if (!disposed) onError?.(String(error));
      });
    return () => {
      disposed = true;
    };
  }, [scopeId, zoomFactor, onError]);

  useEffect(() => {
    const api = window.electronAPI.browserView;
    if (!readyRef.current || !api) return;
    let disposed = false;
    void api
      .setInteractive?.({ scopeId, interactive })
      .then((result) => {
        if (!disposed && !result.ok)
          onError?.(result.error || 'Unable to set browser interaction.');
      })
      .catch((error) => {
        if (!disposed) onError?.(String(error));
      });
    return () => {
      disposed = true;
    };
  }, [scopeId, interactive, onError]);

  useLayoutEffect(() => {
    const node = hostRef.current;
    if (!node) return;
    const reportBounds = () => gate.reportBounds();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reportBounds);
    observer?.observe(node);
    if (node.parentElement) observer?.observe(node.parentElement);
    const scrollport = node.closest('[data-oria-core-browser-scrollport]');
    if (scrollport) observer?.observe(scrollport);
    // The workspace grid can move the pane while its own width stays fixed.
    const workspaceSlot = node.closest('[data-shell-right-surface-slot]');
    if (workspaceSlot) observer?.observe(workspaceSlot);
    const unsubscribeZoom = window.electronAPI?.zoom?.onChanged?.(() => {
      // The same CSS rectangle maps to different native bounds at a new UI scale.
      boundsSync.lastLayout = null;
      reportBounds();
    });
    window.addEventListener('resize', reportBounds);
    window.addEventListener('scroll', reportBounds, true);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', reportBounds);
    viewport?.addEventListener('scroll', reportBounds);
    reportBounds();
    return () => {
      observer?.disconnect();
      unsubscribeZoom?.();
      cancelBoundsFrame();
      window.removeEventListener('resize', reportBounds);
      window.removeEventListener('scroll', reportBounds, true);
      viewport?.removeEventListener('resize', reportBounds);
      viewport?.removeEventListener('scroll', reportBounds);
    };
  }, [gate, cancelBoundsFrame, boundsSync]);

  return (
    <div
      ref={hostRef}
      data-oria-core-browser-view={url}
      data-browser-view-occluded={isOccluded || undefined}
      className="relative h-full min-h-0 w-full bg-panel"
    />
  );
}

// ── Error overlay ───────────────────────────────────────

function browserRecoveryMessage(message: string, language: 'zh' | 'en') {
  const zh = language === 'zh';
  if (
    /ERR_(?:NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|CONNECTION_\w+|TIMED_OUT|NETWORK_CHANGED|ADDRESS_UNREACHABLE|PROXY_CONNECTION_FAILED)\b/i.test(
      message
    )
  ) {
    return zh
      ? '暂时无法连接到此网站，请检查网址或网络后重试。'
      : 'Could not reach this site. Check the address or your connection and try again.';
  }
  if (/ERR_(?:CERT_\w+|SSL_\w+)\b/i.test(message)) {
    return zh
      ? '无法建立安全连接，请检查网址，或在系统浏览器中查看。'
      : 'Could not connect securely. Check the address or open it in your system browser.';
  }
  if (/Unable to position browser/i.test(message)) {
    return zh
      ? '暂时无法显示页面，可以重新加载。'
      : 'Could not display the page. You can reload it.';
  }
  if (/Browser control handoff (?:failed|unavailable)/i.test(message)) {
    return zh
      ? '暂时无法切换浏览器控制权，请重试。'
      : 'Could not switch browser control. Try again.';
  }
  if (/ERR_\w+|Browser navigation (?:failed|is unavailable)/i.test(message)) {
    return zh ? '暂时无法加载此页面。' : 'Could not load this page.';
  }
  return undefined;
}

function ErrorOverlay({
  message,
  language,
  onReload,
  onDismiss,
  onOpenExternal,
}: {
  message: string;
  language: 'zh' | 'en';
  onReload: () => void;
  onDismiss: () => void;
  onOpenExternal?: () => void;
}) {
  const zh = language === 'zh';
  const actionClass =
    'rounded-md px-2 py-1 text-text-300 hover:bg-control-hover hover:text-text-100';
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border-subtle bg-panel px-3 py-2 text-xs leading-5">
      <span role="alert" className="min-w-0 flex-1 text-text-300">
        {browserRecoveryMessage(message, language) ??
          (zh ? '暂时无法加载此页面。' : 'Could not load this page.')}
      </span>
      <button type="button" className={`bg-control ${actionClass}`} onClick={onReload}>
        {zh ? '重新加载' : 'Reload'}
      </button>
      {onOpenExternal && (
        <button type="button" className={actionClass} onClick={onOpenExternal}>
          {zh ? '在系统浏览器中打开' : 'Open in System Browser'}
        </button>
      )}
      <button type="button" className={actionClass} onClick={onDismiss}>
        {zh ? '关闭' : 'Dismiss'}
      </button>
    </div>
  );
}

// ── Main component ──────────────────────────────────────

export interface OriaCoreBrowserTabProps {
  sessionId: string;
  /** strip tab id —— scope 隔离与控制台/读页按 tab 寻址的键（B1 宿主化）。 */
  tabId: string;
  language: 'zh' | 'en';
  /** Optional initial URL target (from preview.open action). */
  target?: Extract<OriaCoreResolvedPreviewTarget, { kind: 'url' }>;
  suggestedUrls?: ReadonlyArray<string | { label: string; url: string }>;
  /** Whether the panel is visible (for BrowserView bounds gating). */
  previewVisible?: boolean;
  /**
   * When true, the browser host process is pre-bootstrapped even when the panel
   * is not visible (bounds=null, invisible but the process is warm).
   * Mirrors Codex shouldBootstrapWhenHidden behavior — switching back to the
   * browser tab shows the page instantly instead of cold-starting.
   */
  shouldBootstrapWhenHidden?: boolean;
  /** Called when the BrowserView navigates to a new URL (for parent state sync). */
  onNavigateUrl?(url: string): void;
  /**
   * Receives evidence summaries (screenshot / context / URL / annotation) —
   * surfaced by the parent shell as composer context chips.
   */
  onScreenshotCopied?: () => void;
  onBrowserEvidence?(summary: string, attachmentPaths?: string[], thumbnailUrl?: string): void;
  /** Error-only handoff to the composer; separate from evidence attachments. */
  onSendToAI?(summary: string): void;
}

export function OriaCoreBrowserTab({
  sessionId,
  tabId,
  language,
  target,
  suggestedUrls,
  previewVisible = true,
  shouldBootstrapWhenHidden = false,
  onNavigateUrl,
  onScreenshotCopied,
  onBrowserEvidence,
  onSendToAI,
}: OriaCoreBrowserTabProps) {
  const scopeId = `oria-core-preview:${sessionId}:${tabId}`;
  const consoleController = useOriaCorePreviewConsole(scopeId);
  const clearConsole = consoleController.clear;

  // ── URL / navigation state ──
  const [url, setUrl] = useState(target?.url ?? '');
  const [requestedUrl, setRequestedUrl] = useState(target?.url ?? '');
  const activeUrlRef = useRef(target?.url ?? '');
  const scopeRef = useRef(scopeId);
  const mountedRef = useRef(true);
  const navigationEpochRef = useRef(0);
  const hostReadyRef = useRef(false);
  const [requestNonce, setRequestNonce] = useState(0);
  scopeRef.current = scopeId;
  const onNavigateRef = useRef(onNavigateUrl);
  onNavigateRef.current = onNavigateUrl;
  const targetRef = useRef(target);
  targetRef.current = target;
  const [displayUrl, setDisplayUrl] = useState(target?.url ?? '');
  const [isLoading, setIsLoading] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [navigation, setNavigation] = useState({ canGoBack: false, canGoForward: false });
  const [status, setStatusNotice] = useState<{ message: string } | null>(null);
  const setStatus = useCallback((message: string) => {
    setStatusNotice(message ? { message } : null);
  }, []);
  const reportStatusError = useCallback(
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      setStatus(
        browserRecoveryMessage(message, language) ??
          (language === 'zh'
            ? '浏览器暂时无法完成此操作，请重试。'
            : 'The browser could not complete this action. Try again.')
      );
    },
    [language, setStatus]
  );
  useEffect(() => {
    if (!status) return;
    const timeout = window.setTimeout(() => setStatusNotice(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [status]);
  const [toast, setToast] = useState<{ message: string } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timeout);
  }, [toast]);
  const [annotationSnapshot, setAnnotationSnapshot] = useState<{
    url: string;
    dataUrl: string;
    width: number;
    height: number;
    zoomFactor: number;
  } | null>(null);
  const annotationActiveRef = useRef(false);
  const annotationRequestRef = useRef(0);
  const [isPickingElement, setIsPickingElement] = useState(false);
  const activePickerRef = useRef<{ stop: () => void } | null>(null);
  const stopPickingElement = useCallback(() => {
    const picker = activePickerRef.current;
    if (!picker) return;
    activePickerRef.current = null;
    picker.stop();
    setIsPickingElement(false);
  }, []);
  const paneRef = useRef<HTMLDivElement>(null);
  const explicitZoomRef = useRef(readScopedZoom(scopeId) !== null);
  const loadingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── PreviewToolbar state ──
  const [viewport, setViewport] = useState<ViewportPreset>(
    () => viewportPresets[0] // default: responsive
  );
  const [audioMuted, setAudioMuted] = useState(false);
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  const devToolsPending = useRef(false);
  useEffect(() => {
    setDevToolsOpen(false);
    setAudioMuted(false);
  }, [scopeId]);
  const [toolbarPopover, setToolbarPopover] = useState<BrowserToolbarActions['popover']>(null);
  const [popoverBackdrop, setPopoverBackdrop] = useState<{ url: string; dataUrl: string } | null>(
    null
  );
  const popoverCaptureSeqRef = useRef(0);
  const toolbarPopoverRef = useRef(toolbarPopover);
  toolbarPopoverRef.current = toolbarPopover;
  const popoverBackdropRef = useRef(popoverBackdrop);
  popoverBackdropRef.current = popoverBackdrop;
  const [consoleExpanded, setConsoleExpanded] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(() => readScopedZoom(scopeId) ?? 0.85);
  const [pageMeta, setPageMeta] = useState<BrowserViewPageMetaEvent | null>(null);
  const [downloads, setDownloads] = useState<BrowserViewDownloadEvent[]>([]);
  const [agentEvents, setAgentEvents] = useState<BrowserPlaywrightEvent[]>([]);
  const [agentActivity, setAgentActivity] = useState<BrowserAgentActivityEvent | null>(null);
  const [pausedSubagents, setPausedSubagents] = useState<BrowserSubagentSessionSummary[]>([]);
  const [subagentAction, setSubagentAction] = useState<string>();
  const [controlOwner, setControlOwner] = useState<'agent' | 'user'>('agent');
  const [controlPending, setControlPending] = useState(false);
  const [isFindOpen, setIsFindOpen] = useState(false);
  const [findScope, setFindScope] = useState(scopeId);
  const [findText, setFindText] = useState('');
  const findInputRef = useRef<HTMLInputElement>(null);
  const lifetimeRef = useRef(0);
  const findActiveRef = useRef(false);
  const controlRequestRef = useRef(0);
  const controlRevisionRef = useRef(0);

  const currentUrl = url || undefined;
  useEffect(() => {
    return () => {
      popoverCaptureSeqRef.current += 1;
    };
  }, [scopeId]);
  const handleToolbarPopoverChange = useCallback(
    (next: BrowserToolbarActions['popover']) => {
      popoverCaptureSeqRef.current += 1;
      if (next === null) {
        setToolbarPopover(null);
        setPopoverBackdrop(null);
        return;
      }
      stopPickingElement();
      const captureFrame = (window.electronAPI?.browserView as BrowserViewWorkspaceApi | undefined)
        ?.captureFrame;
      if (
        toolbarPopoverRef.current !== null ||
        !currentUrl ||
        !captureFrame ||
        popoverBackdropRef.current?.url === currentUrl
      ) {
        setToolbarPopover(next);
        return;
      }
      const seq = popoverCaptureSeqRef.current;
      const targetUrl = currentUrl;
      const targetScope = scopeId;
      void Promise.race([
        captureFrame({ scopeId: targetScope }).catch(() => null),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 180)),
      ]).then((result) => {
        if (popoverCaptureSeqRef.current !== seq) return;
        if (result?.ok && result.imageDataUrl) {
          setPopoverBackdrop({ url: targetUrl, dataUrl: result.imageDataUrl });
        }
        setToolbarPopover(next);
      });
    },
    [currentUrl, scopeId, stopPickingElement]
  );
  const showConsole = consoleExpanded || consoleController.entries.length > 0 || isConsoleUrl(url);
  const hasUrl = !!currentUrl;

  const { canGoBack, canGoForward } = navigation;

  useEffect(() => {
    const api = getBrowserSubagentApi();
    let active = true;
    const updated = new Set<string>();
    setPausedSubagents([]);
    setSubagentAction(undefined);
    const unsubscribe = api?.onSubagentStateChanged?.((session) => {
      if (!active || session.parentSessionId !== sessionId) return;
      updated.add(session.browserSessionId);
      setPausedSubagents((current) => {
        const remaining = current.filter(
          (item) => item.browserSessionId !== session.browserSessionId
        );
        return session.status === 'paused_for_user' ? [...remaining, session] : remaining;
      });
    });
    void api
      ?.getSubagentSessions?.()
      .then((sessions) => {
        if (!active) return;
        const initial = sessions.filter(
          (session) =>
            session.parentSessionId === sessionId &&
            session.status === 'paused_for_user' &&
            !updated.has(session.browserSessionId)
        );
        setPausedSubagents((current) => [...current, ...initial]);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [sessionId]);

  const handleSubagentAction = async (browserSessionId: string, action: 'takeOver' | 'resume') => {
    if (subagentAction) return;
    const lifetime = lifetimeRef.current;
    const current = () =>
      mountedRef.current && scopeRef.current === scopeId && lifetimeRef.current === lifetime;
    setSubagentAction(browserSessionId);
    setStatus('');
    try {
      const api = getBrowserSubagentApi();
      const result = await (action === 'takeOver'
        ? api?.takeOver?.({ browserSessionId })
        : api?.resumeSubagent?.({ browserSessionId, scopeId }));
      if (!result?.ok)
        throw new Error(
          result?.error || (language === 'zh' ? '浏览器操作不可用' : 'Browser action unavailable.')
        );
    } catch (error) {
      if (current()) reportStatusError(error);
    } finally {
      if (current()) setSubagentAction(undefined);
    }
  };

  // ── Active title derivation ──
  const activeTitle = useMemo(() => {
    if (!currentUrl) return '';
    if (pageMeta?.url === currentUrl && pageMeta.title) return pageMeta.title;
    try {
      return new URL(currentUrl).hostname;
    } catch {
      return currentUrl;
    }
  }, [currentUrl, pageMeta]);

  // Page load timeout protection (10s).
  const startLoadingTimeout = useCallback(() => {
    if (loadingTimeoutRef.current) clearTimeout(loadingTimeoutRef.current);
    loadingTimeoutRef.current = setTimeout(() => {
      setIsLoading(false);
      loadingTimeoutRef.current = null;
    }, 10_000);
  }, []);

  const clearLoadingTimeout = useCallback(() => {
    if (loadingTimeoutRef.current) {
      clearTimeout(loadingTimeoutRef.current);
      loadingTimeoutRef.current = null;
    }
  }, []);

  // Cleanup timers on unmount.
  useEffect(() => {
    return () => {
      annotationRequestRef.current += 1;
      if (loadingTimeoutRef.current) clearTimeout(loadingTimeoutRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    mountedRef.current = true;
    hostReadyRef.current = false;
    navigationEpochRef.current += 1;
    lifetimeRef.current += 1;
    controlRequestRef.current += 1;
    controlRevisionRef.current += 1;
    setPageMeta(null);
    setDownloads([]);
    setAgentActivity(null);
    setAgentEvents([]);
    setControlOwner('agent');
    setControlPending(false);
    setViewport(viewportPresets[0]);
    setToolbarPopover(null);
    setConsoleExpanded(false);
    setIsFindOpen(false);
    setFindText('');
    const storedZoom = readScopedZoom(scopeId);
    explicitZoomRef.current = storedZoom !== null;
    setZoomLevel(storedZoom ?? 0.85);
    const nextUrl = targetRef.current?.url ?? '';
    activeUrlRef.current = nextUrl;
    setUrl(nextUrl);
    setRequestedUrl(nextUrl);
    setDisplayUrl(nextUrl);
    setNavigation({ canGoBack: false, canGoForward: false });
    setOpenError(null);
    setIsLoading(false);
    if (loadingTimeoutRef.current) clearTimeout(loadingTimeoutRef.current);
    loadingTimeoutRef.current = null;
    setStatus('');
    setToast(null);
    setIsPickingElement(false);
    setAnnotationSnapshot(null);
    annotationRequestRef.current += 1;
    return () => {
      mountedRef.current = false;
      const picker = activePickerRef.current;
      activePickerRef.current = null;
      picker?.stop();
      navigationEpochRef.current += 1;
      lifetimeRef.current += 1;
    };
  }, [scopeId, setStatus]); // Target changes within a scope are handled below.

  useLayoutEffect(() => {
    const node = paneRef.current;
    if (!node) return;
    const measure = () => {
      const width = node.getBoundingClientRect().width;
      if (!annotationActiveRef.current && !explicitZoomRef.current && width > 0)
        setZoomLevel(width < 680 ? 0.85 : 1);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [scopeId]);

  const handleNavigate = useCallback(
    (rawUrl: string) => {
      const normalized = normalizeUrl(rawUrl);
      if (!normalized) return;
      clearConsole();
      navigationEpochRef.current += 1;
      hostReadyRef.current = false;
      activeUrlRef.current = normalized;
      setUrl(normalized);
      setPageMeta(null);
      setRequestedUrl(normalized);
      setRequestNonce((nonce) => nonce + 1);
      setDisplayUrl(normalized);
      setIsLoading(true);
      startLoadingTimeout();
      setOpenError(null);
      setStatus('');
      onNavigateRef.current?.(normalized);
    },
    [startLoadingTimeout, clearConsole, setStatus]
  );

  useEffect(() => {
    if (target?.url && target.url !== activeUrlRef.current) handleNavigate(target.url);
  }, [target?.url, handleNavigate]);

  const handleUrlChanged = useCallback(
    (changedUrl: string) => {
      if (!mountedRef.current) return;
      if (!changedUrl || changedUrl === 'about:blank') return;
      const changed = activeUrlRef.current !== changedUrl;
      navigationEpochRef.current += 1;
      activeUrlRef.current = changedUrl;
      setUrl(changedUrl);
      setDisplayUrl(changedUrl);
      setIsLoading(false);
      clearLoadingTimeout();
      if (changed) {
        setPageMeta(null);
        onNavigateRef.current?.(changedUrl);
      }
    },
    [clearLoadingTimeout]
  );

  const handleError = useCallback(
    (message: string | null) => {
      setIsLoading(false);
      clearLoadingTimeout();
      setOpenError(message);
    },
    [clearLoadingTimeout]
  );

  const syncNavigation = useCallback(
    (state: {
      url: string;
      canGoBack: boolean;
      canGoForward: boolean;
      isLoading: boolean;
      title?: string;
      faviconUrl?: string;
    }) => {
      // Loading snapshots can still describe the previous document. Keep the
      // submitted address for retry until a URL commit or the ready-state read.
      if (!hostReadyRef.current && state.url !== activeUrlRef.current) return;
      handleUrlChanged(state.url);
      if (state.title !== undefined || state.faviconUrl !== undefined) {
        setPageMeta((current) => ({
          scopeId,
          url: state.url,
          title: state.title ?? (current?.url === state.url ? current.title : ''),
          faviconUrl:
            state.faviconUrl ?? (current?.url === state.url ? current.faviconUrl : undefined),
          isLoading: state.isLoading,
        }));
      }
      setNavigation({ canGoBack: state.canGoBack, canGoForward: state.canGoForward });
      setIsLoading(state.isLoading);
    },
    [handleUrlChanged, scopeId]
  );

  const readNavigation = useCallback(() => {
    const api = window.electronAPI.browserView;
    if (!api?.getNavigationState) return;
    const request = ++navigationEpochRef.current;
    const current = () =>
      mountedRef.current && scopeRef.current === scopeId && request === navigationEpochRef.current;
    void api
      .getNavigationState({ scopeId })
      .then((result) => {
        if (!current()) return;
        if (result.ok && result.state) syncNavigation(result.state);
        else handleError(result.error || 'Unable to read browser navigation.');
      })
      .catch((error) => {
        if (current()) handleError(String(error));
      });
  }, [scopeId, syncNavigation, handleError]);

  const handleHostReady = useCallback(() => {
    hostReadyRef.current = true;
    readNavigation();
    void window.electronAPI.browserView
      ?.getAudioMuted?.({ scopeId })
      .then((result) => {
        if (scopeRef.current === scopeId && result.ok) setAudioMuted(!!result.audioMuted);
      })
      .catch((error) => handleError(String(error)));
  }, [readNavigation, scopeId, handleError]);
  const handleHostError = useCallback(
    (message: string | null) => {
      if (message) hostReadyRef.current = false;
      handleError(message);
    },
    [handleError]
  );

  useEffect(() => {
    const api = window.electronAPI.browserView;
    let disposed = false;
    const unsubscribe = api?.onNavigationStateChanged?.((state) => {
      if (!disposed && state.scopeId === scopeId && scopeRef.current === scopeId)
        syncNavigation(state);
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [scopeId, syncNavigation]);

  useEffect(() => {
    let disposed = false;
    const api = window.electronAPI.browserView;
    const unsubscribeMeta = api?.onPageMeta?.((event) => {
      if (disposed || event.scopeId !== scopeId || scopeRef.current !== scopeId) return;
      if (!hostReadyRef.current && event.url !== activeUrlRef.current) return;
      handleUrlChanged(event.url);
      setPageMeta(event);
      setIsLoading(event.isLoading);
      if (event.isLoading) startLoadingTimeout();
    });
    const updatedDownloadIds = new Set<string>();
    const lifetime = lifetimeRef.current;
    const current = () =>
      !disposed && scopeRef.current === scopeId && lifetimeRef.current === lifetime;
    const unsubscribeDownloads = api?.onDownloadUpdated?.((event) => {
      if (!current() || event.scopeId !== scopeId) return;
      updatedDownloadIds.add(event.downloadId);
      setDownloads((current) =>
        [event, ...current.filter((item) => item.downloadId !== event.downloadId)].slice(0, 100)
      );
    });
    // Subscribe first: a snapshot can complete after fresher progress/done events.
    void api
      ?.listDownloads?.({ scopeId })
      .then((result) => {
        if (!current()) return;
        if (!result.ok) {
          reportStatusError(result.error);
          return;
        }
        const snapshot = result.downloads ?? [];
        setDownloads((events) => {
          const ids = new Set(events.map((item) => item.downloadId));
          const restored = snapshot.filter((item) => {
            if (
              item.scopeId !== scopeId ||
              updatedDownloadIds.has(item.downloadId) ||
              ids.has(item.downloadId)
            )
              return false;
            ids.add(item.downloadId);
            return true;
          });
          return [...events, ...restored].slice(0, 100);
        });
      })
      .catch((error) => {
        if (current()) reportStatusError(error);
      });
    return () => {
      disposed = true;
      unsubscribeMeta?.();
      unsubscribeDownloads?.();
    };
  }, [scopeId, handleUrlChanged, startLoadingTimeout, reportStatusError]);

  useEffect(() => {
    let disposed = false;
    const api = window.electronAPI.browser;
    const current = () => !disposed && scopeRef.current === scopeId;
    const controlRevision = controlRevisionRef.current;
    void api
      ?.getState?.()
      .then((result) => {
        if (
          !current() ||
          controlRevision !== controlRevisionRef.current ||
          !result.ok ||
          !result.state
        )
          return;
        const state = result.state;
        if (state.controlScopeId && state.controlScopeId !== scopeId) return;
        setControlOwner(state.controlOwner);
      })
      .catch(() => {
        /* Activity events remain authoritative if state hydration is unavailable. */
      });
    const unsubscribe = api?.onAgentActivity?.((event) => {
      if (!current()) return;
      if (event.scopeId && event.scopeId !== scopeId) return;
      controlRevisionRef.current += 1;
      setAgentActivity(event);
      setControlOwner(event.controlOwner);
      const tool = event.tool.toLowerCase();
      const kind = tool.includes('screenshot')
        ? 'screenshot'
        : tool.includes('type') || tool.includes('click')
          ? 'element'
          : 'goto';
      const item: BrowserPlaywrightEvent = {
        id: event.id,
        kind,
        title: event.tool,
        detail: event.error ?? event.url,
        status:
          event.phase === 'running' ? 'running' : event.phase === 'error' ? 'error' : 'complete',
        createdAt: new Date(event.timestamp).toISOString(),
        url: event.url,
      };
      setAgentEvents((events) =>
        [item, ...events.filter((entry) => entry.id !== event.id)].slice(0, 8)
      );
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [scopeId]);

  const runScopedCommand = useCallback(
    async (operation: (() => Promise<{ ok: boolean; error?: string }>) | undefined) => {
      const lifetime = lifetimeRef.current;
      const current = () =>
        mountedRef.current && scopeRef.current === scopeId && lifetimeRef.current === lifetime;
      try {
        if (!operation)
          throw new Error(
            language === 'zh' ? '浏览器操作不可用' : 'Browser operation unavailable.'
          );
        const result = await operation();
        if (current() && !result.ok) reportStatusError(result.error);
        return current() && result.ok;
      } catch (error) {
        if (current()) reportStatusError(error);
        return false;
      }
    },
    [scopeId, language, reportStatusError]
  );

  const handleStop = useCallback(() => {
    const stop = window.electronAPI.browserView?.stop;
    void runScopedCommand(stop ? () => stop({ scopeId }) : undefined).then((ok) => {
      if (ok) {
        setIsLoading(false);
        clearLoadingTimeout();
      }
    });
  }, [scopeId, runScopedCommand, clearLoadingTimeout]);
  const handleDevTools = useCallback(() => {
    const api = window.electronAPI?.browserView as Partial<BrowserViewWorkspaceApi> | undefined;
    const toggle = api?.toggleDevTools;
    const open = api?.openDevTools;
    if (devToolsPending.current) return;
    devToolsPending.current = true;
    let isOpen = true;
    void runScopedCommand(
      toggle
        ? async () => {
            const result = await toggle({ scopeId });
            isOpen = result.opened;
            return result;
          }
        : open && (() => open({ scopeId }))
    ).then((ok) => {
      devToolsPending.current = false;
      if (ok) setDevToolsOpen(isOpen);
    });
  }, [scopeId, runScopedCommand]);

  const handleToggleAudio = useCallback(() => {
    const setMuted = window.electronAPI?.browserView?.setAudioMuted;
    if (!setMuted) return;
    let muted = !audioMuted;
    void runScopedCommand(async () => {
      const result = await setMuted({ scopeId, muted });
      muted = result.audioMuted ?? muted;
      return result;
    }).then((ok) => {
      if (ok) setAudioMuted(muted);
    });
  }, [audioMuted, scopeId, runScopedCommand]);
  const handleDownloadAction = useCallback(
    (downloadId: string, action: 'pause' | 'resume' | 'cancel' | 'open' | 'show-in-folder') => {
      const act = window.electronAPI.browserView?.downloadAction;
      void runScopedCommand(act ? () => act({ scopeId, downloadId, action }) : undefined);
    },
    [scopeId, runScopedCommand]
  );
  const changeControl = useCallback(async () => {
    const request = ++controlRequestRef.current;
    const revision = ++controlRevisionRef.current;
    const lifetime = lifetimeRef.current;
    const current = () =>
      mountedRef.current &&
      scopeRef.current === scopeId &&
      lifetimeRef.current === lifetime &&
      controlRequestRef.current === request;
    const operation =
      controlOwner === 'agent'
        ? window.electronAPI.browser?.takeOver
        : window.electronAPI.browser?.handBack;
    setControlPending(true);
    try {
      if (!operation) throw new Error('Browser control handoff unavailable.');
      const result = await operation({ scopeId });
      if (!current() || revision !== controlRevisionRef.current) return;
      if (!result.ok) throw new Error(result.error || 'Browser control handoff failed.');
      setControlOwner(result.controlOwner ?? (controlOwner === 'agent' ? 'user' : 'agent'));
    } catch (error) {
      if (current()) reportStatusError(error);
    } finally {
      if (current()) setControlPending(false);
    }
  }, [scopeId, controlOwner, reportStatusError]);

  const openFind = useCallback(() => {
    if (!currentUrl) return;
    setFindScope(scopeId);
    setIsFindOpen(true);
    findInputRef.current?.focus();
    findInputRef.current?.select();
  }, [currentUrl, scopeId]);
  const closeFind = useCallback(() => {
    setIsFindOpen(false);
    setFindText('');
    findActiveRef.current = false;
    const find = window.electronAPI.browserView?.findInPage;
    void runScopedCommand(find ? () => find({ scopeId, text: '' }) : undefined);
  }, [scopeId, runScopedCommand]);
  const findNext = useCallback(
    (forward: boolean) => {
      const find = window.electronAPI.browserView?.findInPage;
      if (!findText) return;
      void runScopedCommand(
        find
          ? () => find({ scopeId, text: findText, options: { forward, findNext: true } })
          : undefined
      );
    },
    [scopeId, findText, runScopedCommand]
  );
  useLayoutEffect(() => {
    if (isFindOpen && findScope === scopeId) {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }
  }, [isFindOpen, findScope, scopeId]);
  useEffect(() => {
    if (!isFindOpen || findScope !== scopeId) return;
    findActiveRef.current = true;
    const find = window.electronAPI.browserView?.findInPage;
    void runScopedCommand(find ? () => find({ scopeId, text: findText }) : undefined);
  }, [scopeId, findScope, findText, isFindOpen, runScopedCommand]);
  useEffect(() => {
    const api = window.electronAPI.browserView;
    return () => {
      if (findActiveRef.current) void api?.findInPage?.({ scopeId, text: '' }).catch(() => {});
      findActiveRef.current = false;
    };
  }, [scopeId]);
  useEffect(() => {
    if (!previewVisible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === 'f' &&
        currentUrl
      ) {
        event.preventDefault();
        openFind();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    let disposed = false;
    const unsubscribe = window.electronAPI.browserView?.onFindRequested?.((event) => {
      if (!disposed && event.scopeId === scopeId && scopeRef.current === scopeId) openFind();
    });
    return () => {
      disposed = true;
      window.removeEventListener('keydown', onKeyDown);
      unsubscribe?.();
    };
  }, [scopeId, previewVisible, openFind, currentUrl]);

  const runNavigation = useCallback(
    (command: 'goBack' | 'goForward' | 'reload') => {
      const api = window.electronAPI.browserView;
      if (!api?.[command]) {
        handleError('Browser navigation is unavailable.');
        return;
      }
      clearConsole();
      setOpenError(null);
      setIsLoading(true);
      startLoadingTimeout();
      const lifetime = lifetimeRef.current;
      const current = () =>
        mountedRef.current && scopeRef.current === scopeId && lifetimeRef.current === lifetime;
      void api[command]({ scopeId })
        .then((result) => {
          if (!current()) return;
          if (!result.ok) handleError(result.error || 'Browser navigation failed.');
          else readNavigation();
        })
        .catch((error) => {
          if (current()) handleError(String(error));
        });
    },
    [scopeId, readNavigation, clearConsole, handleError, startLoadingTimeout]
  );
  const handleBackForward = useCallback(
    (direction: -1 | 1) => {
      if (direction === -1 && canGoBack) runNavigation('goBack');
      if (direction === 1 && canGoForward) runNavigation('goForward');
    },
    [canGoBack, canGoForward, runNavigation]
  );
  const handleReload = useCallback(() => {
    if (hostReadyRef.current) runNavigation('reload');
    else if (currentUrl) {
      setOpenError(null);
      setRequestedUrl(currentUrl);
      setRequestNonce((nonce) => nonce + 1);
      setIsLoading(true);
      startLoadingTimeout();
    }
  }, [runNavigation, currentUrl, startLoadingTimeout]);

  const handleOpenExternal = useCallback(async () => {
    if (!currentUrl || !isHttpOrHttpsUrl(currentUrl)) return;
    const lifetime = lifetimeRef.current;
    const current = () =>
      mountedRef.current && scopeRef.current === scopeId && lifetimeRef.current === lifetime;
    const message =
      language === 'zh' ? '无法打开系统浏览器。' : 'Unable to open the system browser.';
    try {
      const result = await window.electronAPI?.openExternalUrl?.(currentUrl);
      if (current() && !result?.ok) setStatus(message);
    } catch {
      if (current()) setStatus(message);
    }
  }, [currentUrl, scopeId, language, setStatus]);

  const handleOpen = useCallback(
    (rawValue?: string) => {
      const value = rawValue ?? displayUrl;
      if (value) handleNavigate(value);
    },
    [displayUrl, handleNavigate]
  );

  const handleViewportChange = useCallback(
    (preset: ViewportPreset) => {
      setViewport(preset);
      const setNativeViewport = window.electronAPI.browser?.setViewport;
      const rect = annotationContainerRef.current?.getBoundingClientRect();
      const width = preset.id === 'responsive' ? Math.round(rect?.width || 1280) : preset.width;
      const height = preset.id === 'responsive' ? Math.round(rect?.height || 800) : preset.height;
      void runScopedCommand(
        setNativeViewport
          ? () =>
              setNativeViewport({
                id: preset.id === 'responsive' ? 'desktop' : preset.id,
                width,
                height,
                url: activeUrlRef.current,
              })
          : undefined
      );
    },
    [runScopedCommand]
  );

  // ── Playwright event stubs (required by useOriaCoreBrowserEvidence) ──
  const recordPlaywrightEvent = useCallback(() => `stub-${Date.now()}`, []);
  const completePlaywrightEvent = useCallback(() => {}, []);
  const showBrowserEffect = useCallback(() => {}, []);

  // ── Evidence hook ──
  const {
    handleCapture,
    handleCopyScreenshot,
    handleSaveImage,
    handleSendUrl,
    handleCopyUrl,
    handleAssets,
  } = useOriaCoreBrowserEvidence({
    language,
    scopeId,
    activeUrl: currentUrl ?? '',
    activeTitle,
    viewport,
    onBrowserEvidence,
    onScreenshotCopied,
    setStatus,
    recordPlaywrightEvent,
    completePlaywrightEvent,
    showBrowserEffect,
  });

  const browserView = window.electronAPI?.browserView as
    Partial<BrowserViewWorkspaceApi> | undefined;
  const zh = language === 'zh';
  const handleClearSiteData = async (origin: string) => {
    const ok = await runScopedCommand(async () => {
      const result = await browserView?.clearSiteData?.({ scopeId, origin });
      return (
        result ?? {
          ok: false,
          error: zh ? '清除站点数据功能不可用' : 'Site data clearing is unavailable.',
        }
      );
    });
    if (ok) setToast({ message: zh ? '已清除站点数据' : 'Site data cleared' });
  };

  const handleCopyPageText = async () => {
    const lifetime = lifetimeRef.current;
    const current = () =>
      mountedRef.current && lifetimeRef.current === lifetime && activeUrlRef.current === currentUrl;
    const ok = await runScopedCommand(async () => {
      const first = await browserView?.read?.({ scopeId, manualCopy: true });
      if (!current()) return { ok: true };
      if (!first?.ok || typeof first.value?.text !== 'string') {
        throw new Error(first?.error || (zh ? '页面文本读取失败' : 'Unable to read page text.'));
      }
      const chunks = [first.value.text];
      let end = first.value.end;
      while (current() && end < first.value.total_chars) {
        const next = await browserView?.read?.({ scopeId, start: end, manualCopy: true });
        if (!current()) return { ok: true };
        if (
          !next?.ok ||
          typeof next.value?.text !== 'string' ||
          next.value.current_url !== first.value.current_url ||
          next.value.start !== end ||
          !(next.value.end > end)
        ) {
          throw new Error(next?.error || (zh ? '页面文本读取失败' : 'Unable to read page text.'));
        }
        chunks.push(next.value.text);
        end = next.value.end;
      }
      return {
        ok: !current() || (await copyText(chunks.join(''))),
        error: zh ? '复制失败' : 'Clipboard copy failed.',
      };
    });
    if (ok && current()) setToast({ message: zh ? '已复制页面文本' : 'Page text copied' });
  };

  const annotationContainerRef = useRef<HTMLDivElement>(null);
  const resolveElement = useCallback(
    async (x: number, y: number) => {
      if (!browserView?.hitTest) throw new Error('Browser element inspection is unavailable.');
      const rect = annotationContainerRef.current?.getBoundingClientRect();
      const snapshot = annotationSnapshot;
      x =
        (x * (snapshot && rect?.width ? snapshot.width / rect.width : 1)) /
        (snapshot?.zoomFactor ?? zoomLevel);
      y =
        (y * (snapshot && rect?.height ? snapshot.height / rect.height : 1)) /
        (snapshot?.zoomFactor ?? zoomLevel);
      const result = await browserView.hitTest({ scopeId, x, y });
      if (!result.ok) throw new Error(result.error || 'Browser element inspection failed.');
      return result.hit ?? null;
    },
    [browserView, scopeId, zoomLevel, annotationSnapshot]
  );
  const {
    isCommentMode: annotationCommentMode,
    toggleCommentMode: annotationToggleCommentMode,
    annotations,
    editingAnnotation,
    editingText,
    setEditingText,
    handleContainerClick,
    saveAnnotation,
    cancelEditing,
    clearAnnotations,
  } = useOriaCoreAnnotation({
    language,
    containerRef: annotationContainerRef,
    activeUrl: currentUrl ?? '',
    activeTitle,
    viewportLabel: `${viewport.label} ${viewport.size}`,
    onBrowserEvidence,
    onError: reportStatusError,
    resolveElement,
  });

  const hasPendingComments = annotations.length > 0;
  annotationActiveRef.current = annotationCommentMode;

  // WebContentsView floats above DOM. Hold the native bounds until the toolbar
  // panel closes or the annotation snapshot is dismissed.
  const isSurfaceVisible = useContext(BotSurfaceVisibleContext);
  const hasSelectionSnapshot = !!annotationSnapshot && annotationSnapshot.url === currentUrl;
  const isAnyPopoverOpen = toolbarPopover !== null;
  useBrowserViewOcclusion(
    isSurfaceVisible &&
      previewVisible &&
      (isAnyPopoverOpen || (annotationCommentMode && hasSelectionSnapshot))
  );
  useLayoutEffect(() => {
    if (!isSurfaceVisible || !previewVisible) {
      stopPickingElement();
      popoverCaptureSeqRef.current += 1;
      setToolbarPopover(null);
      setPopoverBackdrop(null);
    }
  }, [isSurfaceVisible, previewVisible, stopPickingElement]);
  useLayoutEffect(() => {
    stopPickingElement();
    annotationRequestRef.current += 1;
    popoverCaptureSeqRef.current += 1;
    setPopoverBackdrop(null);
    setToast(null);
  }, [currentUrl, requestNonce, stopPickingElement]);
  useEffect(() => {
    if (annotationSnapshot && annotationSnapshot.url !== currentUrl) {
      setAnnotationSnapshot(null);
      if (annotationCommentMode) annotationToggleCommentMode();
    }
  }, [currentUrl, annotationSnapshot, annotationCommentMode, annotationToggleCommentMode]);

  useEscapeDismissLayer({
    enabled: isPickingElement,
    onDismiss: stopPickingElement,
    priority: 9998,
  });

  const evidenceRef = useRef(onBrowserEvidence);
  evidenceRef.current = onBrowserEvidence;
  const toggleElementPicker = async () => {
    if (activePickerRef.current) {
      stopPickingElement();
      return;
    }
    if (!currentUrl) return;
    if (
      !browserView?.startElementPicker ||
      !browserView.stopElementPicker ||
      !browserView.onElementPicked
    ) {
      setStatus(zh ? '实时元素拾取不可用。' : 'Live element inspection is unavailable.');
      return;
    }

    handleToolbarPopoverChange(null);
    annotationRequestRef.current += 1;
    if (annotationCommentMode) {
      annotationToggleCommentMode();
      setAnnotationSnapshot(null);
    }

    const picker = {
      stop: () => {
        unsubscribe();
        void browserView.stopElementPicker?.({ scopeId }).catch(() => undefined);
      },
    };
    const unsubscribe = browserView.onElementPicked((event) => {
      if (
        event.scopeId !== scopeId ||
        activePickerRef.current !== picker ||
        activeUrlRef.current !== currentUrl
      )
        return;
      activePickerRef.current = null;
      unsubscribe();
      setIsPickingElement(false);
      if (event.cancelled || !event.element) return;
      const { displayName, selector, tagName, outerHTML, comment, imageDataUrl } = event.element;
      const summary = [
        `[Browser: Element] ${displayName || selector || tagName}`,
        `URL: ${currentUrl}`,
        ...(comment ? [`Comment: ${comment}`] : []),
        `\`\`\`html\n${outerHTML}\n\`\`\``,
      ].join('\n');
      const sendEvidence = evidenceRef.current;
      sendEvidence?.(summary, undefined, imageDataUrl);
      if (sendEvidence) {
        setToast({ message: zh ? '已选取元素并填入对话' : 'Element sent to chat' });
      }
    });
    activePickerRef.current = picker;
    setIsPickingElement(true);
    setStatus('');
    try {
      const result = await browserView.startElementPicker({ scopeId, language });
      if (!result.ok && activePickerRef.current === picker) {
        throw new Error(
          result.error || (zh ? '无法开始拾取元素。' : 'Unable to start element inspection.')
        );
      }
    } catch (error) {
      if (activePickerRef.current === picker) {
        stopPickingElement();
        reportStatusError(error);
      }
    }
  };

  const startAnnotation = async () => {
    stopPickingElement();
    const request = ++annotationRequestRef.current;
    if (!currentUrl) return;
    const stillCurrent = () =>
      mountedRef.current &&
      annotationRequestRef.current === request &&
      scopeRef.current === scopeId &&
      activeUrlRef.current === currentUrl;
    try {
      if (!hasSelectionSnapshot) {
        const capture = window.electronAPI?.browser?.captureScreenshot;
        if (!capture)
          throw new Error(zh ? '页面截图功能不可用' : 'Page screenshot is unavailable.');
        const result = await capture({ scopeId, url: currentUrl, title: activeTitle });
        if (!stillCurrent()) return;
        if (!result?.ok || !result.imageDataUrl)
          throw new Error(result?.error || (zh ? '页面截图失败' : 'Page screenshot failed.'));
        const rect = annotationContainerRef.current?.getBoundingClientRect();
        setAnnotationSnapshot({
          url: currentUrl,
          dataUrl: result.imageDataUrl,
          width: rect?.width || 1,
          height: rect?.height || 1,
          zoomFactor: zoomLevel,
        });
      }
      annotationToggleCommentMode();
    } catch (error) {
      if (stillCurrent()) reportStatusError(error);
    }
  };

  const handleAnnotationToggle = () => {
    if (annotationCommentMode) {
      annotationRequestRef.current += 1;
      annotationToggleCommentMode();
      setAnnotationSnapshot(null);
    } else {
      void startAnnotation();
    }
  };

  const handleZoom = useCallback(
    (level: number) => {
      if (!Number.isFinite(level)) return;
      if (annotationCommentMode) {
        annotationToggleCommentMode();
        setAnnotationSnapshot(null);
      }
      stopPickingElement();
      annotationRequestRef.current += 1;
      explicitZoomRef.current = true;
      const factor = Math.min(2, Math.max(0.5, level));
      setZoomLevel(factor);
      try {
        writeMigratedStorageItem(
          `oria:browser-zoom:${scopeId}`,
          String(factor),
          `browser-zoom:${scopeId}`,
          sessionStorage
        );
      } catch {
        /* In-memory selection still works if storage is unavailable. */
      }
    },
    [annotationCommentMode, annotationToggleCommentMode, stopPickingElement, scopeId]
  );

  const activePreviewItem: PreviewTabItem | undefined = hasUrl
    ? {
        id: scopeId,
        title: activeTitle || currentUrl,
        url: currentUrl,
        status: isLoading ? 'loading' : 'ready',
        history: [],
        historyIndex: -1,
        reloadKey: 0,
      }
    : undefined;

  // PreviewToolbar t prop — use the previewCopy for the current language.
  const t = previewCopy[language];

  return (
    <div ref={paneRef} className="flex h-full min-h-0 flex-col">
      {agentActivity || controlOwner === 'user' ? (
        <div
          data-browser-control-banner
          className="flex shrink-0 items-center gap-2 border-b border-accent/20 bg-accent/10 px-3 py-2 text-[11px] text-accent"
        >
          <span className="min-w-0 flex-1 truncate">
            {controlOwner === 'user'
              ? language === 'zh'
                ? '你已接管'
                : 'You have control'
              : `${language === 'zh' ? 'Agent 正在操作页面' : 'Agent is operating'} · ${agentActivity?.tool ?? ''}`}
          </span>
          <button
            type="button"
            disabled={controlPending}
            onClick={() => void changeControl()}
            className="shrink-0 rounded-md border border-accent/30 px-2 py-1 font-medium hover:bg-accent/10 disabled:opacity-50"
          >
            {controlOwner === 'user'
              ? language === 'zh'
                ? '交还给 Agent'
                : 'Hand Back'
              : language === 'zh'
                ? '接管'
                : 'Take Over'}
          </button>
        </div>
      ) : null}
      <PreviewToolbar
        t={t}
        showBrowserControls
        browserActions={{
          popover: toolbarPopover,
          onPopoverChange: handleToolbarPopoverChange,
          onClearSiteData: browserView?.clearSiteData ? handleClearSiteData : undefined,
          onCopyPageText: browserView?.read ? handleCopyPageText : undefined,
          downloads,
          onDownloadAction: handleDownloadAction,
          isPickingElement,
          onToggleElementPicker: () => void toggleElementPicker(),
        }}
        address={displayUrl}
        activePreview={activePreviewItem}
        activeUrl={currentUrl ?? ''}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        viewport={viewport}
        isCommentMode={annotationCommentMode}
        hasPendingComments={hasPendingComments}
        zoomLevel={zoomLevel}
        isLoading={isLoading}
        onStop={handleStop}
        onDevTools={handleDevTools}
        devToolsOpen={devToolsOpen}
        audioMuted={audioMuted}
        onToggleAudio={
          window.electronAPI?.browserView?.setAudioMuted ? handleToggleAudio : undefined
        }
        onFind={openFind}
        onCopyUrl={handleCopyUrl}
        setAddress={setDisplayUrl}
        onBackForward={handleBackForward}
        onReload={handleReload}
        onOpen={handleOpen}
        onNavigate={handleNavigate}
        onViewport={handleViewportChange}
        copyOnCapture={!onBrowserEvidence}
        onCapture={handleCapture}
        onCopyScreenshot={handleCopyScreenshot}
        onSaveImage={window.electronAPI?.savePngDataUrl ? handleSaveImage : undefined}
        onAnnotationToggle={handleAnnotationToggle}
        onClearComments={clearAnnotations}
        onAssets={handleAssets}
        onOpenExternal={handleOpenExternal}
        onSendToChat={handleSendUrl}
        onZoom={handleZoom}
        consoleExpanded={consoleExpanded}
        onToggleConsole={() => setConsoleExpanded((value) => !value)}
      />

      <PreviewBrowserEventStrip events={agentEvents} />
      {isFindOpen && findScope === scopeId ? (
        <div
          data-browser-find-bar
          className="flex shrink-0 items-center gap-1 border-b border-border-subtle bg-panel px-2 py-1"
        >
          <input
            ref={findInputRef}
            value={findText}
            onChange={(event) => setFindText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeFind();
              } else if (event.key === 'Enter') {
                event.preventDefault();
                findNext(!event.shiftKey);
              }
            }}
            aria-label={language === 'zh' ? '在页面中查找' : 'Find in page'}
            className="h-7 min-w-0 flex-1 rounded border border-border-subtle bg-control px-2 text-xs text-text-200 outline-none focus:border-accent/50"
          />
          <button
            type="button"
            onClick={() => findNext(false)}
            aria-label={language === 'zh' ? '上一个匹配' : 'Previous match'}
            className="rounded p-1 text-text-400 hover:bg-control-hover"
          >
            <ChevronUp size={13} />
          </button>
          <button
            type="button"
            onClick={() => findNext(true)}
            aria-label={language === 'zh' ? '下一个匹配' : 'Next match'}
            className="rounded p-1 text-text-400 hover:bg-control-hover"
          >
            <ChevronDown size={13} />
          </button>
          <button
            type="button"
            onClick={closeFind}
            aria-label={language === 'zh' ? '关闭查找' : 'Close find'}
            className="rounded p-1 text-text-400 hover:bg-control-hover"
          >
            <X size={13} />
          </button>
        </div>
      ) : null}
      <PythonBrowserActivity key={sessionId} sessionId={sessionId} language={language} />
      {pausedSubagents
        .filter((session) => session.parentSessionId === sessionId)
        .map((session) => (
          <div
            key={session.browserSessionId}
            className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-text-200"
            data-browser-subagent-pause
          >
            <div role="status" className="min-w-0">
              <div className="font-medium">{browserPauseLabel(session.pauseReason, language)}</div>
              <div className="truncate text-text-400" title={session.role}>
                {session.role}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={Boolean(subagentAction)}
                onClick={() => void handleSubagentAction(session.browserSessionId, 'takeOver')}
                className="rounded border border-border-subtle px-2 py-1 font-medium hover:bg-control-hover disabled:opacity-50"
              >
                {language === 'zh' ? '在浏览器接管' : 'Take over in browser'}
              </button>
              <button
                type="button"
                disabled={Boolean(subagentAction)}
                onClick={() => void handleSubagentAction(session.browserSessionId, 'resume')}
                className="rounded bg-amber-500/20 px-2 py-1 font-medium hover:bg-amber-500/30 disabled:opacity-50"
              >
                {language === 'zh' ? '已完成，继续执行' : 'Done, resume'}
              </button>
            </div>
          </div>
        ))}
      {/* Fixed presets retain actual CSS pixels, with scroll space in a narrow pane. */}
      <div
        data-oria-core-browser-scrollport
        className="relative min-h-0 flex-1 overflow-auto bg-control/30"
      >
        <div
          data-oria-core-browser-viewport
          style={{
            width: viewport.id === 'responsive' ? '100%' : viewport.width,
            height: viewport.id === 'responsive' ? '100%' : viewport.height,
          }}
          className={`relative min-h-0 shrink-0 ${viewport.id === 'responsive' ? '' : 'mx-auto my-2 ring-1 ring-border-subtle shadow-control'}`}
          ref={annotationContainerRef}
          onClick={handleContainerClick}
        >
          {hasUrl ? (
            <>
              <BrowserViewHost
                sessionId={sessionId}
                tabId={tabId}
                url={requestedUrl}
                zoomFactor={zoomLevel}
                interactive
                requestNonce={requestNonce}
                previewVisible={previewVisible}
                shouldBootstrapWhenHidden={shouldBootstrapWhenHidden}
                onUrlChanged={handleUrlChanged}
                onReady={handleHostReady}
                onError={handleHostError}
              />
            </>
          ) : (
            <EmptyBrowserState
              language={language}
              onNavigate={handleNavigate}
              suggestedUrls={suggestedUrls}
            />
          )}
          {isAnyPopoverOpen &&
          popoverBackdrop &&
          popoverBackdrop.url === currentUrl &&
          !(annotationCommentMode && hasSelectionSnapshot) ? (
            <img
              src={popoverBackdrop.dataUrl}
              alt=""
              aria-hidden="true"
              data-browser-popover-backdrop
              className="pointer-events-none absolute inset-0 h-full w-full object-fill"
            />
          ) : null}
          {annotationCommentMode && hasSelectionSnapshot && annotationSnapshot ? (
            <img
              src={annotationSnapshot.dataUrl}
              alt={zh ? '批注页面快照' : 'Page for annotation'}
              className="pointer-events-none absolute inset-0 h-full w-full object-fill"
            />
          ) : null}
          {/* Annotation overlay — renders markers, floating editor, helper text in comment mode */}
          <AnimatePresence>
            {annotationCommentMode && (
              <AnnotationOverlay
                key="annotation-overlay"
                isCommentMode={annotationCommentMode}
                annotations={annotations}
                editingAnnotation={editingAnnotation}
                editingText={editingText}
                onEditingTextChange={setEditingText}
                onSave={saveAnnotation}
                onCancel={cancelEditing}
                language={language}
              />
            )}
          </AnimatePresence>
        </div>
      </div>
      {openError ? (
        <ErrorOverlay
          message={openError}
          language={language}
          onReload={handleReload}
          onDismiss={() => setOpenError(null)}
          onOpenExternal={
            currentUrl && isHttpOrHttpsUrl(currentUrl) ? handleOpenExternal : undefined
          }
        />
      ) : null}
      {toast || status ? (
        <div className="flex shrink-0 items-center gap-2 border-t border-border-subtle bg-panel px-3 py-1 text-xs text-text-400">
          <span role="status" className="min-w-0 flex-1">
            {toast?.message ??
              (status && (browserRecoveryMessage(status.message, language) ?? status.message))}
          </span>
          <button
            type="button"
            aria-label={zh ? '关闭提示' : 'Dismiss notice'}
            className="rounded p-1 hover:bg-control-hover hover:text-text-100"
            onClick={() => {
              if (toast) setToast(null);
              else setStatusNotice(null);
            }}
          >
            <X size={13} />
          </button>
        </div>
      ) : null}
      {showConsole && (
        <PreviewConsole
          key={scopeId}
          language={language}
          expanded={consoleExpanded}
          onExpandedChange={setConsoleExpanded}
          onSendSelected={
            onBrowserEvidence
              ? (summary) =>
                  onBrowserEvidence(`[Browser console] ${activeTitle || currentUrl}\n${summary}`)
              : undefined
          }
          entries={consoleController.entries}
          onClear={consoleController.clear}
          onError={reportStatusError}
          action={
            <ConsoleErrorAction
              language={language}
              entries={consoleController.entries}
              target={currentUrl ?? ''}
              onSendToAI={onSendToAI}
            />
          }
        />
      )}
    </div>
  );
}

function PythonBrowserActivity({
  sessionId,
  language,
}: {
  sessionId: string;
  language: 'zh' | 'en';
}) {
  const [tool, setTool] = useState<string>();
  const [interrupting, setInterrupting] = useState(false);
  const [interruptFailed, setInterruptFailed] = useState(false);
  useEffect(() => {
    const active = new Map<string, { name: string; generation: number | undefined }>();
    return window.electronAPI?.oriaCore?.onEvent?.((event) => {
      const generation =
        'execution_generation' in event && typeof event.execution_generation === 'number'
          ? event.execution_generation
          : undefined;
      if (event.type === 'host.runtime-exit') {
        active.clear();
      } else if (event.session_id !== sessionId) {
        return;
      } else if (
        ['message.complete', 'turn.complete', 'turn.completed', 'turn.error', 'error'].includes(
          event.type
        )
      ) {
        for (const [id, call] of active) {
          if (generation === undefined || call.generation === generation) active.delete(id);
        }
      } else if (event.type === 'tool.start' || event.type === 'tool.complete') {
        const payload = event.payload as
          { name?: unknown; tool_id?: unknown; session_id?: unknown } | undefined;
        if (
          typeof payload?.tool_id !== 'string' ||
          typeof payload.name !== 'string' ||
          !payload.name.startsWith('browser_')
        )
          return;
        if (typeof payload.session_id === 'string' && payload.session_id !== sessionId) return;
        const id = JSON.stringify([generation, payload.tool_id]);
        if (event.type === 'tool.start') {
          active.set(id, { name: payload.name, generation: generation });
        } else {
          active.delete(id);
        }
      } else {
        return;
      }
      setTool(Array.from(active.values()).at(-1)?.name);
      if (!active.size) setInterruptFailed(false);
    });
  }, [sessionId]);

  if (!tool) return null;
  const zh = language === 'zh';
  const interrupt = async () => {
    setInterrupting(true);
    setInterruptFailed(false);
    try {
      const receipt = await window.electronAPI?.oriaCore?.interrupt?.(sessionId);
      if (!receipt?.accepted) setInterruptFailed(true);
    } catch {
      setInterruptFailed(true);
    } finally {
      setInterrupting(false);
    }
  };
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border-subtle bg-control px-3 py-2 text-xs text-text-200">
      <span className="truncate font-medium" role="status" title={tool}>
        {zh ? 'AI 正在执行浏览器操作' : 'AI is using the browser'}: {tool}
      </span>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        disabled={interrupting}
        onClick={() => void interrupt()}
        className="shrink-0 rounded border border-border-subtle px-2 py-0.5 hover:bg-control-hover disabled:opacity-50"
      >
        {zh ? '中断' : 'Interrupt'}
      </button>
      {interruptFailed && (
        <span role="alert" className="text-danger">
          {zh ? '中断失败' : 'Interrupt failed'}
        </span>
      )}
    </div>
  );
}

// ── Empty state ─────────────────────────────────────────

function browserPauseLabel(reason: string, language: 'zh' | 'en'): string {
  switch (reason) {
    case 'AUTH_REQUIRED':
      return language === 'zh' ? '请在浏览器中登录' : 'Sign in to continue';
    case 'PAYMENT_REQUIRED':
      return language === 'zh'
        ? '请在浏览器中处理付款'
        : 'Complete the payment step in the browser';
    case 'CAPTCHA':
    case 'CAPTCHA_BLOCKED':
      return language === 'zh'
        ? '请在浏览器中完成人机验证'
        : 'Complete verification in the browser';
    default:
      return language === 'zh'
        ? '浏览器子代理正在等待你操作'
        : 'Browser subagent is waiting for you';
  }
}

const defaultSuggestedUrls = [
  { label: 'Google', url: 'https://www.google.com' },
  { label: 'Bing', url: 'https://www.bing.com' },
  { label: 'localhost', url: 'http://localhost:3000' },
  { label: 'GitHub', url: 'https://github.com' },
  { label: 'MDN Web Docs', url: 'https://developer.mozilla.org' },
  { label: 'Stack Overflow', url: 'https://stackoverflow.com' },
  { label: 'Wikipedia', url: 'https://wikipedia.org' },
];

function EmptyBrowserState({
  language,
  onNavigate,
  suggestedUrls = defaultSuggestedUrls,
}: {
  language: 'zh' | 'en';
  onNavigate(url: string): void;
  suggestedUrls?: OriaCoreBrowserTabProps['suggestedUrls'];
}) {
  const t = previewCopy[language];
  const [inputValue, setInputValue] = useState('');

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = inputValue.trim();
      if (trimmed) onNavigate(trimmed);
    },
    [inputValue, onNavigate]
  );

  return (
    <div className="flex h-full flex-col items-center justify-center px-6">
      <Globe2 size={32} className="mb-3 text-text-500" />
      <div className="mb-1 text-sm font-medium text-text-300">{t.browserPane}</div>
      <div className="mb-4 max-w-[280px] text-center text-xs leading-5 text-text-500">
        {t.startHint}
      </div>
      <form onSubmit={handleSubmit} className="flex w-full max-w-sm items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center rounded-md border border-border-subtle bg-control px-3 py-1.5 focus-within:border-accent/50">
          <Globe2 size={13} className="mr-2 shrink-0 text-text-500" />
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder={t.inputPlaceholder}
            className="min-w-0 flex-1 bg-transparent text-xs leading-4 text-text-200 outline-none placeholder:text-text-500"
            spellCheck={false}
            autoComplete="off"
            autoFocus
            aria-label="URL"
          />
        </div>
        <button
          type="submit"
          disabled={!inputValue.trim()}
          className="shrink-0 rounded-md bg-control px-3 py-1.5 text-xs font-medium text-text-200 transition-colors hover:bg-control-hover disabled:opacity-40"
        >
          {t.go}
        </button>
      </form>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {suggestedUrls
          .map((item) => (typeof item === 'string' ? { label: item, url: item } : item))
          .map((item) => (
            <button
              key={item.url}
              type="button"
              onClick={() => onNavigate(item.url)}
              className="rounded-md border border-border-subtle bg-panel px-3 py-1.5 text-[11px] text-text-300 transition-colors hover:border-accent/40 hover:text-accent"
            >
              {item.label}
            </button>
          ))}
      </div>
    </div>
  );
}
