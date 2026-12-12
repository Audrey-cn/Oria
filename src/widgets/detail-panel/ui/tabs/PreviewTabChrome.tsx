import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  Clipboard,
  Download,
  Eraser,
  ExternalLink,
  FolderOpen,
  Globe2,
  Image,
  Maximize2,
  MessageSquarePlus,
  Monitor,
  MoreHorizontal,
  Minus,
  Pause,
  Play,
  Lock,
  Code2,
  Search,
  Plus,
  RefreshCw,
  Send,
  Share2,
  SlidersHorizontal,
  SquareMousePointer,
  Terminal,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type RefObject,
  type SetStateAction,
} from 'react';
import { Popover } from '../../../../shared/ui/Popover';
import { useEscapeDismissLayer } from '../../../../shared/hooks/useEscapeDismissLayer';
import { copyText } from '../../../../shared/utils';
import { isHttpOrHttpsUrl } from '../../../../shared/lib/artifactPreviewKind';
import { isLocalPreviewUrl } from '../../../../shared/lib/browserUrls';
import type { BrowserPlaywrightEvent, PreviewTabItem, ViewportPreset } from './PreviewTab.types';
import { copy, playwrightStatusDotClass, viewportPresets } from './PreviewTab.utils';

type PreviewCopy = (typeof copy)['en'];
const iconButtonBaseClass =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors disabled:cursor-not-allowed disabled:text-text-600';
const iconButtonClass = `${iconButtonBaseClass} text-text-400 hover:bg-control-hover hover:text-text-100 active:bg-control-active`;
const browserZoomLevels = [0.5, 0.75, 0.85, 1, 1.25, 1.5, 2];
const descendingBrowserZoomLevels = [...browserZoomLevels].reverse();
const browserPopoverTrigger = '[data-browser-popover-trigger]';

type BrowserPopover = 'site' | 'downloads' | 'share';
type DownloadAction = 'pause' | 'resume' | 'cancel' | 'open' | 'show-in-folder';

interface BrowserToolbarActions {
  popover: BrowserPopover | null;
  onPopoverChange: (popover: BrowserPopover | null) => void;
  onClearSiteData?: (origin: string) => void;
  onCopyPageText?: () => void;
  downloads: BrowserViewDownloadEvent[];
  onDownloadAction: (downloadId: string, action: DownloadAction) => void;
  isPickingElement: boolean;
  onToggleElementPicker: () => void;
}

const getPreviewMenuItems = (menuRef: RefObject<HTMLDivElement | null>, itemSelector: string) =>
  Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(itemSelector) ?? []).filter(
    (item) => !item.disabled
  );

const focusPreviewMenuItem = (
  menuRef: RefObject<HTMLDivElement | null>,
  itemSelector: string,
  index: number
) => {
  const items = getPreviewMenuItems(menuRef, itemSelector);
  if (items.length === 0) return;
  items[(index + items.length) % items.length]?.focus();
};

