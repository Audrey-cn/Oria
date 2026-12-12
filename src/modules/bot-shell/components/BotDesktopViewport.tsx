import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import { Expand, Eye, Maximize2, Minimize2, MousePointer2, Scan } from 'lucide-react';
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useEscapeDismissLayer } from '@/shared/hooks/useEscapeDismissLayer';
import { useBrowserViewOcclusion } from '@/shared/lib/browserViewOcclusion';
import {
  interceptPreviewClose,
  registerPreviewCloseInterceptor,
} from '@/shared/lib/previewCloseInterceptors';
import {
  useDesktopConnection,
  type Credentials,
  type DesktopConnectionProps,
  type ScreenProps,
} from '../hooks/useDesktopConnection';
import type { BotLanguage } from '../model/types';
import './bot-desktop-viewport.css';

type Props = DesktopConnectionProps & {
  language: BotLanguage;
  title?: string;
  poster?: string;
  initialCredentials?: Credentials;
  onExpandedChange?: (expanded: boolean) => void;
};
type LocalizedScreenProps = ScreenProps & Props;

const labels = {
  en: {
    take: 'Take Control',
    view: 'Open computer window',
    expanded: 'Expanded in window',
    title: 'Human Takeover · Companion Screen',
    return: 'Return to Bot',
    reconnect: 'Reconnect',
    connecting: 'Connecting to desktop…',
    connected: 'Desktop connected',
    disconnected: 'Desktop disconnected',
    failed: 'Desktop connection failed',
    interactive: 'Interactive desktop. Press Escape to return to Bot.',
  },
  zh: {
    take: '接管画面',
    view: '打开电脑窗口',
    expanded: '已在独立窗口展开',
    title: '人工接管中 · 副主机画面',
    return: '交还 Bot',
    reconnect: '重新连接',
    connecting: '正在连接桌面…',
    connected: '桌面已连接',
    disconnected: '桌面连接已断开',
    failed: '桌面连接失败',
    interactive: '交互式桌面。按 Escape 可交还 Bot。',
  },
};

function MiniPoster({
  target,
  poster,
  connected,
}: {
  target: RefObject<HTMLElement | null>;
  poster?: string;
  connected: boolean;
}) {
  const [frameReady, setFrameReady] = useState(false);
  useLayoutEffect(() => {
    if (!connected) {
      setFrameReady(false);
      return;
    }
    const sample = document.createElement('canvas');
    sample.width = sample.height = 8;
    const context = sample.getContext('2d', { willReadFrequently: true });
    if (!context) return;
    let timer: number;
    const checkFrame = () => {
      const canvas = target.current?.querySelector('canvas');
      if (canvas?.width && canvas.height) {
        try {
          context.clearRect(0, 0, 8, 8);
          context.drawImage(canvas, 0, 0, 8, 8);
          const { data } = context.getImageData(0, 0, 8, 8);
          // noVNC starts transparent. An opaque black desktop is a real frame too.
          if (data.every((value, index) => index % 4 !== 3 || value === 255)) {
            setFrameReady(true);
            return;
          }
        } catch {
          // Keep the endpoint's poster while the framebuffer is being resized.
        }
      }
      timer = window.setTimeout(checkFrame, 100);
    };
    checkFrame();
    return () => window.clearTimeout(timer);
  }, [connected, target]);
  if (connected && frameReady) return null;
  return poster ? (
    <img src={poster} alt="" aria-hidden="true" className="bot-desktop-mini-poster" />
  ) : (
    <span className="bot-env-standby-silhouette" aria-hidden="true" />
  );
}

function MiniPreview(props: LocalizedScreenProps) {
  const { target, connection, errorReason } = useDesktopConnection<HTMLSpanElement>(props, true);
  return (
    <>
      <span ref={target} className="bot-desktop-mini-screen" aria-hidden="true" inert />
      <MiniPoster target={target} poster={props.poster} connected={connection === 'connected'} />
      <span className="sr-only" role="status">
        {errorReason ?? labels[props.language][connection]}
      </span>
    </>
  );
}

