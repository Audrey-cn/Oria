import { LoaderCircle, Monitor, Pause, Settings2 } from 'lucide-react';
import {
  Children,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { CardErrorBoundary } from '@/shared/ui/CardErrorBoundary';
import { getDesktopMode, subscribeDesktopMode } from '../model/desktopMode';
import type { Credentials } from '../hooks/useDesktopConnection';
import type { CompanionScreenOptions } from '@electron/shared/companion-screen';
import {
  emitCompanionPipState,
  getCompanionPipState,
  subscribeCompanionPipState,
} from '@/shared/events/companionPipState';
import {
  companionScreenOptions,
  useBotEnvironment,
  verifiedCommandRoute,
  type BotSshConfigInput,
} from '../hooks/useBotEnvironment';
import { useCompanionScreen, companionEndpointKey } from '../hooks/useCompanionScreen';
import type { BotLanguage } from '../model/types';
import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import { BotDesktopViewport, useComputerWindowOpen } from './BotDesktopViewport';
import {
  CompanionDeviceModal,
  EnvironmentFeedback,
  formatAddress,
  type ScreenChallenge,
} from './CompanionDeviceModal';
import { BotDrawerDisclosure } from './BotDrawerDisclosure';
import './bot-environment-card.css';

type Environment = ReturnType<typeof useBotEnvironment>;
type Screen = ReturnType<typeof useCompanionScreen>;

function savedHostKey(options: CompanionScreenOptions) {
  return companionEndpointKey({ ...options, host: options.host.toLowerCase() });
}

type Props = {
  profile: string | null;
  botName: string;
  language: BotLanguage;
  botRunning?: boolean;
};

interface BotComputer {
  env: Environment;
  screen: Screen;
  options: CompanionScreenOptions;
  endpoint: string;
  title: string;
  botRunning: boolean;
  previewPaused: boolean;
  setPreviewPaused: (paused: boolean) => void;
  suppressAutomatic: () => void;
  blockPreview: () => void;
  clearPreviewBlock: () => void;
  settingsScope: {
    isCurrent: () => boolean;
    nextPassword: { endpoint: string; password: string } | null;
  };
  takePassword: () => string | undefined;
}

function routeNotice(env: Environment, zh: boolean) {
  const active = env.terminal?.active;
  if (!active)
    return env.loading && !env.readError
      ? null
      : zh
        ? '终端状态不可用'
        : 'Terminal status unavailable';
  const status = env.terminal?.backends.find((b) => b.name === active)?.status;
  if (active === 'local')
    return status === 'ready'
      ? env.config.sshHost
        ? zh
          ? '命令在本机执行'
          : 'Commands run locally'
        : null
      : zh
        ? '本机终端不可用'
        : 'Local terminal unavailable';
  if (active === 'ssh') {
    if (status === 'unavailable') return zh ? 'SSH 终端不可用' : 'SSH terminal unavailable';
    return status === 'needs_setup' || !env.config.sshHost
      ? zh
        ? 'SSH 终端待配置'
        : 'SSH terminal needs setup'
      : verifiedCommandRoute(env.terminal, env.config).terminalRoutedToSsh
        ? (zh ? '命令执行在 ' : 'Commands run on ') +
          env.terminal?.backends.find((b) => b.name === 'ssh')?.detail
        : zh
          ? 'SSH 命令目标与屏幕绑定不一致或尚未验证'
          : 'SSH command target differs from this screen or is unverified';
  }
  const backend = active === 'docker' ? 'Docker' : active;
  return (
    (zh ? '当前终端后端 · ' : 'Current terminal backend · ') +
    backend +
    (status !== 'ready' ? (zh ? '（不可用）' : ' (unavailable)') : '')
  );
}

function BotComputerMiniCard({
  title,
  subtitle,
  address,
  settingsLabel,
  settingsDisabled,
  onOpenSettings,
  expanded,
  configured,
  children,
  onInteraction,
}: {
  onInteraction: () => void;
  title: string;
  subtitle: string;
  address?: string;
  settingsLabel: string;
  settingsDisabled: boolean;
  onOpenSettings: () => void;
  expanded: boolean;
  configured: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="bot-env-card"
      data-expanded={expanded || undefined}
      onPointerMove={onInteraction}
      onPointerDown={onInteraction}
      onPointerEnter={onInteraction}
      onFocus={onInteraction}
      onKeyDown={onInteraction}
    >
      {configured ? (
        <button
          type="button"
          className="bot-env-card-copy"
          title={settingsLabel}
          aria-label={settingsLabel}
          aria-haspopup="dialog"
          disabled={settingsDisabled}
          onClick={onOpenSettings}
        >
          <span role="heading" aria-level={3} className="bot-env-card-title">
            {title}
          </span>
          {address && <span className="sr-only">{address}</span>}
          {subtitle && (
            <span className="bot-env-card-sub" aria-live="polite">
              {subtitle}
            </span>
          )}
          <Settings2 className="bot-env-card-settings-trigger" size={16} aria-hidden="true" />
        </button>
      ) : (
        <div className="bot-env-card-copy">
          <span role="heading" aria-level={3} className="bot-env-card-title">
            {title}
          </span>
        </div>
      )}
      {children}
    </div>
  );
}

export function BotDeviceRows({ children, zh }: { children: ReactNode; zh: boolean }) {
  const rows = Children.toArray(children);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  return (
    <div aria-label={zh ? '设备' : 'Devices'} role="group">
      <div className="bot-env-devices" id={listId}>
        {expanded ? rows : rows.slice(0, 2)}
      </div>
      {rows.length > 2 && (
        <BotDrawerDisclosure
          expanded={expanded}
          controls={listId}
          language={zh ? 'zh' : 'en'}
          moreLabel={zh ? '展开显示' : 'Show more'}
          onToggle={() => setExpanded(!expanded)}
        />
      )}
    </div>
  );
}

// A local pause belongs to the shared device and tunnel, across conversation switches.
const pausedSessions = new Map<string, string>();
const pauseListeners = new Set<() => void>();
function subscribePause(listener: () => void) {
  pauseListeners.add(listener);
  return () => {
    pauseListeners.delete(listener);
  };
}

const IDLE_FRAME_MS = 60_000;
const SNAPSHOT_STORAGE_KEY = 'oria.desktop-snapshots.v1';
const SNAPSHOT_LIMIT = 8;
let desktopSnapshots: Map<string, string> | undefined;

function loadDesktopSnapshots(): Map<string, string> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(SNAPSHOT_STORAGE_KEY) ?? '{}');
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      return new Map(
        Object.entries(stored)
          .filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === 'string' && entry[1].startsWith('data:image/')
          )
          .slice(-SNAPSHOT_LIMIT)
      );
    }
  } catch {
    // Storage can be unavailable or contain invalid JSON.
  }
  return new Map();
}