const handlePreviewMenuKeyDown = (
  event: KeyboardEvent<HTMLDivElement>,
  menuRef: RefObject<HTMLDivElement | null>,
  itemSelector: string
) => {
  const items = getPreviewMenuItems(menuRef, itemSelector);
  const currentIndex = items.findIndex((item) => item === document.activeElement);

  if (event.key === 'ArrowDown') {
    event.preventDefault();
    focusPreviewMenuItem(menuRef, itemSelector, currentIndex + 1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    focusPreviewMenuItem(menuRef, itemSelector, currentIndex - 1);
  } else if (event.key === 'Home') {
    event.preventDefault();
    focusPreviewMenuItem(menuRef, itemSelector, 0);
  } else if (event.key === 'End') {
    event.preventDefault();
    focusPreviewMenuItem(menuRef, itemSelector, items.length - 1);
  }
};

interface PreviewToolbarProps {
  t: PreviewCopy;
  address: string;
  activePreview?: PreviewTabItem;
  activeUrl: string;
  canGoBack: boolean;
  canGoForward: boolean;
  viewport: ViewportPreset;
  isCommentMode: boolean;
  hasPendingComments: boolean;
  isToolsOpen?: boolean;
  isViewportMenuOpen?: boolean;
  isDeviceToolbarVisible?: boolean;
  isFloatingComposerVisible?: boolean;
  zoomLevel: number;
  browserCapabilities?: BrowserCapabilitiesResponse | null;
  capabilitySummary?: string;
  toolsButtonRef?: RefObject<HTMLButtonElement | null>;
  viewportButtonRef?: RefObject<HTMLButtonElement | null>;
  setAddress: Dispatch<SetStateAction<string>>;
  setIsToolsOpen?: (open: boolean) => void;
  setIsViewportMenuOpen?: Dispatch<SetStateAction<boolean>>;
  onBackForward: (direction: -1 | 1) => void;
  onReload: () => void;
  onOpen: (rawValue?: string) => void;
  onNavigate: (url: string) => void;
  onViewport: (preset: ViewportPreset) => void;
  /** A standalone viewer has no composer that could receive an attachment. */
  copyOnCapture?: boolean;
  onCapture: () => void;
  onCopyScreenshot: () => void;
  /** Save the page screenshot as a PNG through the system save dialog. */
  onSaveImage?: () => void;
  onAnnotationToggle: () => void;
  onClearComments: () => void;
  onAssets: () => void;
  onVisibility?: () => void;
  onOpenExternal: () => void;
  onSendToChat: () => void;
  onToggleDeviceToolbar?: () => void;
  onToggleFloatingComposer?: () => void;
  onZoom: (zoomLevel: number) => void;
  /** Single-row chrome for the native browser tab. */
  showBrowserControls?: boolean;
  browserActions?: BrowserToolbarActions;
  isLoading?: boolean;
  faviconUrl?: string;
  onStop?: () => void;
  onDevTools?: () => void;
  devToolsOpen?: boolean;
  audioMuted?: boolean;
  onToggleAudio?: () => void;
  onFind?: () => void;
  onCopyUrl?: () => void | Promise<void>;
  consoleExpanded?: boolean;
  onToggleConsole?: () => void;
}

export function PreviewToolbar({
  t,
  address,
  activePreview,
  activeUrl,
  canGoBack,
  canGoForward,
  viewport,
  isCommentMode,
  hasPendingComments,
  isToolsOpen = false,
  isViewportMenuOpen = false,
  zoomLevel,
  browserCapabilities,
  capabilitySummary,
  toolsButtonRef,
  viewportButtonRef,
  setAddress,
  setIsToolsOpen = () => {},
  setIsViewportMenuOpen,
  onBackForward,
  onReload,
  onOpen,
  onNavigate,
  onViewport,
  copyOnCapture = false,
  onCapture,
  onCopyScreenshot,
  onSaveImage,
  onAnnotationToggle,
  onClearComments,
  onAssets,
  onOpenExternal,
  onSendToChat,
  onZoom,
  showBrowserControls = false,
  browserActions,
  isLoading = activePreview?.status === 'loading',
  faviconUrl,
  onStop,
  onDevTools,
  devToolsOpen = false,
  audioMuted = false,
  onToggleAudio,
  onFind,
  onCopyUrl,
  consoleExpanded,
  onToggleConsole,
}: PreviewToolbarProps) {
  const [copyStatus, setCopyStatus] = useState('');
  const toolsMenuRef = useRef<HTMLDivElement>(null);
  const toolsMenuId = useId();
  const browserPopoverId = useId();
  const siteButtonRef = useRef<HTMLButtonElement>(null);
  const downloadsButtonRef = useRef<HTMLButtonElement>(null);
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const browserPopoverRef = useRef<HTMLDivElement>(null);
  const zh = t.zoom === '缩放';
  const audioLabel = audioMuted ? (zh ? '取消静音' : 'Unmute tab') : zh ? '静音标签页' : 'Mute tab';
  const browserPopover = showBrowserControls ? browserActions?.popover : null;
  const browserLabels = {
    site: zh ? '站点设置' : 'Site settings',
    downloads: zh ? '下载' : 'Downloads',
    share: zh ? '分享' : 'Share',
  };
  const browserAnchors = {
    site: siteButtonRef,
    downloads: downloadsButtonRef,
    share: shareButtonRef,
  };
  const elementPickerLabel = zh ? '选择元素' : 'Select Element';
  const downloads = browserActions?.downloads ?? [];
  const downloadCount = downloads.filter(
    (item) => isActiveDownload(item) || item.state === 'completed'
  ).length;
  const secure = /^https:/i.test(activeUrl);
  const canShare = isHttpOrHttpsUrl(activeUrl);
  const origin = canShare ? new URL(activeUrl).origin : null;
  const captureAction = copyOnCapture ? (zh ? '复制截图' : 'Copy screenshot') : t.capture;
  const localOnly = isLocalPreviewUrl(activeUrl);
  const localOnlyLabel = localOnly ? (zh ? '仅本机可打开' : 'Local only') : '';
  const localOnlyDescription = localOnly
    ? zh
      ? '朋友打不开本机地址。可以复制截图发给对方。'
      : 'Others can’t open this address. Copy a screenshot to share the page.'
    : '';

  useEffect(() => {
    if (browserPopover) browserPopoverRef.current?.focus();
  }, [browserPopover]);

  useEffect(() => {
    if (showBrowserControls || !isToolsOpen) return;

    const timeout = window.setTimeout(() => {
      focusPreviewMenuItem(toolsMenuRef, '[data-preview-tools-menu-item]', 0);
    }, 120);

    return () => window.clearTimeout(timeout);
  }, [isToolsOpen, showBrowserControls]);

  const closeToolsMenu = () => setIsToolsOpen(false);
  const runMenuAction = (action: () => void) => () => {
    action();
    closeToolsMenu();
  };
  const closeBrowserPopover = () => {
    browserActions?.onPopoverChange(null);
    if (browserPopover) browserAnchors[browserPopover].current?.focus();
  };
  const runBrowserAction = (action: () => void) => () => {
    closeBrowserPopover();
    action();
  };
  const popoverButtonProps = (popover: BrowserPopover, className = '') => ({
    ref: browserAnchors[popover],
    onClick: () => browserActions?.onPopoverChange(browserPopover === popover ? null : popover),
    className: `${iconButtonClass} ${className} ${browserPopover === popover ? 'bg-control-active text-text-100' : ''}`,
    'aria-label': browserLabels[popover],
    'aria-controls': browserPopover === popover ? browserPopoverId : undefined,
    'aria-expanded': browserPopover === popover,
    'aria-haspopup': 'dialog' as const,
    title: browserLabels[popover],
    'data-browser-popover-trigger': true,
  });

  useEscapeDismissLayer({
    enabled: isViewportMenuOpen,
    onDismiss: () => {
      setIsViewportMenuOpen?.(false);
      viewportButtonRef?.current?.focus();
    },
    priority: 10000,
  });
  useEscapeDismissLayer({
    enabled: !showBrowserControls && isToolsOpen,
    onDismiss: () => {
      closeToolsMenu();
      toolsButtonRef?.current?.focus();
    },
    priority: 10000,
  });
  const toolsButton = (
    <button
      ref={toolsButtonRef}
      type="button"
      onClick={() => setIsToolsOpen(!isToolsOpen)}
      className="flex h-7 w-6 shrink-0 items-center justify-center rounded text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50"
      aria-label={t.menu}
      aria-controls={isToolsOpen ? toolsMenuId : undefined}
      aria-expanded={isToolsOpen}
      aria-haspopup="menu"
      title={t.menu}
      data-preview-address-menu-button
    >
      <MoreHorizontal size={14} />
    </button>
  );
  return (
    <div className="relative min-w-0 shrink-0">
      {isLoading ? (
        <div
          data-browser-loading-progress
          role="progressbar"
          aria-label={t.loading}
          className="absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse rounded-full bg-accent"
        />
      ) : null}
      {!showBrowserControls && activePreview?.title ? (
        <div className="flex min-w-0 items-center gap-1.5 px-2 py-1 text-[11px] text-text-400">
          {faviconUrl ? (
            <img
              src={faviconUrl}
              alt={zh ? '页面图标' : 'Page favicon'}
              className="h-3 w-3 shrink-0"
            />
          ) : null}
          <span className="truncate" title={activePreview.title}>
            {activePreview.title}
          </span>
        </div>
      ) : null}
      <div
        className={`flex min-w-0 shrink-0 items-center gap-1 ${
          showBrowserControls
            ? 'h-[38px] border-b border-border-subtle bg-panel px-2'
            : 'rounded-lg border border-border-subtle bg-panel/70 p-1 shadow-control'
        }`}
        data-preview-toolbar
      >
        <button
          type="button"
          onClick={() => onBackForward(-1)}
          disabled={!canGoBack}
          className={iconButtonClass}
          aria-label={t.back}
          title={t.back}
        >
          <ArrowLeft size={14} />
        </button>
        <button
          type="button"
          onClick={() => onBackForward(1)}
          disabled={!canGoForward}
          className={iconButtonClass}
          aria-label={t.forward}
          title={t.forward}
        >
          <ArrowRight size={14} />
        </button>
        <button
          type="button"
          onClick={isLoading && onStop ? onStop : onReload}
          disabled={!activePreview}
          className={iconButtonClass}
          aria-label={isLoading && onStop ? (zh ? '停止加载' : 'Stop loading') : t.reload}
          title={isLoading && onStop ? (zh ? '停止加载' : 'Stop loading') : t.reload}
        >
          {isLoading && onStop ? <X size={14} /> : <RefreshCw size={14} />}
        </button>
        <div
          className={`flex min-w-0 flex-1 items-center border border-border-subtle focus-within:border-accent/50 ${
            showBrowserControls
              ? 'h-[30px] gap-2 rounded-full bg-control/80 px-3'
              : 'rounded-md bg-control pl-1 pr-2'
          }`}
        >
          {showBrowserControls ? (
            <button
              type="button"
              {...popoverButtonProps('site', '-ml-2 !h-6 !w-6')}
              data-browser-site-settings-button
            >
              {secure ? (
                <Lock size={13} aria-label={zh ? '安全连接' : 'Secure connection'} />
              ) : (
                <SlidersHorizontal
                  size={13}
                  aria-label={canShare ? (zh ? 'HTTP 连接' : 'HTTP connection') : undefined}
                />
              )}
            </button>
          ) : (
            <span className="flex h-7 w-6 shrink-0 items-center justify-center text-text-500">
              {secure ? <Lock size={13} /> : <Globe2 size={13} />}
            </span>
          )}
          {!showBrowserControls && toolsButton}
          {localOnly && (
            <span
              data-browser-local-only-badge
              title={localOnlyDescription}
              className="flex h-5 shrink-0 items-center gap-1 rounded-full border border-border-subtle bg-control px-1.5 text-[9px] font-medium text-text-300"
            >
              <Monitor size={10} className="text-text-400" />
              <span className="hidden lg:inline">{localOnlyLabel}</span>
            </span>
          )}
          <input
            value={address}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                if (activePreview) onNavigate(address);
                else onOpen(address);
              }
            }}
            placeholder={t.inputPlaceholder}
            aria-label="URL"
            className="h-7 min-w-0 flex-1 truncate bg-transparent text-xs text-text-100 outline-none placeholder:text-text-500"
            data-preview-address-input
          />
        </div>
        {showBrowserControls ? (
          <>
            <button
              type="button"
              className={
                browserActions?.isPickingElement
                  ? `${iconButtonBaseClass} bg-accent/15 text-accent`
                  : iconButtonClass
              }
              disabled={!activePreview || !browserActions}
              aria-label={elementPickerLabel}
              aria-pressed={browserActions?.isPickingElement ?? false}
              title={elementPickerLabel}
              onClick={browserActions?.onToggleElementPicker}
              data-browser-popover-trigger
              data-browser-elements-button
            >
              <SquareMousePointer size={15} />
            </button>
            <button
              type="button"
              className={
                localOnly
                  ? `${iconButtonBaseClass} border border-accent/40 bg-accent/10 text-accent hover:bg-accent/15 hover:text-accent`
                  : iconButtonClass
              }
              disabled={!activePreview}
              aria-label={captureAction}
              title={localOnly ? `${captureAction} · ${localOnlyLabel}` : captureAction}
              onClick={runBrowserAction(copyOnCapture ? onCopyScreenshot : onCapture)}
              onContextMenu={(event) => {
                event.preventDefault();
                runBrowserAction(onCopyScreenshot)();
              }}
              data-browser-screenshot-button
            >
              <Camera size={15} />
            </button>
            <button
              type="button"
              {...popoverButtonProps('downloads', 'relative')}
              aria-description={
                downloadCount > 0
                  ? zh
                    ? `${downloadCount} 个进行中或已完成`
                    : `${downloadCount} active or completed`
                  : undefined
              }
              data-browser-downloads-button
            >
              <Download size={15} />
              {downloadCount > 0 && (
                <span
                  data-browser-download-count
                  className="absolute -right-0.5 top-0 min-w-3 rounded-full bg-accent px-0.5 text-[9px] leading-3 text-accent-fg"
                >
                  {downloadCount}
                </span>
              )}
            </button>
            <button type="button" {...popoverButtonProps('share')} data-browser-share-button>
              <Share2 size={15} />
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onAnnotationToggle}
            disabled={!activePreview}
            className={`flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[10px] transition-colors ${
              isCommentMode
                ? 'border-accent/50 bg-accent/10 text-accent shadow-control'
                : 'border-transparent text-text-400 hover:bg-control-hover hover:text-text-100'
            }`}
            aria-pressed={isCommentMode}
            aria-label={isCommentMode ? t.annotationActive : t.annotation}
            title={isCommentMode ? t.annotationActive : t.annotation}
            data-preview-comment-toggle
          >
            <MessageSquarePlus size={13} />
            <span className="hidden 2xl:inline">
              {isCommentMode ? t.annotationActive : t.annotation}
            </span>
            {hasPendingComments && !isCommentMode && (
              <span className="ml-0.5 rounded-full bg-accent px-1 text-[11px] font-semibold text-accent-fg">
                !
              </span>
            )}
          </button>
        )}
        {/* 浏览器选项菜单（⋯）：打开期间隐藏原生视图（原生视图恒在 DOM 之上，
          否则菜单被盖住 —— 2026-08-28 注释对齐批） */}
        <Popover
          isOpen={!showBrowserControls && isToolsOpen}
          anchorRef={toolsButtonRef}
          align="left"
          viewportBoundary="chat"
          onClose={() => setIsToolsOpen(false)}
          className="w-[260px] overflow-hidden p-1"
        >
          <div
            ref={toolsMenuRef}
            id={toolsMenuId}
            role="menu"
            aria-label={t.tools}
            onKeyDown={(event) =>
              handlePreviewMenuKeyDown(event, toolsMenuRef, '[data-preview-tools-menu-item]')
            }
          >
            <div className="px-2 py-1.5 text-[11px] font-medium uppercase tracking-wider text-text-500">
              {t.view}
            </div>
            <div className="space-y-0.5">
              {viewportPresets.map((preset) => {
                const Icon = preset.icon;
                const selected = preset.id === viewport.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    data-preview-tools-menu-item
                    data-preview-viewport-menu-item
                    onClick={() => {
                      onViewport(preset);
                      setIsToolsOpen(false);
                    }}
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors ${
                      selected
                        ? 'bg-control-active text-text-100'
                        : 'text-text-300 hover:bg-control-hover'
                    }`}
                  >
                    <Icon size={14} className="text-text-500" />
                    <span className="min-w-0 flex-1 text-xs">
                      {showBrowserControls && !zh && preset.id === 'responsive'
                        ? 'Responsive'
                        : preset.label}
                    </span>
                    {preset.size && (
                      <span className="text-[10px] text-text-500">{preset.size}</span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="my-1 h-px bg-border-subtle" />
            {!showBrowserControls && (
              <>
                {!copyOnCapture && (
                  <button
                    type="button"
                    role="menuitem"
                    data-preview-tools-menu-item
                    data-preview-send-to-chat
                    onClick={() => {
                      onSendToChat();
                      setIsToolsOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-text-200 transition-colors hover:bg-control-hover hover:text-text-100"
                  >
                    <Send size={12} className="text-text-500" />
                    <span className="min-w-0 flex-1">{t.sendToChat}</span>
                  </button>
                )}
                <div className="h-px bg-border-subtle" />
              </>
            )}
            {!showBrowserControls && (
              <div
                data-browser-capability-strip
                className="mx-1 mb-1 flex items-center justify-between gap-2 rounded-md bg-control/60 px-2 py-1 text-[10px] text-text-500"
                title={browserCapabilities?.error ?? capabilitySummary}
              >
                <span className="shrink-0">{t.capabilities}</span>
                <span className="min-w-0 truncate text-text-400">{capabilitySummary}</span>
              </div>
            )}
            <PreviewToolsMenu
              t={t}
              activeUrl={activeUrl}
              isCommentMode={isCommentMode}
              hasPendingComments={hasPendingComments}
              zoomLevel={zoomLevel}
              onCapture={() => {
                if (copyOnCapture) onCopyScreenshot();
                else onCapture();
                setIsToolsOpen(false);
              }}
              onCopyScreenshot={() => {
                onCopyScreenshot();
                setIsToolsOpen(false);
              }}
              onClearComments={() => {
                onClearComments();
                setIsToolsOpen(false);
              }}
              onAssets={() => {
                onAssets();
                setIsToolsOpen(false);
              }}
              onCopyUrl={onCopyUrl}
              onClose={closeToolsMenu}
              onStatus={setCopyStatus}
              devToolsOpen={devToolsOpen}
              onDevTools={
                onDevTools
                  ? () => {
                      onDevTools();
                      closeToolsMenu();
                    }
                  : undefined
              }
              onFind={
                onFind
                  ? () => {
                      onFind();
                      closeToolsMenu();
                    }
                  : undefined
              }
              onZoom={onZoom}
              consoleExpanded={consoleExpanded}
              onToggleConsole={onToggleConsole ? runMenuAction(onToggleConsole) : undefined}
            />
          </div>
        </Popover>
      </div>
      {browserActions && browserPopover && (
        <Popover
          isOpen
          anchorRef={browserAnchors[browserPopover]}
          align={browserPopover === 'site' ? 'left' : 'right'}
          viewportBoundary="window"
          modal={false}
          ignoreOutsideSelector={browserPopoverTrigger}
          showCloseButton={false}
          onClose={closeBrowserPopover}
          className="max-h-[calc(100vh-16px)] w-80 max-w-[calc(100vw-16px)] overflow-y-auto p-2"
        >
          <div
            ref={browserPopoverRef}
            id={browserPopoverId}
            role="dialog"
            aria-label={browserLabels[browserPopover]}
            tabIndex={-1}
            className="space-y-1 outline-none"
          >
            {browserPopover === 'site' && (
              <>
                <div className="flex items-center gap-2 border-b border-border-subtle px-2 pb-2 pt-1">
                  <span
                    className="min-w-0 flex-1 truncate text-xs text-text-100"
                    title={origin ?? activeUrl}
                  >
                    {origin ?? (activeUrl || (zh ? '无站点' : 'No site'))}
                  </span>
                  {activeUrl && (
                    <span className="shrink-0 rounded-full bg-control px-2 py-0.5 text-[10px] text-text-300">
                      {isLocalPreviewUrl(activeUrl)
                        ? zh
                          ? '本地连接'
                          : 'Local connection'
                        : secure
                          ? zh
                            ? '安全连接 HTTPS'
                            : 'Secure connection HTTPS'
                          : 'HTTP'}
                    </span>
                  )}
                </div>
                <BrowserZoomRow
                  t={t}
                  activeUrl={activeUrl}
                  zoomLevel={zoomLevel}
                  onZoom={onZoom}
                  siteSettings
                />
                <label className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-text-200">
                  {t.viewport}
                  <select
                    value={viewport.id}
                    disabled={!activePreview}
                    className="min-w-0 rounded-md border border-border-subtle bg-control px-2 py-1"
                    onChange={(event) => {
                      const preset = viewportPresets.find((item) => item.id === event.target.value);
                      if (preset) runBrowserAction(() => onViewport(preset))();
                    }}
                  >
                    {viewportPresets.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.id === 'responsive' && !zh ? 'Responsive' : preset.label}
                      </option>
                    ))}
                  </select>
                </label>
                {onFind && (
                  <button
                    type="button"
                    className={menuItemClass()}
                    disabled={!activeUrl}
                    onClick={runBrowserAction(onFind)}
                  >
                    <Search size={13} />
                    {zh ? '在页面中查找' : 'Find in page'}
                  </button>
                )}
                <button
                  type="button"
                  className={menuItemClass(audioMuted)}
                  disabled={!activeUrl || !onToggleAudio}
                  aria-pressed={audioMuted}
                  onClick={onToggleAudio}
                >
                  {audioMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                  {audioLabel}
                </button>
                <button
                  type="button"
                  className={menuItemClass(consoleExpanded)}
                  aria-pressed={!!consoleExpanded}
                  onClick={onToggleConsole && runBrowserAction(onToggleConsole)}
                  disabled={!onToggleConsole}
                >
                  <Terminal size={13} />
                  {consoleExpanded
                    ? zh
                      ? '收起控制台'
                      : 'Hide console'
                    : zh
                      ? '展开控制台'
                      : 'Show console'}
                </button>
                <button
                  type="button"
                  className={menuItemClass(devToolsOpen)}
                  aria-pressed={devToolsOpen}
                  onClick={onDevTools && runBrowserAction(onDevTools)}
                  disabled={!activeUrl || !onDevTools}
                >
                  <Code2 size={13} />
                  {zh ? '开发者工具' : 'Developer tools'}
                </button>
                <button
                  type="button"
                  className={menuItemClass(isCommentMode)}
                  disabled={!activePreview}
                  aria-pressed={isCommentMode}
                  onClick={runBrowserAction(onAnnotationToggle)}
                  data-preview-comment-toggle
                >
                  <MessageSquarePlus size={13} />
                  {isCommentMode ? t.annotationActive : t.annotation}
                </button>
                <button
                  type="button"
                  className={menuItemClass()}
                  disabled={!hasPendingComments && !isCommentMode}
                  onClick={runBrowserAction(onClearComments)}
                  data-preview-clear-comments-button
                >
                  <Eraser size={13} />
                  {t.clearComments}
                </button>
                <div className="my-1 h-px bg-border-subtle" />
                <button
                  type="button"
                  className={menuItemClass()}
                  disabled={!origin || !browserActions.onClearSiteData}
                  onClick={
                    origin && browserActions.onClearSiteData
                      ? runBrowserAction(() => browserActions.onClearSiteData?.(origin))
                      : undefined
                  }
                >
                  <Eraser size={13} />
                  {zh ? '清除站点数据' : 'Clear site data'}
                </button>
              </>
            )}
            {browserPopover === 'downloads' && (
              <BrowserDownloadList
                zh={zh}
                downloads={downloads}
                onAction={browserActions.onDownloadAction}
              />
            )}
            {browserPopover === 'share' && (
              <>
                {localOnly && (
                  <>
                    <div
                      data-browser-local-only-note
                      className="rounded-md bg-control/60 px-2 py-1.5 text-[10px] leading-4 text-text-300"
                      title={localOnlyDescription}
                    >
                      <div className="flex items-center gap-1 font-medium text-text-200">
                        <Monitor size={11} className="shrink-0 text-text-400" />
                        {localOnlyLabel}
                      </div>
                      <div className="mt-0.5">{localOnlyDescription}</div>
                    </div>
                    <div className="my-1 h-px bg-border-subtle" />
                  </>
                )}
                <button
                  type="button"
                  className={
                    localOnly
                      ? `${menuItemClass()} border border-accent/40 bg-accent/10 text-accent hover:bg-accent/15 hover:text-accent`
                      : menuItemClass()
                  }
                  disabled={!activePreview}
                  aria-label={zh ? '复制截图' : 'Copy screenshot'}
                  title={
                    zh ? '把页面截图以图片形式复制到剪贴板' : 'Copy the page screenshot as an image'
                  }
                  onClick={runBrowserAction(onCopyScreenshot)}
                  data-browser-copy-screenshot-button
                >
                  <Camera size={13} />
                  <span className="min-w-0 flex-1">{zh ? '复制截图' : 'Copy screenshot'}</span>
                  <span className="text-[10px] text-text-500">PNG</span>
                </button>
                {onSaveImage && (
                  <button
                    type="button"
                    className={menuItemClass()}
                    disabled={!activePreview}
                    aria-label={zh ? '保存图片' : 'Save image'}
                    title={
                      zh
                        ? '把页面截图保存为 PNG 文件，位置由系统保存对话框选择'
                        : 'Save the page screenshot as a PNG file in the location chosen by the system save dialog'
                    }
                    onClick={runBrowserAction(onSaveImage)}
                    data-browser-save-image-button
                  >
                    <Download size={13} />
                    <span className="min-w-0 flex-1">{zh ? '保存图片' : 'Save image'}</span>
                    <span className="text-[10px] text-text-500">PNG</span>
                  </button>
                )}
                <button
                  type="button"
                  className={menuItemClass()}
                  disabled={!activeUrl || !onCopyUrl}
                  onClick={onCopyUrl && runBrowserAction(onCopyUrl)}
                  title={localOnly ? (zh ? '复制本机地址' : 'Copy local address') : undefined}
                >
                  <Clipboard size={13} />
                  {localOnly
                    ? zh
                      ? '复制本机地址'
                      : 'Copy local address'
                    : zh
                      ? '复制链接'
                      : 'Copy URL'}
                </button>
                {!copyOnCapture && (
                  <button
                    type="button"
                    className={menuItemClass()}
                    disabled={!activeUrl}
                    onClick={runBrowserAction(onSendToChat)}
                    title={
                      localOnly
                        ? zh
                          ? '仅发送地址文字，对方打开看不到此页面'
                          : 'Sends the address text only — recipients cannot open this page'
                        : undefined
                    }
                  >
                    <Send size={13} />
                    {zh ? '发送链接到对话' : 'Send URL to chat'}
                  </button>
                )}
                <button
                  type="button"
                  className={menuItemClass()}
                  disabled={!activeUrl || !browserActions.onCopyPageText}
                  onClick={
                    browserActions.onCopyPageText && runBrowserAction(browserActions.onCopyPageText)
                  }
                >
                  <Clipboard size={13} />
                  {zh ? '复制页面文本' : 'Copy page text'}
                </button>
                <button
                  type="button"
                  className={menuItemClass()}
                  disabled={!canShare}
                  onClick={runBrowserAction(onOpenExternal)}
                >
                  <ExternalLink size={13} />
                  {zh ? '在系统浏览器中打开' : 'Open in system browser'}
                </button>
              </>
            )}
          </div>
        </Popover>
      )}
      {copyStatus ? (
        <div role="status" className="px-2 py-1 text-[11px] text-text-400">
          {copyStatus}
        </div>
      ) : null}
    </div>
  );
}

function BrowserZoomRow({
  t,
  activeUrl,
  zoomLevel,
  onZoom,
  siteSettings = false,
}: Pick<PreviewToolbarProps, 't' | 'activeUrl' | 'zoomLevel' | 'onZoom'> & {
  siteSettings?: boolean;
}) {
  const zh = t.zoom === '缩放';
  return (
    <div className="flex items-center gap-0.5 px-2 py-0.5" role="group" aria-label={t.zoom}>
      <span className="min-w-0 flex-1 text-xs text-text-200">{t.zoom}</span>
      <button
        type="button"
        className={iconButtonClass}
        disabled={!activeUrl || zoomLevel <= 0.5}
        aria-label={zh ? '缩小' : 'Zoom out'}
        title={zh ? '缩小' : 'Zoom out'}
        onClick={() =>
          onZoom(descendingBrowserZoomLevels.find((level) => level < zoomLevel) ?? 0.5)
        }
        data-preview-tools-menu-item={!siteSettings || undefined}
      >
        <Minus size={13} />
      </button>
      {siteSettings ? (
        <span className="w-10 text-center text-[11px] tabular-nums text-text-300">
          {Math.round(zoomLevel * 100)}%
        </span>
      ) : (
        <button
          type="button"
          disabled={!activeUrl}
          onClick={() => onZoom(1)}
          aria-label={zh ? '重置缩放' : 'Reset zoom'}
          title={zh ? '重置缩放为 100%' : 'Reset zoom to 100%'}
          className="h-7 w-10 shrink-0 rounded-md text-[11px] tabular-nums text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 disabled:text-text-600"
          data-preview-tools-menu-item={!siteSettings || undefined}
        >
          {Math.round(zoomLevel * 100)}%
        </button>
      )}
      <button
        type="button"
        className={iconButtonClass}
        disabled={!activeUrl || zoomLevel >= 2}
        aria-label={zh ? '放大' : 'Zoom in'}
        title={zh ? '放大' : 'Zoom in'}
        onClick={() => onZoom(browserZoomLevels.find((level) => level > zoomLevel) ?? 2)}
        data-preview-tools-menu-item={!siteSettings || undefined}
      >
        <Plus size={13} />
      </button>
      {siteSettings && (
        <button
          type="button"
          disabled={!activeUrl || zoomLevel === 1}
          onClick={() => onZoom(1)}
          aria-label={zh ? '重置缩放' : 'Reset zoom'}
          className="rounded-md px-2 py-1 text-[11px] text-text-300 hover:bg-control-hover disabled:text-text-600"
        >
          {zh ? '重置' : 'Reset'}
        </button>
      )}
    </div>
  );
}

const smallActionClass =
  'flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-text-300 hover:bg-control-hover hover:text-text-100 disabled:text-text-600';

function isActiveDownload(item: BrowserViewDownloadEvent) {
  return (
    item.done !== true &&
    (item.state === 'progressing' || (item.state === 'interrupted' && item.done === false))
  );
}

function BrowserDownloadList({
  zh,
  downloads,
  onAction,
}: {
  zh: boolean;
  downloads: BrowserViewDownloadEvent[];
  onAction: BrowserToolbarActions['onDownloadAction'];
}) {
  if (!downloads.length)
    return <div className="p-2 text-xs text-text-500">{zh ? '暂无下载' : 'No downloads'}</div>;
  return (
    <ul className="max-h-80 space-y-1.5 overflow-y-auto">
      {downloads.map((item) => {
        const percent =
          item.totalBytes > 0
            ? Math.min(100, Math.round((item.receivedBytes / item.totalBytes) * 100))
            : undefined;
        const actions: Array<{ action: DownloadAction; label: string; icon: typeof Pause }> = [];
        if (item.state === 'completed') {
          actions.push(
            { action: 'open', label: zh ? '打开' : 'Open', icon: Play },
            {
              action: 'show-in-folder',
              label: zh ? '在访达中显示' : 'Show in Finder',
              icon: FolderOpen,
            }
          );
        } else if (isActiveDownload(item)) {
          if (item.state === 'interrupted' ? item.canResume : item.paused) {
            actions.push({ action: 'resume', label: zh ? '继续' : 'Resume', icon: Play });
          } else if (item.state === 'progressing') {
            actions.push({ action: 'pause', label: zh ? '暂停' : 'Pause', icon: Pause });
          }
          actions.push({ action: 'cancel', label: zh ? '取消' : 'Cancel', icon: X });
        }
        const statuses = zh
          ? {
              progressing: item.paused ? '已暂停' : '下载中',
              completed: '已完成',
              cancelled: '已取消',
              interrupted: '已中断',
            }
          : {
              progressing: item.paused ? 'Paused' : 'Downloading',
              completed: 'Completed',
              cancelled: 'Cancelled',
              interrupted: 'Interrupted',
            };
        return (
          <li key={item.downloadId} className="space-y-1.5 rounded-md bg-control/60 p-2">
            <div className="truncate text-xs text-text-100" title={item.filename}>
              {item.filename}
            </div>
            {isActiveDownload(item) && (
              <div
                role="progressbar"
                aria-label={item.filename}
                aria-valuenow={percent}
                className="h-1 overflow-hidden rounded-full bg-control-active"
              >
                <div
                  className={`h-full bg-accent ${percent === undefined && !item.paused ? 'w-full animate-pulse' : ''}`}
                  style={percent === undefined ? undefined : { width: `${percent}%` }}
                />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-auto text-[10px] text-text-400">
                {statuses[item.state]}
                {isActiveDownload(item) && percent !== undefined ? ` · ${percent}%` : ''}
              </span>
              {actions.map(({ action, label, icon: Icon }) => (
                <button
                  key={action}
                  type="button"
                  onClick={() => onAction(item.downloadId, action)}
                  aria-label={`${label} ${item.filename}`}
                  className={smallActionClass}
                >
                  <Icon size={11} />
                  {label}
                </button>
              ))}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

interface PreviewToolsMenuProps {
  t: PreviewCopy;
  activeUrl: string;
  isCommentMode: boolean;
  hasPendingComments: boolean;
  isDeviceToolbarVisible?: boolean;
  isFloatingComposerVisible?: boolean;
  zoomLevel: number;
  onCapture: () => void;
  onCopyScreenshot: () => void;
  onClearComments: () => void;
  onAssets: () => void;
  onToggleDeviceToolbar?: () => void;
  onToggleFloatingComposer?: () => void;
  onZoom: (zoomLevel: number) => void;
  onCopyUrl?: () => void | Promise<void>;
  onClose?: () => void;
  onStatus?: (message: string) => void;
  onDevTools?: () => void;
  devToolsOpen?: boolean;
  onFind?: () => void;
  compactZoom?: boolean;
  onAnnotationToggle?: () => void;
  consoleExpanded?: boolean;
  onToggleConsole?: () => void;
}

const previewZoomLevels = [0.75, 1, 1.25] as const;

function menuSectionLabelClass() {
  return 'px-2 pb-1 pt-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-text-600';
}

function menuItemClass(selected = false) {
  return `flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
    selected
      ? 'bg-control-active text-text-100'
      : 'text-text-200 hover:bg-control-hover hover:text-text-100'
  }`;
}

export function PreviewToolsMenu({
  t,
  activeUrl,
  isCommentMode,
  hasPendingComments,
  zoomLevel,
  onCapture,
  onCopyScreenshot,
  onClearComments,
  onAssets,
  onZoom,
  onCopyUrl,
  onClose,
  onStatus,
  onDevTools,
  devToolsOpen = false,
  onFind,
  compactZoom = false,
  onAnnotationToggle,
  consoleExpanded,
  onToggleConsole,
}: PreviewToolsMenuProps) {
  const copyLifetimeRef = useRef({ epoch: 0, active: false });
  useLayoutEffect(() => {
    const lifetime = copyLifetimeRef.current;
    lifetime.epoch += 1;
    lifetime.active = true;
    return () => {
      lifetime.epoch += 1;
      lifetime.active = false;
    };
  }, [activeUrl]);
  const sectionLabel = menuSectionLabelClass();
  const itemClass = menuItemClass();
  const zh = t.zoom === '缩放';

  return (
    <div className="space-y-1">
      <div data-preview-tools-section="actions">
        <div className={sectionLabel}>{t.browserActions}</div>
        <div className="space-y-0.5">
          {onAnnotationToggle && (
            <button
              type="button"
              role="menuitem"
              data-preview-tools-menu-item
              data-preview-comment-toggle
              onClick={onAnnotationToggle}
              disabled={!activeUrl}
              className={menuItemClass(isCommentMode)}
            >
              <MessageSquarePlus size={12} className="text-text-500" />
              <span className="min-w-0 flex-1">
                {isCommentMode ? t.annotationActive : t.annotation}
              </span>
              {hasPendingComments && !isCommentMode ? <span className="text-accent">•</span> : null}
            </button>
          )}
          {!compactZoom && (
            <>
              <button
                type="button"
                role="menuitem"
                data-preview-tools-menu-item
                data-preview-capture-button
                onClick={onCapture}
                className={itemClass}
              >
                <MessageSquarePlus size={12} className="text-text-500" />
                <span className="min-w-0 flex-1">{t.addToChat}</span>
                <span className="text-[10px] text-text-500">{t.capture}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-preview-tools-menu-item
                data-preview-copy-screenshot-button
                onClick={onCopyScreenshot}
                className={itemClass}
              >
                <Camera size={12} className="text-text-500" />
                <span className="min-w-0 flex-1">{t.copyScreenshot}</span>
              </button>
            </>
          )}
          <button
            type="button"
            role="menuitem"
            data-preview-tools-menu-item
            data-preview-clear-comments-button
            onClick={onClearComments}
            className={itemClass}
            disabled={!hasPendingComments && !isCommentMode}
          >
            <Eraser size={12} className="text-text-500" />
            <span className="min-w-0 flex-1">{t.clearComments}</span>
          </button>
        </div>
      </div>

      {!compactZoom && (
        <>
          <div className="h-px bg-border-subtle" />

          <div data-preview-tools-section="products">
            <div className={sectionLabel}>{t.products}</div>
            <button
              type="button"
              role="menuitem"
              data-preview-tools-menu-item
              data-preview-products-menu-item
              onClick={onAssets}
              className={itemClass}
            >
              <Image size={12} className="text-text-500" />
              <span className="min-w-0 flex-1">{t.products}</span>
              <span className="max-w-[112px] truncate text-[10px] text-text-500">
                {t.productsDesc}
              </span>
            </button>
          </div>

          <div className="h-px bg-border-subtle" />
        </>
      )}

      {onDevTools ? (
        <button
          type="button"
          role="menuitem"
          data-preview-tools-menu-item
          aria-pressed={devToolsOpen}
          onClick={onDevTools}
          className={`${itemClass} ${devToolsOpen ? 'bg-accent/10 text-accent' : ''}`}
        >
          <Code2 size={12} className={devToolsOpen ? 'text-accent' : 'text-text-500'} />
          <span>{zh ? '开发者工具' : 'Developer tools'}</span>
        </button>
      ) : null}
      {onToggleConsole ? (
        <button
          type="button"
          role="menuitem"
          data-preview-tools-menu-item
          onClick={onToggleConsole}
          className={itemClass}
        >
          <Terminal size={12} className="text-text-500" />
          <span>
            {consoleExpanded
              ? zh
                ? '收起控制台'
                : 'Hide console'
              : zh
                ? '展开控制台'
                : 'Show console'}
          </span>
        </button>
      ) : null}
      {onFind ? (
        <button
          type="button"
          role="menuitem"
          data-preview-tools-menu-item
          onClick={onFind}
          className={itemClass}
        >
          <Search size={12} className="text-text-500" />
          <span>{zh ? '在页面中查找' : 'Find in page'}</span>
          <span className="ml-auto text-[10px] text-text-500">⌘/Ctrl F</span>
        </button>
      ) : null}

      <div data-preview-tools-section="zoom">
        {compactZoom ? (
          <BrowserZoomRow t={t} activeUrl={activeUrl} zoomLevel={zoomLevel} onZoom={onZoom} />
        ) : (
          <>
            <div className={sectionLabel}>{t.zoom}</div>
            <div className="grid grid-cols-3 gap-1 px-1">
              {previewZoomLevels.map((level) => (
                <button
                  key={level}
                  type="button"
                  role="menuitemradio"
                  aria-checked={zoomLevel === level}
                  data-preview-tools-menu-item
                  data-preview-zoom-item={String(level)}
                  onClick={() => onZoom(level)}
                  className={`flex h-7 items-center justify-center gap-1 rounded-md text-[11px] transition-colors ${
                    zoomLevel === level
                      ? 'bg-control-active text-text-100'
                      : 'text-text-400 hover:bg-control-hover hover:text-text-100'
                  }`}
                >
                  <ZoomIn size={11} />
                  {Math.round(level * 100)}%
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {!compactZoom && (
        <>
          <div className="h-px bg-border-subtle" />

          <button
            type="button"
            role="menuitem"
            data-preview-tools-menu-item
            onClick={() => {
              const epoch = copyLifetimeRef.current.epoch;
              const current = () =>
                copyLifetimeRef.current.active && copyLifetimeRef.current.epoch === epoch;
              void (async () => {
                try {
                  if (onCopyUrl) await onCopyUrl();
                  else {
                    if (!(await copyText(activeUrl)))
                      throw new Error(t.zoom === '缩放' ? '复制失败' : 'Clipboard copy failed.');
                    if (current()) onStatus?.(t.copied);
                  }
                  if (current()) onClose?.();
                } catch (error) {
                  if (current()) onStatus?.(error instanceof Error ? error.message : String(error));
                }
              })();
            }}
            className={itemClass}
          >
            <Clipboard size={12} className="text-text-500" />
            <span className="min-w-0 flex-1">{t.copyUrl}</span>
          </button>
        </>
      )}
    </div>
  );
}

interface PreviewInternalTabsProps {
  t: PreviewCopy;
  previewTabs: PreviewTabItem[];
  activePreview?: PreviewTabItem;
  showInternalTabs: boolean;
  onSelect: (item: PreviewTabItem) => void;
  onClose: (id: string) => void;
}

export function PreviewInternalTabs({
  t,
  previewTabs,
  activePreview,
  showInternalTabs,
  onSelect,
  onClose,
}: PreviewInternalTabsProps) {
  if (previewTabs.length === 0) return null;

  return (
    <div
      className={`${showInternalTabs ? 'flex' : 'hidden'} shrink-0 gap-1 overflow-x-auto rounded-md border border-border-subtle bg-panel/70 p-1`}
      data-preview-internal-tabs
    >
      {previewTabs.map((item) => {
        const selected = item.id === activePreview?.id;
        return (
          <div
            key={item.id}
            className={`group flex h-7 min-w-0 max-w-[178px] items-center gap-1 rounded px-2 text-[11px] transition-colors ${
              selected
                ? 'bg-control-active text-text-100 shadow-control'
                : 'text-text-400 hover:bg-control-hover hover:text-text-100'
            } ${item.isPreview ? 'italic' : ''}`}
            title={item.url}
          >
            <button
              type="button"
              onClick={() => onSelect(item)}
              className="flex min-w-0 flex-1 items-center gap-1 text-left"
            >
              <Monitor size={11} className="shrink-0" />
              <span className="truncate">{item.title}</span>
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onClose(item.id);
              }}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/15"
              aria-label={t.closePreview}
              title={t.closePreview}
            >
              <X size={10} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

interface PreviewStatusStripProps {
  t: PreviewCopy;
  activePreview?: PreviewTabItem;
  status: string;
}

export function PreviewStatusStrip({ activePreview, status }: PreviewStatusStripProps) {
  if (activePreview && status) {
    return (
      <div className="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border-subtle bg-panel/60 px-2 text-[10px] text-text-500">
        <Check size={11} className="text-success" />
        <span className="truncate">{status}</span>
      </div>
    );
  }

  return null;
}

interface PreviewBrowserEventStripProps {
  events: BrowserPlaywrightEvent[];
}

export function PreviewBrowserEventStrip({ events }: PreviewBrowserEventStripProps) {
  if (events.length === 0) return null;

  return (
    <div
      data-browser-event-strip
      className="flex shrink-0 items-center gap-1 overflow-x-auto rounded-md border border-border-subtle bg-panel/60 px-1.5 py-1"
    >
      {events.slice(0, 4).map((event) => (
        <div
          key={event.id}
          data-browser-event-item
          data-browser-event-kind={event.kind}
          className="flex h-6 min-w-0 max-w-[180px] shrink-0 items-center gap-1.5 rounded-md bg-control/70 px-2 text-[10px] text-text-400"
          title={[event.title, event.detail, event.source].filter(Boolean).join(' / ')}
        >
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${playwrightStatusDotClass(event.status)}`}
          />
          <span className="truncate text-text-300">{event.title}</span>
          {event.source && <span className="shrink-0 text-text-500">{event.source}</span>}
        </div>
      ))}
    </div>
  );
}