function ReadOnlyDesktop(props: Props) {
  const credentials = useRef<Credentials>(
    props.initialCredentials ??
      (props.session.vncPassword ? { password: props.session.vncPassword } : {})
  );
  return <MiniPreview {...props} credentials={credentials} />;
}

export function CompanionDesktopPreview(props: Props) {
  return <ReadOnlyDesktop key={props.session.wsUrl} {...props} />;
}

/** null while a native window's initial state is unknown. */
export function useComputerWindowOpen() {
  const sandbox = window.electronAPI?.sandbox;
  const native = !!sandbox?.computerWindowOpen;
  const [open, setOpen] = useState<boolean | null>(native ? null : false);
  useLayoutEffect(() => {
    if (!native) return;
    let received = false;
    let active = true;
    const off = sandbox?.onComputerWindowState?.((state) => {
      received = true;
      if (active) setOpen(state.open);
    });
    async function read() {
      let initial = false;
      try {
        initial = (await sandbox?.computerWindowStatus?.())?.open ?? false;
      } catch {
        // A later native broadcast can still update the preview.
      }
      if (active && !received) setOpen(initial);
    }
    void read();
    return () => {
      active = false;
      off?.();
    };
  }, [native, sandbox]);
  return open;
}

function TakeoverDialog({ onReturn, ...props }: LocalizedScreenProps & { onReturn: () => void }) {
  const isVisible = useContext(BotSurfaceVisibleContext);
  const [attempt, setAttempt] = useState(0);
  const { target, client, connection, errorReason } = useDesktopConnection<HTMLDivElement>(
    props,
    !isVisible,
    attempt
  );
  const t = labels[props.language];
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnRef = useRef<HTMLButtonElement>(null);
  useBrowserViewOcclusion(isVisible);
  useEscapeDismissLayer({ enabled: isVisible, priority: 300, onDismiss: onReturn });
  useLayoutEffect(() => {
    if (!isVisible) return;
    const dialog = dialogRef.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    returnRef.current?.focus();
    const unregisterClose = registerPreviewCloseInterceptor(() => {
      onReturn();
      return true;
    });
    return () => {
      unregisterClose();
      if (dialog.close) dialog.close();
      else dialog.open = false;
      if (opener?.isConnected) opener.focus();
    };
  }, [isVisible, onReturn]);
  return createPortal(
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal={isVisible || undefined}
      aria-hidden={!isVisible}
      inert={!isVisible}
      aria-labelledby={titleId}
      data-bot-modal-host=""
      className="bot-desktop-modal"
      onClick={(event) => {
        if (event.target === dialogRef.current) interceptPreviewClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        interceptPreviewClose();
      }}
    >
      <header className="bot-desktop-toolbar">
        <h2 id={titleId}>{t.title}</h2>
        <span className="bot-desktop-connection" data-connection={connection} role="status">
          {errorReason ?? t[connection]}
        </span>
        <button
          type="button"
          disabled={connection !== 'connected'}
          onClick={() => client.current?.sendCtrlAltDel()}
        >
          Ctrl+Alt+Del
        </button>
        <button type="button" onClick={() => setAttempt((current) => current + 1)}>
          {t.reconnect}
        </button>
        <button type="button" ref={returnRef} className="bot-desktop-primary" onClick={onReturn}>
          {t.return}
        </button>
      </header>
      <div
        ref={target}
        className="bot-desktop-screen"
        role="group"
        aria-label={t.interactive}
        tabIndex={0}
        onFocus={(event) => {
          if (event.target === event.currentTarget) client.current?.focus();
        }}
      />
    </dialog>,
    document.body
  );
}

function LiveDesktop(props: Props) {
  const [takeover, setTakeover] = useState(false);
  const returnToPreview = useCallback(() => setTakeover(false), []);
  const credentials = useRef<Credentials>(
    props.initialCredentials ??
      (props.session.vncPassword ? { password: props.session.vncPassword } : {})
  );
  const t = labels[props.language];
  return (
    <>
      <button
        type="button"
        className="bot-env-card-preview"
        aria-label={t.take}
        title={t.take}
        aria-haspopup="dialog"
        aria-expanded={takeover}
        onClick={(event) => {
          event.currentTarget.focus();
          setTakeover(true);
        }}
      >
        {!takeover && <MiniPreview {...props} credentials={credentials} />}
        <Expand className="bot-desktop-expand" size={16} aria-hidden="true" />
      </button>
      {takeover && (
        <TakeoverDialog {...props} credentials={credentials} onReturn={returnToPreview} />
      )}
    </>
  );
}