function getDesktopSnapshot(endpoint: string) {
  return (desktopSnapshots ??= loadDesktopSnapshots()).get(endpoint);
}

function saveDesktopSnapshot(endpoint: string, image: string | undefined) {
  const snapshots = (desktopSnapshots ??= loadDesktopSnapshots());
  if (snapshots.get(endpoint) === image) return false;
  snapshots.delete(endpoint);
  if (image) snapshots.set(endpoint, image);
  if (snapshots.size > SNAPSHOT_LIMIT) {
    const oldest = snapshots.keys().next();
    if (!oldest.done) snapshots.delete(oldest.value);
  }
  try {
    window.localStorage.setItem(
      SNAPSHOT_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(snapshots))
    );
  } catch {
    // Keep the in-memory preview if storage is blocked or full.
  }
  return true;
}

function encodeDesktopSnapshot(canvas: HTMLCanvasElement) {
  const scaled = document.createElement('canvas');
  const scale = Math.min(1, 480 / canvas.width, 300 / canvas.height);
  const width = (scaled.width = Math.max(1, Math.round(canvas.width * scale)));
  const height = (scaled.height = Math.max(1, Math.round(canvas.height * scale)));
  const context = scaled.getContext('2d');
  if (!context) return canvas.toDataURL('image/jpeg', 0.6);

  context.drawImage(canvas, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const grid = 8;
  for (let row = 0; row < grid; row++) {
    const y = Math.floor(((row + 0.5) * height) / grid);
    for (let column = 0; column < grid; column++) {
      const x = Math.floor(((column + 0.5) * width) / grid);
      const offset = (y * width + x) * 4;
      if (Math.max(data[offset], data[offset + 1], data[offset + 2]) >= 10) {
        return scaled.toDataURL('image/jpeg', 0.68);
      }
    }
  }
}

/** Own the tunnel at drawer lifetime. Only the visible card mounts a desktop client. */
export function useBotComputer(
  { profile, language, botRunning = false }: Props,
  enabled = true,
  autoConnect = true
): BotComputer {
  const isVisible = useContext(BotSurfaceVisibleContext);
  const env = useBotEnvironment(profile, enabled);
  const options = useMemo(() => companionScreenOptions(env.config), [env.config]);
  const endpoint = companionEndpointKey(options);
  const screen = useCompanionScreen(options);
  const attempts = useRef(new Set<string>());
  useEffect(() => {
    attempts.current.clear();
  }, [profile, botRunning]);
  const [blockedSession, setBlockedSession] = useState<string | null>(null);
  const session = screen.status.state === 'connected' ? screen.status : null;
  const sessionKey = session ? JSON.stringify([endpoint, session.wsUrl]) : null;
  const previewPaused = useSyncExternalStore(
    subscribePause,
    () => !!sessionKey && pausedSessions.get(endpoint) === sessionKey
  );
  const setPreviewPaused = useCallback(
    (paused: boolean) => {
      if (paused) {
        if (!sessionKey) return;
        pausedSessions.set(endpoint, sessionKey);
      } else {
        // An explicit reconnect can precede its status reply, including when
        // reusing a previously paused tunnel that has the same capability.
        if (sessionKey && pausedSessions.get(endpoint) !== sessionKey) return;
        if (!pausedSessions.delete(endpoint)) return;
      }
      pauseListeners.forEach((notify) => notify());
    },
    [endpoint, sessionKey]
  );
  // Track whether the Bot is actually invoking remote desktop / computer_use
  // tools — never wake the companion VNC screen merely because a normal text,
  // web-search, or local-file Bot turn is running.
  const [remoteControlActive, setRemoteControlActive] = useState(false);
  useEffect(() => {
    if (!enabled || !options.host) {
      setRemoteControlActive(false);
      return;
    }
    const activeTools = new Set<string>();
    const api = window.electronAPI;
    const offComputerUse = api?.computerUse?.onStateChanged?.((state) => {
      if (!state.isActive || ('source' in state && state.source === 'browser')) {
        if (activeTools.size === 0) setRemoteControlActive(false);
        return;
      }
      setRemoteControlActive(true);
    });
    const offOriaCore = api?.oriaCore?.onEvent?.((event) => {
      if (event.type === 'host.runtime-exit') {
        activeTools.clear();
        setRemoteControlActive(false);
        return;
      }
      if (
        ['message.complete', 'turn.complete', 'turn.completed', 'turn.error', 'error'].includes(
          event.type
        )
      ) {
        if (!botRunning) {
          activeTools.clear();
          setRemoteControlActive(false);
        }
        return;
      }
      if (event.type === 'tool.start' || event.type === 'tool.complete') {
        const payload = event.payload as { name?: unknown; tool_id?: unknown } | undefined;
        if (typeof payload?.name !== 'string' || typeof payload.tool_id !== 'string') return;
        if (payload.name !== 'computer_use' && !payload.name.startsWith('computer_use_')) return;
        if (event.type === 'tool.start') activeTools.add(payload.tool_id);
        else activeTools.delete(payload.tool_id);
        setRemoteControlActive(activeTools.size > 0);
      }
    });
    return () => {
      offComputerUse?.();
      offOriaCore?.();
    };
  }, [enabled, options.host, botRunning]);
  useEffect(() => {
    if (!botRunning) setRemoteControlActive(false);
  }, [botRunning]);
  useEffect(() => {
    const paused = pausedSessions.get(endpoint);
    if (sessionKey && paused && (remoteControlActive || paused !== sessionKey)) {
      pausedSessions.delete(endpoint);
      pauseListeners.forEach((notify) => notify());
    }
  }, [remoteControlActive, endpoint, sessionKey]);
  const { isCurrent } = env;
  const settingsScope = useMemo<BotComputer['settingsScope']>(
    () => ({ isCurrent, nextPassword: null }),
    [isCurrent]
  );
  useLayoutEffect(
    () => () => {
      settingsScope.nextPassword = null;
    },
    [settingsScope]
  );
  const unboundTitle = language === 'zh' ? '未绑定设备' : 'No device';
  const title = options.host
    ? env.config.deviceAlias || options.host
    : env.bindingPending
      ? language === 'zh'
        ? '设备'
        : 'Device'
      : unboundTitle;
  const suppressAutomatic = () => attempts.current.add(endpoint);
  const blockPreview = () => {
    suppressAutomatic();
    setBlockedSession(sessionKey);
  };
  const takePassword = () => {
    const saved = settingsScope.nextPassword;
    settingsScope.nextPassword = null;
    return saved?.endpoint === endpoint ? saved.password : undefined;
  };
  useEffect(() => {
    if (!isVisible || !autoConnect || !remoteControlActive || !enabled || !options.host) return;
    if (
      screen.failure ||
      screen.status.state === 'error' ||
      screen.status.state === 'needs_vnc_setup' ||
      (sessionKey && sessionKey === blockedSession)
    ) {
      attempts.current.add(endpoint);
    }
    if (
      !screen.tunnelIdle ||
      screen.action ||
      env.loading ||
      env.saving ||
      !env.configLoaded ||
      attempts.current.has(endpoint) ||
      !window.electronAPI?.sandbox?.companionScreenConnect
    )
      return;
    attempts.current.add(endpoint);
    void screen.perform('connect', takePassword());
  });

  // Do not fabricate an "AI controlling <host>" status pill merely because a Bot
  // turn is running (e.g. web research or local file edits) with the drawer
  // collapsed. Real remote desktop / computer_use activity is already surfaced
  // via `useWorkspaceTakeover` when actual computer_use tools run, or when the
  // user explicitly pops out the companion viewport.
  const showPip = false;
  useEffect(() => {
    if (!showPip) return;
    emitCompanionPipState({
      active: true,
      targetLabel: title,
      endpointKey: endpoint,
      title,
    });
    return () => emitCompanionPipState({ active: false });
  }, [showPip, botRunning, endpoint, title, sessionKey]);

  return {
    env,
    screen,
    options,
    endpoint,
    title,
    botRunning: remoteControlActive,
    previewPaused,
    setPreviewPaused,
    suppressAutomatic,
    blockPreview,
    clearPreviewBlock: () => setBlockedSession(null),
    settingsScope,
    takePassword,
  };
}

export function BotEnvironmentCardView({
  computer,
  language,
  openSettingsToken = null,
  onDeviceSettingsConsumed,
  onDeviceModalSettled,
}: {
  computer: BotComputer;
  language: BotLanguage;
  openSettingsToken?: number | null;
  onDeviceSettingsConsumed?: (token: number) => void;
  onDeviceModalSettled?: (result: { saved: boolean; hostLabel?: string }) => void;
}) {
  const { env, options, endpoint, screen, title, botRunning, settingsScope } = computer;
  const zh = language === 'zh';
  const [open, setOpen] = useState(false);
  const [modalView, setModalView] = useState<'settings' | 'auth'>('settings');
  const handledSettingsTokenRef = useRef<number | null>(null);
  const triggeredModalActiveRef = useRef(false);
  const deviceSettingsConsumedRef = useRef(onDeviceSettingsConsumed);
  deviceSettingsConsumedRef.current = onDeviceSettingsConsumed;
  const deviceModalSettledRef = useRef(onDeviceModalSettled);
  deviceModalSettledRef.current = onDeviceModalSettled;
  useEffect(() => {
    if (openSettingsToken === null || openSettingsToken === handledSettingsTokenRef.current) return;
    handledSettingsTokenRef.current = openSettingsToken;
    triggeredModalActiveRef.current = true;
    env.clearFeedback();
    setModalView('settings');
    setOpen(true);
    deviceSettingsConsumedRef.current?.(openSettingsToken);
  }, [openSettingsToken, env]);
  useEffect(
    () => () => {
      if (triggeredModalActiveRef.current) {
        triggeredModalActiveRef.current = false;
        deviceModalSettledRef.current?.({ saved: false });
      }
    },
    []
  );
  const [boundDevices, setBoundDevices] = useState<Map<string, BotSshConfigInput>>(() => new Map());
  useEffect(() => {
    if (!env.config.sshHost) return;
    setBoundDevices((devices) => {
      const previous = devices.get(endpoint);
      if (previous && previous.deviceAlias === env.config.deviceAlias) return devices;
      return new Map(devices).set(endpoint, env.config);
    });
  }, [endpoint, env.config, settingsScope]);
  const modalDismissals = useRef(0);
  const computerWindowOpen = useComputerWindowOpen();
  const [overlayExpanded, setOverlayExpanded] = useState(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const liveRef = useRef<HTMLDivElement>(null);
  const startupCaptureTimers = useRef<number[]>([]);
  const [, setSnapshotVersion] = useState(0);
  const [pendingWake, setPendingWake] = useState<{ endpoint: string; password: string } | null>(
    null
  );
  const [dialogScope, setDialogScope] = useState(settingsScope);
  // Keep the same endpoint's live canvas, while drafts and manually bound devices
  // belong only to the profile that opened the settings.
  if (dialogScope !== settingsScope) {
    setDialogScope(settingsScope);
    setBoundDevices(new Map());
    setOpen(false);
    setPendingWake(null);
  }
  const verifiedCanvas = useRef<HTMLElement | null>(null);
  const captureSnapshot = useCallback(
    (refresh = true) => {
      const canvas = verifiedCanvas.current?.querySelector('canvas');
      if (!canvas || !canvas.width || !canvas.height) return;
      try {
        const image = encodeDesktopSnapshot(canvas);
        if (image?.startsWith('data:image/')) {
          if (saveDesktopSnapshot(endpoint, image) && refresh)
            setSnapshotVersion((version) => version + 1);
        }
      } catch {
        // Canvas may be unavailable in tests or blocked by browser security.
      }
    },
    [endpoint]
  );
  const { previewPaused, setPreviewPaused } = computer;
  const [streamingSession, setStreamingSession] = useState<string | null>(null);
  const [viewer, setViewer] = useState({
    attempt: 0,
    retryKey: '',
    password: null as string | null,
  });
  const authenticated = useRef<{ session: string; credentials: Credentials } | null>(null);
  const [failedSession, setFailedSession] = useState<{ key: string; reason?: string } | null>(null);
  const [auth, setAuth] = useState<(ScreenChallenge & { session: string }) | null>(null);
  const { status, action } = screen;
  const session = status.state === 'connected' ? status : null;
  const sessionKey = session ? JSON.stringify([endpoint, session.wsUrl, viewer.attempt]) : null;
  const challenge = auth && auth.session === sessionKey ? auth : null;
  const screenFailed = !!sessionKey && sessionKey === failedSession?.key;
  const needsHelp =
    !!challenge ||
    screenFailed ||
    !!screen.failure ||
    status.state === 'needs_vnc_setup' ||
    status.state === 'error';
  const configured = !!options.host;
  const bindingPending = env.bindingPending;
  const connecting =
    action === 'connect' || action === 'bootstrap' || status.state === 'connecting';
  const standbyOnline =
    configured &&
    status.state === 'disconnected' &&
    !needsHelp &&
    !connecting &&
    screen.reachable === 'online';
  const busy = env.loading || env.saving;
  const settingsLabel = zh ? '设备设置' : 'Device settings';
  const remoteHostHint = zh
    ? '连接远程主机 · 支持终端与 Agent 远程接管'
    : 'Connect remote hosts for terminal & Agent takeover';
  const pipState = useSyncExternalStore(subscribeCompanionPipState, getCompanionPipState);
  const pipActive = pipState.active && pipState.endpointKey === endpoint;
  const locallyAsleep =
    previewPaused && !botRunning && !computerWindowOpen && !overlayExpanded && !pipActive;
  const clearStartupCaptures = useCallback(() => {
    startupCaptureTimers.current.forEach((timer) => window.clearTimeout(timer));
    startupCaptureTimers.current = [];
  }, []);
  useLayoutEffect(() => clearStartupCaptures, [clearStartupCaptures, sessionKey, locallyAsleep]);
  const canSleep =
    !!sessionKey &&
    !needsHelp &&
    !open &&
    !botRunning &&
    !pipActive &&
    !overlayExpanded &&
    computerWindowOpen === false;
  const noteInteraction = useCallback(() => {
    clearTimeout(idleTimer.current);
    if (!canSleep || locallyAsleep) return;
    idleTimer.current = setTimeout(() => {
      // Unmount the local RFB viewer and leave the standalone viewer and remote OS alone.
      captureSnapshot();
      setStreamingSession(null);
      setPreviewPaused(true);
    }, IDLE_FRAME_MS);
  }, [canSleep, locallyAsleep, setPreviewPaused, captureSnapshot]);
  useEffect(() => {
    noteInteraction();
    return () => clearTimeout(idleTimer.current);
  }, [noteInteraction]);
  useEffect(() => {
    if (computerWindowOpen) {
      setPreviewPaused(false);
      setStreamingSession(null);
    }
  }, [computerWindowOpen, setPreviewPaused]);
  const desktopMode = useSyncExternalStore(subscribeDesktopMode, () =>
    getDesktopMode(session?.wsUrl)
  );
  function previewStatus() {
    if (!configured) return '';
    if (needsHelp || status.state === 'bridgeUnavailable') return zh ? '离线' : 'Offline';
    if (connecting) return zh ? '唤醒中…' : 'Waking…';
    if (session && !locallyAsleep && desktopMode)
      return desktopMode === 'view only'
        ? zh
          ? '屏幕已连接 · 只读'
          : 'Screen connected · View only'
        : zh
          ? '屏幕已连接 · 接管中'
          : 'Screen connected · In control';
    if (session && computerWindowOpen)
      return zh ? '请在独立窗口确认画面' : 'Check screen in separate window';
    if (locallyAsleep) return zh ? '预览已暂停' : 'Preview paused';
    if (standbyOnline) return zh ? 'SSH 端口可达' : 'SSH port reachable';
    if (status.state === 'checking') return zh ? '正在检查…' : 'Checking…';
    if (session) return zh ? '唤醒中…' : 'Waking…';
    return zh ? '离线' : 'Offline';
  }
  const previewLabel =
    locallyAsleep || standbyOnline
      ? zh
        ? '恢复预览'
        : 'Resume preview'
      : configured
        ? zh
          ? '连接副主机画面'
          : 'Connect companion screen'
        : zh
          ? '添加设备'
          : 'Add device';

  const live =
    !!sessionKey &&
    streamingSession === sessionKey &&
    !needsHelp &&
    !locallyAsleep &&
    computerWindowOpen === false;
  useLayoutEffect(() => {
    if (!live) return;
    verifiedCanvas.current = liveRef.current;
    const timer = window.setInterval(captureSnapshot, 10_000);
    return () => {
      window.clearInterval(timer);
      captureSnapshot(false);
      verifiedCanvas.current = null;
    };
  }, [live, sessionKey, captureSnapshot]);

  const clearSnapshot = () => {
    verifiedCanvas.current = null;
    clearStartupCaptures();
    saveDesktopSnapshot(endpoint, undefined);
  };
  const openSettings = () => {
    env.clearFeedback();
    setModalView('settings');
    setOpen(true);
  };

  async function connect(password?: string, deploy = false, background = false) {
    if (!settingsScope.isCurrent()) return;
    if (!configured || !window.electronAPI?.sandbox?.companionScreenConnect) {
      openSettings();
      return;
    }
    setPreviewPaused(false);
    authenticated.current = null;
    computer.suppressAutomatic();
    const savedPassword = computer.takePassword();
    const credential = password ?? savedPassword;
    const dismissals = modalDismissals.current;
    const result = await screen.perform(deploy ? 'bootstrap' : 'connect', credential);
    if (!result || !settingsScope.isCurrent()) return;
    setAuth(null);
    setFailedSession(null);
    if (result.state === 'connected') {
      setViewer((previous) => ({
        attempt: previous.attempt + 1,
        retryKey: screenFailed ? JSON.stringify([endpoint, result.wsUrl]) : '',
        password: screenFailed ? credential || null : null,
      }));
      if (!background) setOpen(false);
    } else if (!background && modalDismissals.current === dismissals) {
      setOpen(true);
    }
  }

  async function connectFromModal(password?: string) {
    const dismissals = modalDismissals.current;
    if (challenge && modalView === 'auth') {
      // A live tunnel would otherwise return the same credential snapshot.
      const stopped = await screen.perform('disconnect');
      if (!settingsScope.isCurrent()) return;
      if (stopped?.state !== 'disconnected') {
        setModalView('settings');
        return;
      }
    }
    await connect(password, false, modalDismissals.current !== dismissals);
  }

  const wakeSavedDevice = useEffectEvent((password: string) => {
    setPreviewPaused(false);
    if (screen.status.state !== 'connected') void connect(password || undefined, false, true);
  });
  const wakeTarget = savedHostKey(options);
  useEffect(() => {
    if (!pendingWake || pendingWake.endpoint !== wakeTarget || screen.status.state === 'checking')
      return;
    setPendingWake(null);
    wakeSavedDevice(pendingWake.password);
  }, [pendingWake, wakeTarget, screen.status.state]);

  async function remove() {
    computer.suppressAutomatic();
    // A local detachment leaves the shared screen available to other Bots.
    // For a non-inherited binding, the main process checks the endpoint before disconnecting.
    if (
      env.bindingMode !== 'inherited' &&
      (status.state === 'connecting' || status.state === 'connected' || status.state === 'checking')
    ) {
      const stopped = await screen.perform('disconnect');
      if (stopped?.state !== 'disconnected') return;
    }
    if ((await env.remove()) && settingsScope.isCurrent()) {
      clearSnapshot();
      settingsScope.nextPassword = null;
      setAuth(null);
      setFailedSession(null);
      setPreviewPaused(false);
      setStreamingSession(null);
      authenticated.current = null;
      setViewer({ attempt: 0, retryKey: '', password: null });
    }
  }

  const fullPath =
    env.terminal?.active === 'local' && env.workspaceCwd && env.workspaceCwd !== '.'
      ? env.workspaceCwd
      : null;
  const notice = routeNotice(env, zh);
  const desktopSnapshot = configured && !needsHelp ? getDesktopSnapshot(endpoint) : undefined;
  const showStandby = !session || !!challenge || screenFailed || locallyAsleep;
  const retryRead =
    env.readError ||
    env.terminal?.backends.some((b) => b.name === env.terminal?.active && b.status !== 'ready');
  return (
    <div
      className="bot-env"
      role="group"
      aria-label={title}
      aria-busy={bindingPending || undefined}
    >
      <BotComputerMiniCard
        title={title}
        configured={configured}
        subtitle={previewStatus()}
        onInteraction={noteInteraction}
        expanded={botRunning && live}
        settingsLabel={settingsLabel}
        settingsDisabled={env.saving}
        onOpenSettings={openSettings}
        address={
          configured
            ? formatAddress(options.host, env.config.sshUser, env.config.sshPort)
            : undefined
        }
      >
        <div className="bot-env-preview-stack">
          {session && sessionKey && !locallyAsleep && (
            <div ref={liveRef} hidden={!!challenge || screenFailed} className="bot-env-live">
              <BotDesktopViewport
                key={sessionKey}
                language={language}
                title={title}
                poster={desktopSnapshot}
                onExpandedChange={setOverlayExpanded}
                initialCredentials={
                  authenticated.current?.session === sessionKey
                    ? authenticated.current.credentials
                    : undefined
                }
                onScreenConnected={() => {
                  setStreamingSession(sessionKey);
                  computer.clearPreviewBlock();
                  const verified =
                    authenticated.current?.session === sessionKey
                      ? authenticated.current.credentials
                      : undefined;
                  if (verified?.password) {
                    void window.electronAPI?.sandbox
                      ?.companionScreenSaveCredential?.({
                        host: session.host,
                        ...(session.user !== undefined ? { user: session.user } : {}),
                        ...(session.port !== undefined ? { port: session.port } : {}),
                        ...(session.keyPath !== undefined ? { keyPath: session.keyPath } : {}),
                        ...(session.remoteVncPort !== undefined
                          ? { remoteVncPort: session.remoteVncPort }
                          : {}),
                        ...(session.wslDistro !== undefined
                          ? { wslDistro: session.wslDistro }
                          : {}),
                        password: verified.password,
                        remember: verified.remember ?? true,
                      })
                      .catch(() => {});
                  }
                  clearStartupCaptures();
                  startupCaptureTimers.current = [1200, 3500].map((delay) =>
                    window.setTimeout(captureSnapshot, delay)
                  );
                }}
                session={
                  JSON.stringify([endpoint, session.wsUrl]) === viewer.retryKey
                    ? { ...session, vncPassword: viewer.password }
                    : session
                }
                onCredentialsRequired={(types, submit) => {
                  clearSnapshot();
                  computer.blockPreview();
                  setAuth({
                    types,
                    submit: (credentials) => {
                      authenticated.current = { session: sessionKey, credentials };
                      if (credentials.password) {
                        void window.electronAPI?.sandbox
                          ?.companionScreenSaveCredential?.({
                            host: session.host,
                            ...(session.user !== undefined ? { user: session.user } : {}),
                            ...(session.port !== undefined ? { port: session.port } : {}),
                            ...(session.keyPath !== undefined ? { keyPath: session.keyPath } : {}),
                            ...(session.remoteVncPort !== undefined
                              ? { remoteVncPort: session.remoteVncPort }
                              : {}),
                            ...(session.wslDistro !== undefined
                              ? { wslDistro: session.wslDistro }
                              : {}),
                            password: credentials.password,
                            remember: credentials.remember ?? true,
                          })
                          .catch(() => {});
                      }
                      submit(credentials);
                    },
                    session: sessionKey,
                  });
                  setModalView('auth');
                  setOpen(true);
                }}
                onScreenError={(reason) => {
                  computer.blockPreview();
                  authenticated.current = null;
                  setAuth(null);
                  if (reason && /auth|security|verification|凭据|锁定|校验|验证/i.test(reason)) {
                    clearSnapshot();
                    void window.electronAPI?.sandbox
                      ?.companionScreenClearCredential?.({
                        host: session.host,
                        ...(session.user !== undefined ? { user: session.user } : {}),
                        ...(session.port !== undefined ? { port: session.port } : {}),
                        ...(session.keyPath !== undefined ? { keyPath: session.keyPath } : {}),
                        ...(session.remoteVncPort !== undefined
                          ? { remoteVncPort: session.remoteVncPort }
                          : {}),
                        ...(session.wslDistro !== undefined
                          ? { wslDistro: session.wslDistro }
                          : {}),
                      })
                      .catch(() => {});
                  }
                  setFailedSession({ key: sessionKey, reason });
                  setModalView('settings');
                  setOpen(true);
                }}
              />
              {live && canSleep && (
                <button
                  type="button"
                  className="bot-env-sleep"
                  aria-label={zh ? '暂停预览' : 'Pause preview'}
                  title={zh ? '暂停预览' : 'Pause preview'}
                  onClick={() => {
                    captureSnapshot();
                    setStreamingSession(null);
                    setPreviewPaused(true);
                  }}
                >
                  <Pause size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          <button
            type="button"
            className="bot-env-card-preview bot-env-card-standby"
            data-visible={showStandby}
            aria-hidden={bindingPending || !showStandby}
            tabIndex={showStandby && !bindingPending ? undefined : -1}
            title={configured ? previewLabel : remoteHostHint}
            aria-label={previewLabel}
            disabled={busy || connecting || (!configured && !env.canConfigure)}
            onClick={() => {
              if (locallyAsleep) {
                setPreviewPaused(false);
              } else if (challenge) {
                setModalView('auth');
                setOpen(true);
              } else if (screenFailed) openSettings();
              else if (configured && status.state !== 'needs_vnc_setup') void connect();
              else openSettings();
            }}
          >
            <span className="bot-env-standby-backdrop" aria-hidden="true">
              {desktopSnapshot ? (
                <img src={desktopSnapshot} alt="" />
              ) : (
                <span className="bot-env-standby-silhouette" />
              )}
            </span>
            {connecting ? (
              <LoaderCircle className="bot-env-spinner" size={21} />
            ) : !configured && !bindingPending ? (
              <Monitor size={22} />
            ) : null}
          </button>
        </div>
      </BotComputerMiniCard>
      {fullPath && (
        <p className="bot-env-workspace" title={fullPath}>
          {fullPath}
        </p>
      )}
      {notice && <p className="bot-env-message">{notice}</p>}
      {!open && <EnvironmentFeedback env={env} zh={zh} />}
      {retryRead && (
        <button
          type="button"
          className="bot-env-link"
          disabled={busy}
          onClick={() => void env.refresh()}
        >
          {zh ? '重新检查状态' : 'Recheck status'}
        </button>
      )}
      {open && (
        <CompanionDeviceModal
          key={endpoint}
          env={env}
          boundDevices={[...boundDevices.values()]}
          screen={screen}
          zh={zh}
          challenge={challenge}
          preferSettings={modalView === 'settings'}
          onShowSettings={() => setModalView('settings')}
          onShowAuth={() => setModalView('auth')}
          screenFailed={screenFailed}
          screenError={screenFailed ? failedSession.reason : undefined}
          onClose={() => {
            modalDismissals.current++;
            setOpen(false);
            if (triggeredModalActiveRef.current) {
              triggeredModalActiveRef.current = false;
              deviceModalSettledRef.current?.({ saved: false });
            }
          }}
          onSignedIn={() => {
            setAuth(null);
            setOpen(false);
          }}
          onConnect={(password) => void connectFromModal(password)}
          onBootstrap={() => void connect(undefined, true)}
          onRemove={() => void remove()}
          onDisconnect={async () => {
            computer.suppressAutomatic();
            await screen.perform('disconnect');
          }}
          onSaved={(config, password, keepOpen) => {
            if (!settingsScope.isCurrent()) return;
            const savedOptions = companionScreenOptions(config);
            settingsScope.nextPassword = password
              ? { endpoint: companionEndpointKey(savedOptions), password }
              : null;
            setPreviewPaused(false);
            setPendingWake({
              endpoint: savedHostKey(savedOptions),
              password,
            });
            if (!keepOpen) setOpen(false);
            if (triggeredModalActiveRef.current) {
              triggeredModalActiveRef.current = false;
              deviceModalSettledRef.current?.({
                saved: true,
                hostLabel: config.deviceAlias?.trim() || config.sshHost,
              });
            }
          }}
        />
      )}
    </div>
  );
}

export function BotEnvironmentCard(props: Props) {
  return (
    <CardErrorBoundary language={props.language} key={JSON.stringify(props.profile)}>
      <ProfileEnvironmentCard {...props} />
    </CardErrorBoundary>
  );
}

function ProfileEnvironmentCard(props: Props) {
  const computer = useBotComputer(props);
  return <BotEnvironmentCardView language={props.language} computer={computer} />;
}