interface PreviewEmptyStateProps {
  t: PreviewCopy;
  suggestedUrls?: string[];
  onOpen: (rawValue?: string) => void;
}

export function PreviewEmptyState({ t, suggestedUrls, onOpen }: PreviewEmptyStateProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-8">
      <Monitor size={32} className="text-text-500" />
      <div className="mt-3 text-sm font-medium text-text-300">{t.browserPane}</div>
      {suggestedUrls && suggestedUrls.length > 0 ? (
        <div className="mt-6 w-full max-w-[360px] space-y-2">
          <div className="text-center text-[11px] text-text-500">{t.startGuide}</div>
          {suggestedUrls.slice(0, 5).map((url) => (
            <button
              key={url}
              type="button"
              onClick={() => onOpen(url)}
              className="flex w-full items-center gap-3 rounded-md border border-border-subtle bg-panel px-4 py-3 text-left transition-colors hover:border-border hover:bg-control-hover"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent/10 text-accent">
                <Globe2 size={12} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-text-200">{url}</span>
                <span className="mt-0.5 block text-[11px] text-text-500">{t.newWebpage}</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="mt-6 flex flex-col items-center gap-3">
          <div className="max-w-[280px] text-center text-xs leading-5 text-text-400">
            {t.startGuide}
          </div>
          <span className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-control px-3 py-1.5 text-[11px] text-text-500">
            <Maximize2 size={12} />
            {t.enterHint}
          </span>
        </div>
      )}
    </div>
  );
}