function PersistentDesktopViewport(props: Props) {
  const isVisible = useContext(BotSurfaceVisibleContext);
  const [expanded, setExpanded] = useState(false);
  const [takeover, setTakeover] = useState(false);
  const [displayMode, setDisplayMode] = useState<'fit' | 'fill'>('fit');
  const [maximized, setMaximized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [frameBox, setFrameBox] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const credentials = useRef<Credentials>(
    props.initialCredentials ??
      (props.session.vncPassword ? { password: props.session.vncPassword } : {})
  );
  const hostRef = useRef<HTMLDivElement | null>(null);
  if (!hostRef.current && typeof document !== 'undefined') {
    const el = document.createElement('div');
    el.className = 'bot-desktop-persistent-host';
    hostRef.current = el;
  }
  const miniSlotRef = useRef<HTMLDivElement>(null);
  const expandedSlotRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const t = labels[props.language];
  const zh = props.language === 'zh';

  const shrink = useCallback(() => {
    if (document.fullscreenElement && document.exitFullscreen) {
      void document.exitFullscreen().catch(() => {});
    }
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setTakeover(false);
    setExpanded(false);
    setMaximized(false);
  }, []);

  const onExpandedChange = props.onExpandedChange;
  useEffect(() => {
    onExpandedChange?.(expanded);
    return () => {
      onExpandedChange?.(false);
    };
  }, [expanded, onExpandedChange]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(document.fullscreenElement === frameRef.current);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = frameRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen?.().catch(() => {});
    } else {
      void el.requestFullscreen?.().catch(() => {});
    }
  }, []);

  const startMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (maximized || isFullscreen || event.button !== 0) return;
      if ((event.target as HTMLElement).closest('button')) return;
      const frame = frameRef.current;
      if (!frame) return;
      event.preventDefault();
      const rect = frame.getBoundingClientRect();
      const startX = event.clientX;
      const startY = event.clientY;
      const origX = rect.left;
      const origY = rect.top;
      const w = rect.width;
      const h = rect.height;
      const onMove = (e: PointerEvent) => {
        const nextX = Math.max(8, Math.min(window.innerWidth - 120, origX + (e.clientX - startX)));
        const nextY = Math.max(36, Math.min(window.innerHeight - 80, origY + (e.clientY - startY)));
        setFrameBox({ x: nextX, y: nextY, w, h });
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [maximized, isFullscreen]
  );

  const startResize = useCallback(
    (edge: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw') =>
      (event: ReactPointerEvent<HTMLDivElement>) => {
        if (maximized || isFullscreen || event.button !== 0) return;
        const frame = frameRef.current;
        if (!frame) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = frame.getBoundingClientRect();
        const startX = event.clientX;
        const startY = event.clientY;
        const orig = { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
        const minW = 480;
        const minH = 340;
        const onMove = (e: PointerEvent) => {
          const dx = e.clientX - startX;
          const dy = e.clientY - startY;
          let { x, y, w, h } = orig;
          if (edge.includes('e'))
            w = Math.max(minW, Math.min(window.innerWidth - x - 8, orig.w + dx));
          if (edge.includes('s'))
            h = Math.max(minH, Math.min(window.innerHeight - y - 8, orig.h + dy));
          if (edge.includes('w')) {
            const nextW = Math.max(minW, Math.min(orig.x + orig.w - 8, orig.w - dx));
            x = orig.x + (orig.w - nextW);
            w = nextW;
          }
          if (edge.includes('n')) {
            const nextH = Math.max(minH, Math.min(orig.y + orig.h - 36, orig.h - dy));
            y = orig.y + (orig.h - nextH);
            h = nextH;
          }
          setFrameBox({ x, y, w, h });
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      },
    [maximized, isFullscreen]
  );

  const { client, connection, errorReason } = useDesktopConnection<HTMLDivElement>(
    {
      ...props,
      credentials,
      resizeSession: false,
    },
    !(expanded && takeover && isVisible),
    0,
    expanded && takeover && isVisible,
    hostRef
  );

  // Reparent the single live noVNC host node between mini card and expanded overlay
  // without ever unmounting the canvas or disconnecting the RFB session.
  useLayoutEffect(() => {
    const host = hostRef.current;
    const slot = expanded ? expandedSlotRef.current : miniSlotRef.current;
    if (host && slot && host.parentNode !== slot) {
      slot.appendChild(host);
    }
    if (expanded && takeover && isVisible) {
      client.current?.focus();
    }
  }, [expanded, takeover, isVisible, client]);

  useEffect(() => {
    return () => {
      hostRef.current?.remove();
    };
  }, []);

  useBrowserViewOcclusion(expanded && isVisible);
  useEscapeDismissLayer({
    enabled: expanded && isVisible && !isFullscreen,
    priority: 300,
    onDismiss: shrink,
  });

  useLayoutEffect(() => {
    if (!expanded || !isVisible) return;
    return registerPreviewCloseInterceptor(() => {
      shrink();
      return true;
    });
  }, [expanded, isVisible, shrink]);

  const customStyle =
    !maximized && !isFullscreen && frameBox
      ? {
          position: 'fixed' as const,
          left: frameBox.x,
          top: frameBox.y,
          width: frameBox.w,
          height: frameBox.h,
        }
      : undefined;

  const overlay =
    expanded && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="bot-desktop-overlay-backdrop"
            data-maximized={maximized ? 'true' : undefined}
            role="dialog"
            aria-modal="true"
            aria-label={props.title || props.session.host}
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) {
                event.stopPropagation();
                shrink();
              }
            }}
          >
            <div
              ref={frameRef}
              className="bot-desktop-overlay-frame"
              data-maximized={maximized ? 'true' : undefined}
              style={customStyle}
              onPointerDown={(event) => event.stopPropagation()}
            >
              {!maximized && !isFullscreen && (
                <>
                  <div
                    className="bot-desktop-resize bot-desktop-resize-n"
                    onPointerDown={startResize('n')}
                  />
                  <div
                    className="bot-desktop-resize bot-desktop-resize-s"
                    onPointerDown={startResize('s')}
                  />
                  <div
                    className="bot-desktop-resize bot-desktop-resize-e"
                    onPointerDown={startResize('e')}
                  />
                  <div
                    className="bot-desktop-resize bot-desktop-resize-w"
                    onPointerDown={startResize('w')}
                  />
                  <div
                    className="bot-desktop-resize bot-desktop-resize-nw"
                    onPointerDown={startResize('nw')}
                  />
                  <div
                    className="bot-desktop-resize bot-desktop-resize-ne"
                    onPointerDown={startResize('ne')}
                  />
                  <div
                    className="bot-desktop-resize bot-desktop-resize-sw"
                    onPointerDown={startResize('sw')}
                  />
                  <div
                    className="bot-desktop-resize bot-desktop-resize-se"
                    onPointerDown={startResize('se')}
                  />
                </>
              )}
              <header
                className="bot-desktop-overlay-header"
                onPointerDown={startMove}
                onDoubleClick={() => setMaximized((value) => !value)}
              >
                <div className="bot-desktop-overlay-heading">
                  <span className="bot-desktop-overlay-dot" data-state={connection} />
                  <strong>{props.title || props.session.host}</strong>
                  <span className="bot-desktop-overlay-sub">
                    {takeover
                      ? zh
                        ? '接管中 · 鼠标与键盘已直通'
                        : 'Take Control active'
                      : zh
                        ? '仅观看模式'
                        : 'View Only'}
                  </span>
                </div>
                <div className="bot-desktop-overlay-actions">
                  <button
                    type="button"
                    className="bot-desktop-overlay-btn"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      setMaximized((value) => !value);
                    }}
                    title={
                      maximized
                        ? zh
                          ? '还原尺寸'
                          : 'Restore size'
                        : zh
                          ? '铺满窗口'
                          : 'Fill window'
                    }
                  >
                    <Maximize2 size={13} aria-hidden="true" />
                    <span>
                      {maximized ? (zh ? '还原' : 'Restore') : zh ? '铺满窗口' : 'Maximize'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="bot-desktop-overlay-btn"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleFullscreen();
                    }}
                    title={
                      isFullscreen
                        ? zh
                          ? '退出全屏'
                          : 'Exit fullscreen'
                        : zh
                          ? '全屏'
                          : 'Fullscreen'
                    }
                  >
                    <Scan size={13} aria-hidden="true" />
                    <span>
                      {isFullscreen ? (zh ? '退出全屏' : 'Exit FS') : zh ? '全屏' : 'Fullscreen'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="bot-desktop-overlay-btn bot-desktop-overlay-shrink"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      shrink();
                    }}
                    title={
                      zh ? '缩回右侧预览（不断开连接）' : 'Shrink to preview (keeps connection)'
                    }
                  >
                    <Minimize2 size={13} aria-hidden="true" />
                    <span>{zh ? '缩回' : 'Shrink'}</span>
                  </button>
                </div>
              </header>
              <div className="bot-desktop-overlay-stage">
                <div
                  ref={expandedSlotRef}
                  className="bot-desktop-overlay-screen"
                  data-display-mode={displayMode}
                  inert={!takeover}
                />
              </div>
              <footer className="bot-desktop-overlay-footer">
                <div
                  className="bot-desktop-overlay-pills"
                  role="group"
                  aria-label={zh ? '桌面输入' : 'Desktop input'}
                >
                  <button type="button" aria-pressed={!takeover} onClick={() => setTakeover(false)}>
                    <Eye size={15} aria-hidden="true" />
                    <span>{zh ? '仅观看' : 'View Only'}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={takeover}
                    onClick={() => {
                      setTakeover(true);
                      client.current?.focus();
                    }}
                  >
                    <MousePointer2 size={14} aria-hidden="true" />
                    <span>{zh ? '接管' : 'Take Control'}</span>
                  </button>
                </div>
                <div
                  className="bot-desktop-overlay-pills"
                  role="group"
                  aria-label={zh ? '显示模式' : 'Display mode'}
                >
                  <button
                    type="button"
                    aria-pressed={displayMode === 'fit'}
                    onClick={() => setDisplayMode('fit')}
                  >
                    {zh ? '适应' : 'Fit'}
                  </button>
                  <button
                    type="button"
                    aria-pressed={displayMode === 'fill'}
                    onClick={() => setDisplayMode('fill')}
                  >
                    {zh ? '铺满' : 'Fill'}
                  </button>
                </div>
              </footer>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <div className="bot-desktop-native-preview">
      <button
        type="button"
        className="bot-env-card-preview"
        aria-label={expanded ? t.expanded : t.view}
        title={t.view}
        onClick={() => {
          setExpanded(true);
          setTakeover(false);
        }}
      >
        <div ref={miniSlotRef} className="bot-desktop-mini-screen" aria-hidden="true" inert />
        <MiniPoster target={hostRef} poster={props.poster} connected={connection === 'connected'} />
        {expanded && (
          <span className="bot-desktop-expanded">
            <Expand size={14} aria-hidden="true" />
            {zh ? '已放大查看' : 'Expanded'}
          </span>
        )}
        <span className="sr-only" role="status">
          {errorReason ?? t[connection]}
        </span>
      </button>
      {!expanded && (
        <button
          type="button"
          className="bot-desktop-take"
          aria-label={t.take}
          title={t.take}
          onClick={() => {
            setExpanded(true);
            setTakeover(true);
          }}
        >
          <MousePointer2 size={11} aria-hidden="true" />
          {t.take}
        </button>
      )}
      {overlay}
    </div>
  );
}

export function BotDesktopViewport(props: Props) {
  // Use single persistent RFB connection across thumbnail <-> expanded overlay so
  // expanding/shrinking never drops the VNC socket or triggers macOS re-locking.
  return window.electronAPI?.sandbox?.computerWindowOpen ? (
    <PersistentDesktopViewport key={props.session.wsUrl} {...props} />
  ) : (
    <LiveDesktop key={props.session.wsUrl} {...props} />
  );
}
