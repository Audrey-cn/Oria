// Electron 43.2.0 已知缺陷（/tmp/cb 探针复现，t3–t10）：
// 1) 静态命名导入 `WebContentsView` 会在 ESM 链接期读取其 getter 并触发 V8 SIGTRAP
//    —— default-import + 执行期属性读取可绕过；
// 2) 在 app ready 之前执行 `new WebContentsView(...)` 同样会 SIGTRAP（t5），
//    ready 之后构造正常（t10）—— 因此仅在 ready 后的 open 中按需创建并异步补池。
// Electron 升级修复后可尝试还原为命名导入。
import type {
  BrowserWindow,
  DownloadItem,
  FindInPageOptions,
  Input,
  NativeImage,
  Session,
  WebContents,
  WebContentsView as WebContentsViewType,
  View,
} from 'electron';
import electron from 'electron';
import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type {
  BrowserAssistanceResolver,
  BrowserAssistanceRequest,
  BrowserAssistanceTarget,
} from '../../shared/browser-assistance';
import { assistPage, cancelPageRequest, revokePage } from './assisted-session';
import {
  isPrivatePreviewUrl,
  isSensitivePreviewUrl,
  READ_DENIED,
  readPreviewDocument,
} from './preview-read';
import { attachBrowserViewNavigationGuards } from './security';

export interface BrowserViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserViewHit {
  tagName: string;
  selector: string;
  text: string;
  outerHTML?: string;
  imageSrc?: string;
  bounds?: BrowserViewBounds;
}

const MAX_HIT_HTML_LENGTH = 8_000;

export interface BrowserViewPickedElement extends BrowserViewHit {
  outerHTML: string;
  bounds: BrowserViewBounds;
  displayName?: string;
  comment?: string;
  imageDataUrl?: string;
}

export interface BrowserViewElementPicked {
  scopeId: string;
  cancelled?: boolean;
  element?: BrowserViewPickedElement;
}

type ElementPickerResult = { ok: boolean; error?: string };

interface ActiveElementPicker {
  token: string;
  ready: Promise<ElementPickerResult>;
  detach: () => void;
}

const ELEMENT_PICKER_SENTINEL = '__ORIA_ELEMENT_PICKED__';
const MAX_PICKER_COMMENT_LENGTH = 2_000;
const ERR_ABORTED = -3;
// Electron reserves world 999 for context isolation. Preview scripts use a
// separate world so page code cannot read the picker token or replace its APIs.
const ELEMENT_PICKER_WORLD = 1001;

export interface BrowserViewViewport {
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
}

export interface BrowserViewNavigationState {
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  title?: string;
  faviconUrl?: string;
}

export interface BrowserViewPageMeta {
  scopeId: string;
  url: string;
  title: string;
  faviconUrl?: string;
  isLoading: boolean;
}

export type BrowserViewDownloadAction = 'pause' | 'resume' | 'cancel' | 'open' | 'show-in-folder';
export interface BrowserViewDownloadUpdated {
  downloadId: string;
  scopeId: string;
  filename: string;
  url: string;
  savePath: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  paused: boolean;
  done: boolean;
  canResume: boolean;
}

export interface BrowserViewPageAssets {
  url: string;
  title?: string;
  assets: Array<{
    type: 'document' | 'script' | 'style' | 'image' | 'font' | 'other';
    url: string;
    label?: string;
  }>;
}

/** A console message captured from the preview webContents, forwarded to the
 * owning renderer so it can dock a console panel under the URL preview.
 * `level` mirrors Electron/Chrome: 0 log, 1 info/warning-info, 2 warning, 3 error. */
export interface BrowserViewConsoleMessage {
  scopeId: string;
  level: number;
  message: string;
  line: number;
  sourceId: string;
}

export interface BrowserViewReadResult {
  kind: 'url';
  requested_url: string;
  current_url: string;
  url: string;
  title: string;
  text: string;
  start: number;
  end: number;
  total_chars: number;
}

interface BrowserViewRecord {
  owner: WebContents;
  ownerId: number;
  scopeId: string;
  parent: BrowserWindow;
  view: WebContentsViewType;
  resizeHandler: () => void;
  bounds: BrowserViewBounds | null;
  viewport: BrowserViewViewport | null;
  clippingContainer: View | null;
  committedRequestedUrl: string | null;
  readGeneration: number;
  privateNavigation: boolean;
  sensitiveNavigation: boolean;
  wasShown: boolean;
  loadChain: Promise<void>;
  tailRequest: { url: string; promise: Promise<void> } | null;
  queuedLoads: number;
  closed: boolean;
  zoomFactor: number;
  disposeListeners: () => void;
  elementPicker?: ActiveElementPicker;
  cancelNavigations: Set<(error: Error) => void>;
  title: string;
  faviconUrl?: string;
}

const views = new Map<string, BrowserViewRecord>();
const recordsByWebContentsId = new Map<number, BrowserViewRecord>();
const attachedDownloadSessions = new WeakSet<Session>();
interface TrackedDownload {
  record: BrowserViewRecord;
  item: DownloadItem;
  value: BrowserViewDownloadUpdated;
  done: boolean;
  lastSentAt: number;
  timer?: ReturnType<typeof setTimeout>;
  dispose: () => void;
}
const downloads = new Map<string, TrackedDownload>();
const ownersWithCleanup = new Set<number>();
const closedListeners = new Set<(event: { ownerId: number; scopeId: string }) => void>();
const keyFor = (ownerId: number, scopeId: string) => `${ownerId}:${scopeId}`;

function downloadFilename(name: string): string {
  // A server-supplied filename is not a path, on either Windows or POSIX.
  let filename = path.posix
    .basename(path.win32.basename(name))
    // eslint-disable-next-line no-control-regex -- Filesystem names must exclude control characters.
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/[. ]+$/g, '')
    .replace(/^\.+/, '')
    .trim();
  if (!filename) filename = 'download';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename)) filename = `_${filename}`;
  const characters = Array.from(filename);
  while (Buffer.byteLength(characters.join('')) > 180) characters.pop();
  return characters.join('') || 'download';
}

function reserveDownloadPath(filename: string): string {
  const directory = path.resolve(electron.app.getPath('downloads'));
  mkdirSync(directory, { recursive: true });
  const extension = path.extname(filename);
  const stem = filename.slice(0, filename.length - extension.length);
  for (let suffix = 0; suffix < 10_000; suffix += 1) {
    const candidate = path.join(directory, suffix ? `${stem} (${suffix})${extension}` : filename);
    try {
      // Atomically reserve the name, including against other native downloads.
      // Electron writes to our newly created file rather than an existing file.
      const handle = openSync(candidate, 'wx', 0o600);
      closeSync(handle);
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('Unable to allocate a download filename.');
}

function emitDownload(download: TrackedDownload): void {
  if (downloads.get(download.value.downloadId) !== download || download.record.owner.isDestroyed())
    return;
  download.value = {
    ...download.value,
    done: download.done,
    canResume: false,
  };
  try {
    download.value = {
      ...download.value,
      receivedBytes: download.item.getReceivedBytes(),
      totalBytes: download.item.getTotalBytes(),
      paused: download.item.isPaused(),
      canResume: !download.done && download.item.canResume(),
    };
  } catch {
    // Preserve the final state even if Electron has disposed the native item.
  }
  download.lastSentAt = Date.now();
  try {
    download.record.owner.send('browser-view:download-updated', { ...download.value });
  } catch {
    // The owning renderer can disappear during shutdown.
  }
}

function cancelRecordDownloads(record: BrowserViewRecord): void {
  for (const download of downloads.values()) {
    if (download.record !== record || download.done) continue;
    try {
      download.item.cancel();
    } catch {
      /* Native item already disappeared. */
    }
    if (!download.done) {
      download.done = true;
      download.value.state = 'cancelled';
      download.dispose();
      emitDownload(download);
    }
  }
}

function attachDownloadSession(session: Session): void {
  if (attachedDownloadSessions.has(session)) return;
  attachedDownloadSessions.add(session);
  session.on('will-download', (event, item, contents) => {
    const record = contents && recordsByWebContentsId.get(contents.id);
    if (
      !record ||
      record.closed ||
      record.owner.isDestroyed() ||
      record.view.webContents !== contents
    )
      return;
    let savePath: string | undefined;
    try {
      const filename = downloadFilename(item.getFilename());
      savePath = reserveDownloadPath(filename);
      item.setSavePath(savePath);
      const value: BrowserViewDownloadUpdated = {
        downloadId: randomUUID(),
        scopeId: record.scopeId,
        filename: path.basename(savePath),
        url: item.getURL(),
        savePath,
        receivedBytes: 0,
        totalBytes: 0,
        state: 'progressing',
        paused: false,
        done: false,
        canResume: false,
      };
      const download: TrackedDownload = {
        record,
        item,
        value,
        done: false,
        lastSentAt: 0,
        dispose: () => undefined,
      };
      const updated = (_event: unknown, state: 'progressing' | 'interrupted') => {
        if (download.done) return;
        download.value.state = state;
        const delay = Math.max(0, 150 - (Date.now() - download.lastSentAt));
        if (delay === 0) {
          if (download.timer) clearTimeout(download.timer);
          download.timer = undefined;
          emitDownload(download);
        } else if (!download.timer)
          download.timer = setTimeout(() => {
            download.timer = undefined;
            if (!download.done) emitDownload(download);
          }, delay);
      };
      const done = (_event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => {
        if (download.done) return;
        download.done = true;
        download.value.state = state;
        download.dispose();
        emitDownload(download);
      };
      download.dispose = () => {
        if (download.timer) clearTimeout(download.timer);
        download.timer = undefined;
        item.off('updated', updated);
        item.off('done', done);
      };
      downloads.set(value.downloadId, download);
      item.on('updated', updated);
      item.on('done', done);
      emitDownload(download);
    } catch {
      // Never fall back to a save dialog after an intercepted download failed
      // path validation/reservation. Leave unrelated session downloads alone.
      event.preventDefault();
      if (savePath) {
        try {
          unlinkSync(savePath);
        } catch {
          /* No placeholder to remove. */
        }
      }
    }
  });
}

/** 预热池：启动时保持为空，首次 open 后异步补满，以减少后续 open 的创建开销。 */
let POOL_MAX = 2;
let shuttingDown = false;
const warmPool: WebContentsViewType[] = [];
const recyclingViews = new Set<WebContentsViewType>();
const popupNavigations = new WeakMap<WebContentsViewType, (url: string) => Promise<void>>();
export const BROWSER_PREVIEW_PARTITION = 'persist:browser-preview';
const themedSessions = new WeakSet<Session>();
let stopBrowserThemeUpdates: (() => void) | undefined;

function configureBrowserTheme(view: WebContentsViewType): void {
  const { nativeTheme } = electron;
  if (!nativeTheme) return;
  const backgroundColor = () => (nativeTheme.shouldUseDarkColors ? '#111318' : '#ffffff');
  view.setBackgroundColor(backgroundColor());

  if (!stopBrowserThemeUpdates) {
    const updateBackgrounds = () => {
      const color = backgroundColor();
      const isDark = nativeTheme.shouldUseDarkColors;
      for (const record of views.values()) {
        record.view.setBackgroundColor(color);
        updateElementPickerTheme(record, isDark);
      }
      for (const warm of warmPool) warm.setBackgroundColor(color);
      for (const recycling of recyclingViews) recycling.setBackgroundColor(color);
    };
    nativeTheme.on('updated', updateBackgrounds);
    stopBrowserThemeUpdates = () => nativeTheme.removeListener('updated', updateBackgrounds);
  }

  const previewSession = electron.session?.fromPartition?.(BROWSER_PREVIEW_PARTITION);
  if (!previewSession || themedSessions.has(previewSession)) return;
  previewSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      details.requestHeaders['Sec-CH-Prefers-Color-Scheme'] = nativeTheme.shouldUseDarkColors
        ? 'dark'
        : 'light';
      callback({ requestHeaders: details.requestHeaders });
    }
  );
  themedSessions.add(previewSession);
}

export function sanitizeBrowserUserAgent(ua: string): string {
  return ua
    .replace(/(^|\s)(?:Electron|Oria)\/\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function configureBrowserContents(
  webContents: WebContents,
  navigate?: (url: string) => Promise<void> | void
): void {
  const userAgent = webContents.getUserAgent?.();
  if (userAgent) webContents.setUserAgent(sanitizeBrowserUserAgent(userAgent));

  attachBrowserViewNavigationGuards(webContents, navigate);
  webContents.on('did-create-window', (childWindow) => {
    configureBrowserContents(childWindow.webContents);
  });
}

function createWarmView(): WebContentsViewType {
  const { WebContentsView } = electron;
  const v = new WebContentsView({
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: BROWSER_PREVIEW_PARTITION,
      backgroundThrottling: false,
    },
  });
  configureBrowserTheme(v);
  configureBrowserContents(v.webContents, (url) => popupNavigations.get(v)?.(url));
  return v;
}

function fillPool(): void {
  while (!shuttingDown && warmPool.length < POOL_MAX) {
    try {
      warmPool.push(createWarmView());
    } catch {
      break; // 内存不足时优雅降级，不影响主流程
    }
  }
}

function acquireWarmView(): WebContentsViewType {
  const view = warmPool.pop() ?? createWarmView();
  // open 只在 app ready 后调用；首次按需创建和池中复用后都异步补满。
  void Promise.resolve().then(fillPool);
  return view;
}

function clearWarmPool(): void {
  for (const view of warmPool.splice(0)) {
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
}

/** @internal 仅测试用 — 清空预热池以隔离测试间状态。 */
export { clearWarmPool as _clearWarmPool };

/** @internal 仅测试用 — 覆盖池容量上限（传 -1 恢复默认值）。 */
export function _setWarmPoolMax(n: number): void {
  POOL_MAX = n < 0 ? 2 : n;
}

function closeRecord(record: BrowserViewRecord): void {
  if (record.closed) return;
  record.closed = true;
  revokePage(record.owner, record.view.webContents);
  void clearElementPicker(record, true).catch(() => undefined);
  record.disposeListeners();
  if (recordsByWebContentsId.get(record.view.webContents.id) === record) {
    recordsByWebContentsId.delete(record.view.webContents.id);
  }
  cancelRecordDownloads(record);
  for (const listener of closedListeners) {
    try {
      listener({ ownerId: record.ownerId, scopeId: record.scopeId });
    } catch {
      /* Subscribers cannot prevent native view teardown. */
    }
  }
  popupNavigations.delete(record.view);
  for (const cancel of record.cancelNavigations) cancel(new Error('Browser view was closed.'));
  if (!record.parent.isDestroyed()) {
    record.parent.off('resize', record.resizeHandler);
    record.parent.contentView.removeChildView(record.clippingContainer ?? record.view);
  }
  record.clippingContainer?.removeChildView(record.view);
  record.clippingContainer = null;
  const key = keyFor(record.ownerId, record.scopeId);
  if (views.get(key) === record) views.delete(key);

  // Do not reuse contents while an old load can still complete. Only publish a
  // recycled view after its blank navigation and history reset have completed.
  const wc = record.view.webContents;
  if (
    !shuttingDown &&
    !wc.isDestroyed() &&
    record.queuedLoads === 0 &&
    warmPool.length < POOL_MAX
  ) {
    recyclingViews.add(record.view);
    try {
      if (wc.isDevToolsOpened?.()) wc.closeDevTools();
      wc.setZoomFactor(1);
      wc.setAudioMuted(false);
      void wc
        .loadURL('about:blank')
        .then(() => {
          recyclingViews.delete(record.view);
          if (wc.isDestroyed()) return;
          wc.navigationHistory.clear();
          if (!shuttingDown && warmPool.length < POOL_MAX) warmPool.push(record.view);
          else wc.close();
        })
        .catch(() => {
          recyclingViews.delete(record.view);
          if (!wc.isDestroyed()) wc.close();
        });
    } catch {
      recyclingViews.delete(record.view);
      if (!wc.isDestroyed()) wc.close();
    }
  } else if (!wc.isDestroyed()) {
    wc.close();
  }
}

function closeOwner(ownerId: number): void {
  for (const record of [...views.values()]) {
    if (record.ownerId === ownerId) closeRecord(record);
  }
  for (const [downloadId, download] of downloads) {
    if (download.record.ownerId !== ownerId) continue;
    download.dispose();
    downloads.delete(downloadId);
  }
}

/**
 * 每个 owner 只登记一次清扫钩子（owner 存活期内不重复注册、不因清扫而摘除）：
 * - destroyed：owner 销毁（正常/异常退出）；
 * - did-navigate：宿主整页 reload / 跨页跳转——此时 React 卸载路径的 close IPC
 *   可能来不及送达（webContents 是 navigate 而非 destroyed），主进程就地清扫，
 *   防原生视图幽灵残留（2026-08-27 真机复现：View→Reload 后 MDN 视图悬浮在
 *   无关会话之上，直至同 scopeId 重开覆盖）；
 * - render-process-gone：渲染进程崩溃，同域兜底。
 * SPA 的 pushState/hash 不触发 did-navigate-in-page 之外的任何事件，不会误扫。
 */
function ensureOwnerSweep(owner: WebContents): void {
  if (ownersWithCleanup.has(owner.id)) return;
  ownersWithCleanup.add(owner.id);
  const sweep = () => closeOwner(owner.id);
  owner.once('destroyed', () => {
    ownersWithCleanup.delete(owner.id);
    sweep();
  });
  owner.on('did-navigate', sweep);
  owner.on('render-process-gone', sweep);
}

function recordFor(owner: WebContents, scopeId: string): BrowserViewRecord | null {
  const record = views.get(keyFor(owner.id, scopeId));
  if (!record || record.closed || owner.isDestroyed() || record.view.webContents.isDestroyed())
    return null;
  return record;
}

function requireRecord(owner: WebContents, scopeId: string): BrowserViewRecord {
  const record = recordFor(owner, scopeId);
  if (!record) throw new Error('Browser view not found.');
  return record;
}

function assertRecordActive(record: BrowserViewRecord): void {
  if (
    record.closed ||
    views.get(keyFor(record.ownerId, record.scopeId)) !== record ||
    record.view.webContents.isDestroyed()
  )
    throw new Error('Browser view was closed.');
}

function invalidatePage(record: BrowserViewRecord) {
  record.readGeneration++;
  revokePage(record.owner, record.view.webContents);
}

function canReadPreview(record: BrowserViewRecord): boolean {
  const { view, parent, clippingContainer } = record;
  return Boolean(
    record.bounds &&
    !parent.isDestroyed() &&
    parent.isVisible() &&
    parent.isFocused() &&
    !parent.isMinimized() &&
    parent.contentView.children.includes(clippingContainer ?? view) &&
    (!clippingContainer ||
      (clippingContainer.getVisible() && clippingContainer.children.includes(view))) &&
    view.getVisible()
  );
}

function navigationState(record: BrowserViewRecord): BrowserViewNavigationState {
  const wc = record.view.webContents;
  return {
    url: wc.getURL(),
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
    isLoading: wc.isLoading(),
    ...(record.title ? { title: record.title } : {}),
    ...(record.faviconUrl ? { faviconUrl: record.faviconUrl } : {}),
  };
}

function applyRecordBounds(record: BrowserViewRecord): void {
  const { bounds, viewport, clippingContainer, owner, parent, view } = record;
  if (!bounds) return;
  const zoom = owner.getZoomFactor();
  const content = parent.getContentBounds();

  // Renderer geometry is in CSS pixels. Round the shared edges in window
  // DIP so an independently rounded width cannot cross the scrollport edge.
  const left = Math.round(bounds.x * zoom);
  const top = Math.round(bounds.y * zoom);
  const x = Math.max(0, left);
  const y = Math.max(0, top);
  const right = Math.min(
    content.width,
    Math.max(left + 1, Math.round((bounds.x + bounds.width) * zoom))
  );
  const bottom = Math.min(
    content.height,
    Math.max(top + 1, Math.round((bounds.y + bounds.height) * zoom))
  );
  if (right <= x || bottom <= y) {
    invalidatePage(record);
    (clippingContainer ?? view).setVisible(false);
    return;
  }

  const visibleBounds = { x, y, width: right - x, height: bottom - y };
  if (clippingContainer && viewport) {
    clippingContainer.setBounds(visibleBounds);
    view.setBounds({
      x: Math.round((bounds.x + viewport.offsetX) * zoom) - x,
      y: Math.round((bounds.y + viewport.offsetY) * zoom) - y,
      width: Math.max(1, Math.round(viewport.width * zoom)),
      height: Math.max(1, Math.round(viewport.height * zoom)),
    });
  } else view.setBounds(visibleBounds);
  view.setVisible(true);
  clippingContainer?.setVisible(true);
  record.wasShown = true;
}

function queueRecordTask(record: BrowserViewRecord, action: () => Promise<void>): Promise<void> {
  const queued = record.queuedLoads > 0;
  record.queuedLoads += 1;
  const perform = async () => {
    assertRecordActive(record);
    await action();
    assertRecordActive(record);
  };
  const task = queued ? record.loadChain.then(perform) : perform();
  const pending = task.finally(() => {
    record.queuedLoads -= 1;
  });
  record.loadChain = pending.catch(() => undefined);
  return pending;
}

/** Native history/reload methods return void. Listen before invoking them so
 * synchronous same-document commits and fast failures cannot race the waiter. */
function awaitNativeNavigation(record: BrowserViewRecord, action: () => void): Promise<void> {
  const wc = record.view.webContents;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      wc.off('did-stop-loading', stopped);
      wc.off('did-navigate-in-page', inPage);
      wc.off('did-fail-load', failed);
      wc.off('destroyed', destroyed);
      record.cancelNavigations.delete(cancel);
      if (error) reject(error);
      else resolve();
    };
    const stopped = () => finish();
    const inPage = (_event: unknown, _url: string, isMainFrame: boolean) => {
      if (isMainFrame && !wc.isLoading()) finish();
    };
    const failed = (
      _event: unknown,
      code: number,
      description: string,
      _url: string,
      isMainFrame: boolean
    ) => {
      if (isMainFrame && code !== ERR_ABORTED)
        finish(new Error(`Browser navigation failed: ${description} (${code}).`));
    };
    const destroyed = () => finish(new Error('Browser view was closed.'));
    const cancel = (error: Error) => finish(error);
    const timeout = setTimeout(() => finish(new Error('Browser navigation timed out.')), 30_000);
    wc.on('did-stop-loading', stopped);
    wc.on('did-navigate-in-page', inPage);
    wc.on('did-fail-load', failed);
    wc.on('destroyed', destroyed);
    record.cancelNavigations.add(cancel);
    try {
      action();
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function queueNativeNavigation(
  record: BrowserViewRecord,
  command: 'goBack' | 'goForward' | 'reload'
): Promise<void> {
  record.tailRequest = null;
  return queueRecordTask(record, async () => {
    const wc = record.view.webContents;
    if (command === 'goBack' && !wc.navigationHistory.canGoBack())
      throw new Error('No previous browser page.');
    if (command === 'goForward' && !wc.navigationHistory.canGoForward())
      throw new Error('No next browser page.');
    await awaitNativeNavigation(record, () => {
      if (command === 'reload') wc.reload();
      else wc.navigationHistory[command]();
    });
    record.committedRequestedUrl = wc.getURL();
  });
}

function queueRecordLoad(
  record: BrowserViewRecord,
  url: string,
  reuseCommitted = true
): Promise<void> {
  if (record.tailRequest?.url === url) return record.tailRequest.promise;
  if (
    reuseCommitted &&
    record.queuedLoads === 0 &&
    (record.committedRequestedUrl === url ||
      (!record.view.webContents.isLoading() && record.view.webContents.getURL() === url))
  ) {
    return Promise.resolve();
  }

  const key = keyFor(record.ownerId, record.scopeId);
  const performLoad = async () => {
    if (reuseCommitted && record.committedRequestedUrl === url) return;
    try {
      await record.view.webContents.loadURL(url);
    } catch (error) {
      const failure = error as { errno?: number; code?: string } | null | undefined;
      if (failure?.errno !== ERR_ABORTED && failure?.code !== 'ERR_ABORTED') throw error;
      // Chromium may abort the original request when the page starts a replacement navigation.
    }
    assertRecordActive(record);
    record.committedRequestedUrl = url;
    record.view.webContents.setZoomFactor(record.zoomFactor);
  };
  const task = queueRecordTask(record, performLoad);
  let pending!: Promise<void>;
  pending = task.finally(() => {
    if (record.tailRequest?.promise === pending) record.tailRequest = null;
  });
  record.tailRequest = { url, promise: pending };
  void pending.catch(() => {
    if (
      record.committedRequestedUrl === null &&
      record.queuedLoads === 0 &&
      views.get(key) === record
    ) {
      closeRecord(record);
    }
  });
  return pending;
}

function runElementPickerScript(contents: WebContents, code: string): Promise<unknown> {
  return contents.executeJavaScriptInIsolatedWorld(ELEMENT_PICKER_WORLD, [{ code }]);
}

function updateElementPickerTheme(record: BrowserViewRecord, isDark: boolean): void {
  const picker = record.elementPicker;
  if (!picker) return;
  const contents = record.view.webContents;
  void picker.ready
    .then(() => {
      if (record.elementPicker !== picker || contents.isDestroyed()) return;
      return runElementPickerScript(
        contents,
        `(() => {
          const picker = globalThis.__oriaElementPicker;
          if (picker?.token === ${JSON.stringify(picker.token)}) picker.setTheme?.(${isDark});
        })()`
      );
    })
    .catch(() => {
      // Navigation or teardown can invalidate the isolated world during the update.
    });
}

function mountElementPicker(token: string, language: 'zh' | 'en', isDark: boolean): string {
  const copy =
    language === 'zh'
      ? {
          comment: '添加批注或修改说明...',
          hint: 'Enter 添加 · Esc 取消',
          cancel: '取消',
          add: '添加到对话',
        }
      : {
          comment: 'Add a note about this element...',
          hint: 'Enter to add · Esc to cancel',
          cancel: 'Cancel',
          add: 'Add to Chat',
        };
  const css = `
      form {
        --panel: #ffffff; --border: rgba(15,23,42,0.12); --elevation: 0 12px 32px rgba(15,23,42,0.14);
        --input: #f8fafc; --text: #1e293b; --muted: #64748b; --tag: #2563eb;
        --hover: rgba(15,23,42,0.06); --focus: 0 0 0 2px rgba(59,130,246,0.35);
        --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        position: absolute; display: grid; gap: 8px; box-sizing: border-box;
        width: min(300px, calc(100vw - 16px)); max-height: calc(100vh - 16px);
        overflow: auto; pointer-events: auto; padding: 12px; border-radius: 12px;
        background: var(--panel); color: var(--text); border: 1px solid var(--border);
        box-shadow: var(--elevation);
        font: 12px/1.4 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
        color-scheme: light; direction: ltr; text-align: start;
      }
      form[data-theme="dark"] {
        --panel: #1a1d24; --border: rgba(255,255,255,0.12);
        --elevation: 0 12px 32px rgba(0,0,0,0.45), 0 0 0 1px rgba(255,255,255,0.06);
        --input: #14171d; --text: #f1f5f9; --muted: #a0a9b8; --tag: #60a5fa;
        --hover: rgba(255,255,255,0.08);
        color-scheme: dark;
      }
      form[hidden] { display: none; }
      header, footer { display: flex; align-items: center; gap: 6px; }
      strong {
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        background: rgba(59,130,246,0.14); color: var(--tag);
        font: 500 11.5px/1.4 var(--mono); border-radius: 6px; padding: 2px 7px;
      }
      header span { color: var(--muted); font: 10.5px/1.4 var(--mono); white-space: nowrap; }
      textarea {
        display: block; box-sizing: border-box; width: 100%; min-height: 62px; resize: none;
        padding: 8px; border-radius: 8px; border: 1px solid var(--border); font: inherit;
        background: var(--input); color: inherit;
      }
      textarea:focus, button:focus-visible { outline: none; box-shadow: var(--focus); }
      textarea::placeholder { color: var(--muted); }
      footer { flex-wrap: wrap; justify-content: flex-end; }
      footer span { flex: 1; color: var(--muted); font-size: 10.5px; }
      button {
        border: none; background: transparent; color: var(--muted); border-radius: 7px;
        cursor: pointer; font: inherit; padding: 5px 9px; white-space: nowrap;
      }
      button:hover { background: var(--hover); color: var(--text); }
      button[type=submit] { background: #3b82f6; color: #fff; font-weight: 500; }
      button[type=submit]:hover { background: #2563eb; }
      button[type=submit]:active { background: #1d4ed8; }
    `;
  return String.raw`(() => {
    globalThis.__oriaElementPicker?.cleanup();
    const token = ${JSON.stringify(token)};
    const copy = ${JSON.stringify(copy)};
    const host = document.createElement('div');
    host.id = '__oria_element_picker_host__';
    for (const [name, value] of Object.entries({
      all: 'initial', position: 'fixed', inset: '0', 'pointer-events': 'none',
      'z-index': '2147483647',
    })) host.style.setProperty(name, value, 'important');

    const root = host.attachShadow({ mode: 'closed' });
    const styles = new CSSStyleSheet();
    styles.replaceSync(${JSON.stringify(css)});
    root.adoptedStyleSheets = [styles];
    const box = document.createElement('div');
    const label = document.createElement('div');
    Object.assign(box.style, {
      position: 'absolute', display: 'none', boxSizing: 'border-box',
      border: '1.5px solid #3b82f6', backgroundColor: 'rgba(59, 130, 246, 0.14)',
      pointerEvents: 'none',
    });
    Object.assign(label.style, {
      position: 'absolute', display: 'none', boxSizing: 'border-box', maxWidth: '100%',
      backgroundColor: '#111827', color: '#f9fafb', borderRadius: '4px',
      padding: '3px 6px', font: '11px/16px system-ui, sans-serif', textAlign: 'left',
      direction: 'ltr', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      pointerEvents: 'none',
    });
    const popover = document.createElement('form');
    const header = document.createElement('header');
    const name = document.createElement('strong');
    const size = document.createElement('span');
    const textarea = document.createElement('textarea');
    const footer = document.createElement('footer');
    const hint = document.createElement('span');
    const cancelButton = document.createElement('button');
    const addButton = document.createElement('button');
    popover.hidden = true;
    const setTheme = (dark) => {
      popover.dataset.theme = dark ? 'dark' : 'light';
    };
    setTheme(${isDark});
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-modal', 'true');
    popover.setAttribute('aria-labelledby', 'element-name');
    name.id = 'element-name';
    textarea.placeholder = copy.comment;
    textarea.setAttribute('aria-label', copy.comment);
    textarea.setAttribute('aria-describedby', 'element-comment-hint');
    textarea.maxLength = ${MAX_PICKER_COMMENT_LENGTH};
    hint.id = 'element-comment-hint';
    hint.textContent = copy.hint;
    cancelButton.type = 'button';
    cancelButton.textContent = copy.cancel;
    addButton.type = 'submit';
    addButton.textContent = copy.add;
    header.append(name, size);
    footer.append(hint, cancelButton, addButton);
    popover.append(header, textarea, footer);
    root.append(box, label, popover);
    document.documentElement.append(host);

    let hovered = null;
    let selected = null;
    const isLocked = () => !popover.hidden;
    const getTarget = (event) => {
      const target = document.elementFromPoint(event.clientX, event.clientY);
      return target === host ? null : target;
    };
    const tagAndClasses = (node) =>
      CSS.escape(node.localName) + [...node.classList].slice(0, 3)
        .map((name) => '.' + CSS.escape(name)).join('');
    const concise = (value, limit) => (value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
    const displayNameFor = (element) => {
      const tag = element.localName;
      const fieldName = concise(element.getAttribute('name'), 64);
      if (fieldName && /^(input|textarea|select)$/.test(tag))
        return tag + '[name=' + JSON.stringify(fieldName) + ']';
      const text = concise(
        tag === 'img' ? element.getAttribute('alt') :
          /^(a|h[1-6])$/.test(tag) ? element.innerText ?? element.textContent : '',
        64
      );
      if (text) return tag + ' ' + JSON.stringify(text);
      const id = element.id ? '#' + CSS.escape(element.id) : '';
      const classes = [...element.classList].slice(0, 1).map((value) => '.' + CSS.escape(value)).join('');
      return (tag + id + classes).slice(0, 120);
    };
    const placePopover = ({ x, y, width, height }) => {
      const maxLeft = innerWidth - popover.offsetWidth;
      const maxTop = innerHeight - popover.offsetHeight;
      const clamp = (value, max, margin) => Math.max(margin, Math.min(value, max - margin));
      const findPlacement = (gap, margin) => {
        const alignedX = clamp(x, maxLeft, margin);
        const alignedY = clamp(y, maxTop, margin);
        return [
          [alignedX, y + height + gap],
          [alignedX, y - popover.offsetHeight - gap],
          [x + width + gap, alignedY],
          [x - popover.offsetWidth - gap, alignedY],
        ].find(([left, top]) =>
          left >= margin && left <= maxLeft - margin && top >= margin && top <= maxTop - margin
        );
      };
      const [popoverX, popoverY] = findPlacement(10, 8)
        ?? findPlacement(10, 0)
        ?? findPlacement(0, 0)
        ?? [clamp(x, maxLeft, 8), clamp(y + height + 10, maxTop, 8)];
      popover.style.left = popoverX + 'px';
      popover.style.top = popoverY + 'px';
    };
    const draw = () => {
      if (!selected?.isConnected) {
        box.style.display = label.style.display = 'none';
        if (isLocked()) cancel();
        return;
      }
      const { x, y, width, height, bottom } = selected.getBoundingClientRect();
      Object.assign(box.style, {
        display: 'block', left: x + 'px', top: y + 'px',
        width: width + 'px', height: height + 'px',
      });
      const dimensions = Math.round(width) + '×' + Math.round(height);
      if (isLocked()) {
        label.style.display = 'none';
        size.textContent = dimensions;
        placePopover({ x, y, width, height });
        return;
      }
      label.textContent = displayNameFor(selected) + ' · ' + dimensions;
      label.style.display = 'block';
      const left = Math.max(0, Math.min(x, innerWidth - label.offsetWidth));
      const above = y - label.offsetHeight - 4;
      const top = Math.max(0, Math.min(above >= 0 ? above : bottom + 4, innerHeight - label.offsetHeight));
      label.style.left = left + 'px';
      label.style.top = top + 'px';
    };
    const hover = (event) => {
      if (!event.isTrusted || isLocked()) return;
      const target = getTarget(event);
      if (target !== hovered || !selected?.isConnected) selected = target;
      hovered = target;
      draw();
    };
    const consume = (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };
    const walk = (up) => {
      const next = up ? selected?.parentElement : selected?.firstElementChild;
      if (next && next !== host) selected = next;
      draw();
    };
    const report = (payload) => console.debug(${JSON.stringify(ELEMENT_PICKER_SENTINEL)} + token + ':' + JSON.stringify(payload));
    const cancel = () => {
      cleanup();
      report({ cancelled: true });
    };
    const keydown = (event) => {
      if (!event.isTrusted) return;
      if (event.key === 'Escape') {
        consume(event);
        cancel();
      } else if (isLocked()) {
        if (event.key === 'Tab') {
          consume(event);
          const fields = [textarea, cancelButton, addButton];
          const current = fields.indexOf(root.activeElement);
          const next = event.shiftKey
            ? (current <= 0 ? fields.length - 1 : current - 1)
            : (current + 1) % fields.length;
          fields[next].focus({ preventScroll: true });
        } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && root.activeElement === textarea) {
          consume(event);
          submit();
        }
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        consume(event);
        walk(event.key === 'ArrowUp');
      }
    };
    const wheel = (event) => {
      if (!event.isTrusted || isLocked() || !event.altKey || !event.deltaY) return;
      consume(event);
      walk(event.deltaY < 0);
    };
    const selectorFor = (element) => {
      const parts = [];
      for (let node = element; node && parts.length < 8; node = node.parentElement) {
        if (node.id) {
          parts.unshift('#' + CSS.escape(node.id));
          break;
        }
        let part = tagAndClasses(node);
        if (node.parentElement) {
          const siblings = [...node.parentElement.children].filter((sibling) => sibling.localName === node.localName);
          if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
        }
        parts.unshift(part);
      }
      return parts.join(' > ').slice(0, 2048);
    };
    const stripScripts = (root) => {
      root.querySelectorAll('script').forEach((script) => script.remove());
      root.querySelectorAll('template').forEach((template) => {
        if (template.content) stripScripts(template.content);
      });
    };
    const submit = () => {
      const element = selected;
      cleanup();
      if (!element?.isConnected) {
        report({ cancelled: true });
        return;
      }
      try {
        const tagName = element.localName;
        const copy = tagName === 'script' ? null : element.cloneNode(true);
        if (copy) stripScripts(copy);
        const bytes = new TextEncoder().encode(copy?.outerHTML ?? '');
        const outerHTML = new TextDecoder().decode(bytes.subarray(0, ${MAX_HIT_HTML_LENGTH}), { stream: true });
        const image = element.closest('img');
        const imageSrc = image?.currentSrc || (image?.getAttribute('src') ? image.src : undefined);
        const { x, y, width, height } = element.getBoundingClientRect();
        const evidence = {
          tagName,
          displayName: displayNameFor(element),
          comment: textarea.value.trim().slice(0, ${MAX_PICKER_COMMENT_LENGTH}),
          selector: selectorFor(element),
          text: (copy?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 400),
          outerHTML,
          imageSrc: imageSrc?.slice(0, 16384),
          bounds: { x, y, width, height },
        };
        // Let Chromium paint the page without the overlay before main captures the crop.
        requestAnimationFrame(() => requestAnimationFrame(() => report(evidence)));
      } catch {
        report({ cancelled: true });
      }
    };
    const click = (event) => {
      if (!event.isTrusted || (isLocked() && event.target === host)) return;
      consume(event);
      if (isLocked()) return cancel();
      const target = getTarget(event);
      selected = target === hovered && selected?.isConnected ? selected : target;
      if (!selected) return cancel();
      name.textContent = displayNameFor(selected);
      name.title = name.textContent;
      popover.hidden = false;
      draw();
      textarea.focus({ preventScroll: true });
    };
    cancelButton.addEventListener('click', cancel);
    popover.addEventListener('submit', (event) => {
      event.preventDefault();
      submit();
    });
    popover.addEventListener('keydown', (event) => event.stopPropagation());
    popover.addEventListener('click', (event) => event.stopPropagation());
    const listeners = {
      mousemove: hover, click, keydown, wheel, scroll: draw, resize: draw, pagehide: cleanup,
    };
    function cleanup() {
      for (const [type, listener] of Object.entries(listeners)) {
        window.removeEventListener(type, listener, true);
      }
      host.remove();
      if (globalThis.__oriaElementPicker?.token === token) delete globalThis.__oriaElementPicker;
    }
    globalThis.__oriaElementPicker = { token, cleanup, setTheme };
    for (const [type, listener] of Object.entries(listeners)) {
      window.addEventListener(type, listener, { capture: true, passive: false });
    }
  })()`;
}

function sendElementPicked(
  record: BrowserViewRecord,
  result: Omit<BrowserViewElementPicked, 'scopeId'>
): void {
  if (record.owner.isDestroyed()) return;
  try {
    record.owner.send('browser-view:element-picked', { scopeId: record.scopeId, ...result });
  } catch {
    /* Owner teardown raced the event. */
  }
}

async function clearElementPicker(record: BrowserViewRecord, notify = false): Promise<void> {
  const picker = record.elementPicker;
  if (!picker) return;
  record.elementPicker = undefined;
  picker.detach();
  if (notify) sendElementPicked(record, { cancelled: true });
  const contents = record.view.webContents;
  if (!contents.isDestroyed()) {
    await runElementPickerScript(
      contents,
      `(() => {
      const picker = globalThis.__oriaElementPicker;
      if (picker?.token === ${JSON.stringify(picker.token)}) picker.cleanup();
    })()`
    );
  }
}

function parsePickedElement(value: unknown): BrowserViewPickedElement | undefined {
  if (typeof value !== 'object' || !value) return;
  const { tagName, selector, text, outerHTML, imageSrc, bounds, displayName, comment } =
    value as Partial<BrowserViewPickedElement>;
  if (
    typeof tagName !== 'string' ||
    typeof selector !== 'string' ||
    typeof text !== 'string' ||
    typeof outerHTML !== 'string' ||
    Buffer.byteLength(outerHTML) > MAX_HIT_HTML_LENGTH ||
    !bounds ||
    ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
  )
    return;
  return {
    tagName,
    selector: selector.slice(0, 2048),
    text: text.slice(0, 400),
    outerHTML,
    ...(typeof displayName === 'string' ? { displayName: displayName.slice(0, 120) } : {}),
    ...(typeof comment === 'string'
      ? { comment: comment.slice(0, MAX_PICKER_COMMENT_LENGTH) }
      : {}),
    ...(typeof imageSrc === 'string' ? { imageSrc: imageSrc.slice(0, 16_384) } : {}),
    bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
  };
}

async function capturePickedElement(record: BrowserViewRecord, bounds: BrowserViewBounds) {
  if (bounds.width <= 0 || bounds.height <= 0) return;
  try {
    const { width, height } = record.view.getBounds();
    const zoom = record.zoomFactor;
    const x = Math.max(0, Math.floor(bounds.x * zoom));
    const y = Math.max(0, Math.floor(bounds.y * zoom));
    const right = Math.min(width, Math.ceil((bounds.x + bounds.width) * zoom));
    const bottom = Math.min(height, Math.ceil((bounds.y + bounds.height) * zoom));
    if (right <= x || bottom <= y) return;
    const image = await record.view.webContents.capturePage({
      x,
      y,
      width: right - x,
      height: bottom - y,
    });
    if (!image.isEmpty()) return image.toDataURL();
  } catch {
    /* Element evidence remains available when the crop cannot be captured. */
  }
}

let assistanceResolver: BrowserAssistanceResolver | undefined;

export const browserViewService = {
  setAssistanceResolver(resolve: BrowserAssistanceResolver) {
    assistanceResolver = resolve;
  },

  revokeSessionAssistance(sessionId: string) {
    for (const record of views.values()) {
      if (record.scopeId.startsWith(`oria-core-preview:${sessionId}:`)) invalidatePage(record);
    }
  },

  shutdown(): void {
    if (shuttingDown) return;
    assistanceResolver = undefined;
    shuttingDown = true;
    stopBrowserThemeUpdates?.();
    for (const record of [...views.values()]) closeRecord(record);
    downloads.clear();
    clearWarmPool();
    for (const view of recyclingViews) {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
    recyclingViews.clear();
  },

  getHandoffWebContents(owner: WebContents, scopeId: string): WebContents | null {
    return recordFor(owner, scopeId)?.view.webContents ?? null;
  },

  subscribeClosed(listener: (event: { ownerId: number; scopeId: string }) => void): () => void {
    closedListeners.add(listener);
    return () => {
      closedListeners.delete(listener);
    };
  },

  open(owner: WebContents, parent: BrowserWindow, scopeId: string, url: string): Promise<void> {
    if (shuttingDown) return Promise.reject(new Error('Browser view service is shut down.'));
    if (owner.isDestroyed() || parent.isDestroyed())
      return Promise.reject(new Error('Browser owner was closed.'));
    const prior = recordFor(owner, scopeId);
    if (prior) return queueRecordLoad(prior, url);

    const view = acquireWarmView();
    let record: BrowserViewRecord;
    const resizeHandler = () => {
      if (!record.closed && !parent.isDestroyed() && record.bounds) {
        applyRecordBounds(record);
      }
    };
    record = {
      owner,
      ownerId: owner.id,
      scopeId,
      parent,
      view,
      resizeHandler,
      bounds: null,
      viewport: null,
      clippingContainer: null,
      committedRequestedUrl: null,
      readGeneration: 0,
      privateNavigation: false,
      sensitiveNavigation: false,
      wasShown: false,
      loadChain: Promise.resolve(),
      tailRequest: null,
      queuedLoads: 0,
      closed: false,
      zoomFactor: 1,
      disposeListeners: () => undefined,
      cancelNavigations: new Set(),
      title: '',
    };
    views.set(keyFor(owner.id, scopeId), record);
    recordsByWebContentsId.set(view.webContents.id, record);
    attachDownloadSession(view.webContents.session);
    view.setVisible(false);
    parent.contentView.addChildView(view);
    popupNavigations.set(view, (nextUrl) => queueRecordLoad(record, nextUrl, false));
    // Chromium otherwise propagates zoom to all views visiting the same origin.
    view.webContents.setZoomMode('isolated');
    view.webContents.setZoomFactor(record.zoomFactor);
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    parent.on('resize', resizeHandler);

    ensureOwnerSweep(owner);

    const active = () => !record.closed && !owner.isDestroyed() && !view.webContents.isDestroyed();
    const send = (emit: () => void) => {
      if (!active()) return;
      try {
        emit();
      } catch {
        /* Owner teardown raced the event. */
      }
    };
    const emitNavigationState = () => {
      if (active())
        send(() =>
          owner.send('browser-view:navigation-state-changed', {
            scopeId,
            ...navigationState(record),
          })
        );
    };
    const emitPageMeta = () =>
      send(() =>
        owner.send('browser-view:page-meta', {
          scopeId,
          url: view.webContents.getURL(),
          title: record.title,
          ...(record.faviconUrl ? { faviconUrl: record.faviconUrl } : {}),
          isLoading: view.webContents.isLoading(),
        } satisfies BrowserViewPageMeta)
      );
    const emitLoadingState = () => {
      emitNavigationState();
      emitPageMeta();
    };
    const updateTitle = (_event: unknown, title: string) => {
      if (!active()) return;
      record.title = title;
      emitPageMeta();
    };
    const updateFavicon = (_event: unknown, favicons: string[]) => {
      if (!active()) return;
      record.faviconUrl = favicons.find(
        (url) => /^(https?:\/\/|data:image\/[a-z0-9.+-]+[;,])/i.test(url) && url.length <= 16_384
      );
      emitPageMeta();
    };
    const restoreZoom = () => {
      if (active()) view.webContents.setZoomFactor(record.zoomFactor);
    };
    let resetHistory = true;
    let privateRedirectChain = false;
    let sensitiveRedirectChain = false;
    const emitUrl = (_event: unknown, nextUrl: string) => {
      if (!active()) return;
      invalidatePage(record);
      record.privateNavigation ||= isPrivatePreviewUrl(nextUrl);
      record.sensitiveNavigation ||= isSensitivePreviewUrl(nextUrl);
      if (resetHistory) {
        view.webContents.navigationHistory.clear();
        resetHistory = false;
      }
      restoreZoom();
      send(() => owner.send('browser-view:url-changed', { scopeId, url: nextUrl }));
      emitNavigationState();
      emitPageMeta();
    };
    const emitMainFrameUrl = (event: unknown, nextUrl: string) => {
      if (!active()) return;
      // Only a new committed document clears previous protection. A cancelled
      // load leaves the original (potentially sensitive) document in place.
      record.sensitiveNavigation = sensitiveRedirectChain;
      sensitiveRedirectChain = false;
      record.privateNavigation = privateRedirectChain;
      privateRedirectChain = false;
      record.title = '';
      record.faviconUrl = undefined;
      emitUrl(event, nextUrl);
    };
    const emitInPageUrl = (event: unknown, nextUrl: string, isMainFrame: boolean) => {
      if (isMainFrame) emitUrl(event, nextUrl);
    };
    const cancelPicker = () => {
      void clearElementPicker(record, true).catch(() => undefined);
    };
    const onNavigationStart = (
      details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      url: string,
      isSameDocument: boolean,
      isMainFrame: boolean
    ) => {
      if (!(details.isMainFrame ?? isMainFrame)) return;
      invalidatePage(record);
      // Retain protection across redirects and history.replaceState, including
      // OAuth callbacks that erase credentials from the address bar.
      const sensitive = isPrivatePreviewUrl(details.url ?? url);
      const accountTransition = isSensitivePreviewUrl(details.url ?? url);
      if (!(details.isSameDocument ?? isSameDocument)) {
        privateRedirectChain = sensitive;
        sensitiveRedirectChain = accountTransition;
      }
      record.sensitiveNavigation ||= accountTransition;
      record.privateNavigation ||= sensitive;
      cancelPicker();
    };
    const onRedirect = (
      details: Electron.Event<Electron.WebContentsDidRedirectNavigationEventParams>,
      url: string,
      _isSameDocument: boolean,
      isMainFrame: boolean
    ) => {
      if (!(details.isMainFrame ?? isMainFrame)) return;
      sensitiveRedirectChain ||= isSensitivePreviewUrl(details.url ?? url);
      record.sensitiveNavigation ||= sensitiveRedirectChain;
      privateRedirectChain ||= isPrivatePreviewUrl(details.url ?? url);
      record.privateNavigation ||= privateRedirectChain;
    };
    view.webContents.on('did-start-navigation', onNavigationStart);
    view.webContents.on('did-redirect-navigation', onRedirect);
    view.webContents.on('render-process-gone', cancelPicker);
    view.webContents.on('did-navigate', emitMainFrameUrl);
    view.webContents.on('did-navigate-in-page', emitInPageUrl);
    view.webContents.on('did-start-loading', emitLoadingState);
    view.webContents.on('did-stop-loading', emitLoadingState);
    view.webContents.on('page-title-updated', updateTitle);
    view.webContents.on('page-favicon-updated', updateFavicon);
    view.webContents.on('dom-ready', restoreZoom);

    const emitConsole = (
      details: Electron.Event<Electron.WebContentsConsoleMessageEventParams>,
      ...legacy: [number, string, number, string]
    ) => {
      const message = details.message ?? legacy[1];
      if (!message || message.startsWith(ELEMENT_PICKER_SENTINEL)) return;
      const level = details.level
        ? { debug: 0, info: 1, warning: 2, error: 3 }[details.level]
        : legacy[0];
      const line = details.lineNumber ?? legacy[2];
      const sourceId = details.sourceId ?? legacy[3];
      const payload: BrowserViewConsoleMessage = { scopeId, level, message, line, sourceId };
      send(() => owner.send('browser-view:console-message', payload));
    };
    const interceptFind = (event: { preventDefault(): void }, input: Input) => {
      if (
        !active() ||
        input.type !== 'keyDown' ||
        input.key.toLowerCase() !== 'f' ||
        !(input.meta || input.control) ||
        input.alt
      )
        return;
      event.preventDefault();
      send(() => {
        owner.focus();
        owner.send('browser-view:find-requested', { scopeId });
      });
    };
    view.webContents.on('before-input-event', interceptFind);
    view.webContents.on('console-message', emitConsole);
    const nativeDestroyed = () => closeRecord(record);
    view.webContents.on('destroyed', nativeDestroyed);
    record.disposeListeners = () => {
      view.webContents.off('did-start-navigation', onNavigationStart);
      view.webContents.off('did-redirect-navigation', onRedirect);
      view.webContents.off('render-process-gone', cancelPicker);
      view.webContents.off('did-navigate', emitMainFrameUrl);
      view.webContents.off('did-navigate-in-page', emitInPageUrl);
      view.webContents.off('did-start-loading', emitLoadingState);
      view.webContents.off('did-stop-loading', emitLoadingState);
      view.webContents.off('page-title-updated', updateTitle);
      view.webContents.off('page-favicon-updated', updateFavicon);
      view.webContents.off('dom-ready', restoreZoom);
      view.webContents.off('console-message', emitConsole);
      view.webContents.off('before-input-event', interceptFind);
      view.webContents.off('destroyed', nativeDestroyed);
    };
    return queueRecordLoad(record, url);
  },

  close(owner: WebContents, scopeId: string): void {
    const record = recordFor(owner, scopeId);
    if (record) closeRecord(record);
  },

  async navigate(owner: WebContents, scopeId: string, url: string): Promise<void> {
    return queueRecordLoad(requireRecord(owner, scopeId), url, false);
  },

  getNavigationState(owner: WebContents, scopeId: string): BrowserViewNavigationState | null {
    const record = recordFor(owner, scopeId);
    return record ? navigationState(record) : null;
  },

  async goBack(owner: WebContents, scopeId: string): Promise<void> {
    return queueNativeNavigation(requireRecord(owner, scopeId), 'goBack');
  },

  async goForward(owner: WebContents, scopeId: string): Promise<void> {
    return queueNativeNavigation(requireRecord(owner, scopeId), 'goForward');
  },

  async reload(owner: WebContents, scopeId: string): Promise<void> {
    return queueNativeNavigation(requireRecord(owner, scopeId), 'reload');
  },

  async clearSiteData(
    owner: WebContents,
    scopeId?: string,
    origin?: string
  ): Promise<{ ok: boolean; origin?: string; error?: string }> {
    try {
      const matches =
        scopeId === undefined
          ? [...views.values()].filter(
              (record) => record.ownerId === owner.id && recordFor(owner, record.scopeId)
            )
          : [recordFor(owner, scopeId)];
      if (matches.length > 1) return { ok: false, error: 'A browser view scope is required.' };
      const [record] = matches;
      if (!record) return { ok: false, error: 'Browser view not found.' };

      const contents = record.view.webContents;
      const url = URL.parse(origin ?? contents.getURL());
      if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
        return { ok: false, error: 'An HTTP or HTTPS origin is required.' };
      }
      // Signing out or clearing this shared partition invalidates other partners' controls too.
      for (const other of views.values()) {
        if (other.view.webContents.session === contents.session) invalidatePage(other);
      }
      await contents.session.clearStorageData({ origin: url.origin });
      return { ok: true, origin: url.origin };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  stop(owner: WebContents, scopeId: string): void {
    requireRecord(owner, scopeId).view.webContents.stop();
  },

  toggleDevTools(owner: WebContents, scopeId: string): boolean {
    const contents = requireRecord(owner, scopeId).view.webContents;
    if (contents.isDevToolsOpened()) {
      contents.closeDevTools();
      return false;
    }
    contents.openDevTools({ mode: 'detach' });
    return true;
  },

  openDevTools(owner: WebContents, scopeId: string): void {
    requireRecord(owner, scopeId).view.webContents.openDevTools({ mode: 'detach' });
  },

  findInPage(owner: WebContents, scopeId: string, text: string, options?: FindInPageOptions): void {
    const contents = requireRecord(owner, scopeId).view.webContents;
    if (text) contents.findInPage(text, options);
    else contents.stopFindInPage('clearSelection');
  },

  listDownloads(owner: WebContents, scopeId: string): BrowserViewDownloadUpdated[] {
    if (owner.isDestroyed()) throw new Error('Browser owner was closed.');
    return [...downloads.values()]
      .filter(
        (download) => download.record.ownerId === owner.id && download.value.scopeId === scopeId
      )
      .map((download) => ({ ...download.value }));
  },

  async downloadAction(
    owner: WebContents,
    scopeId: string,
    downloadId: string,
    action: BrowserViewDownloadAction
  ): Promise<void> {
    const download = downloads.get(downloadId);
    if (
      !download ||
      owner.isDestroyed() ||
      download.record.ownerId !== owner.id ||
      download.value.scopeId !== scopeId
    ) {
      throw new Error('Download not found.');
    }
    if (action === 'open' || action === 'show-in-folder') {
      if (!download.done || download.value.state !== 'completed')
        throw new Error('Download has not completed.');
      if (action === 'open') {
        const error = await electron.shell.openPath(download.value.savePath);
        if (error) throw new Error(error);
      } else electron.shell.showItemInFolder(download.value.savePath);
      return;
    }
    if (download.done) throw new Error('Download has already finished.');
    if (action === 'pause') download.item.pause();
    else if (action === 'resume') {
      if (!download.item.canResume()) throw new Error('Download cannot resume.');
      download.item.resume();
    } else if (action === 'cancel') download.item.cancel();
    else throw new Error('Invalid download action.');
    if (!download.done) emitDownload(download);
  },

  getUrl(owner: WebContents, scopeId: string): string | null {
    return recordFor(owner, scopeId)?.view.webContents.getURL() ?? null;
  },

  setBounds(
    owner: WebContents,
    scopeId: string,
    bounds: BrowserViewBounds | null,
    viewport?: BrowserViewViewport
  ): void {
    const record = recordFor(owner, scopeId);
    if (!record) return;
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
      // Keep the native page viewport stable beneath annotation snapshots and
      // temporary overlays; shrinking it would reflow the hit-test target.
      invalidatePage(record);
      (record.clippingContainer ?? record.view).setVisible(false);
      record.bounds = null;
      return;
    }
    record.bounds = bounds;
    record.viewport = viewport ?? null;
    if (viewport && !record.clippingContainer) {
      const container = new electron.View();
      // WebContentsView ignores renderer CSS overflow. A native parent clips
      // the full device viewport to the visible pane without changing its size.
      record.parent.contentView.removeChildView(record.view);
      container.addChildView(record.view);
      record.parent.contentView.addChildView(container);
      record.clippingContainer = container;
    } else if (!viewport && record.clippingContainer) {
      record.clippingContainer.removeChildView(record.view);
      record.parent.contentView.removeChildView(record.clippingContainer);
      record.parent.contentView.addChildView(record.view);
      record.clippingContainer = null;
    }
    applyRecordBounds(record);
  },

  async assist(owner: WebContents, request: BrowserAssistanceRequest): Promise<string> {
    const record = requireRecord(owner, request.scopeId);
    const generation = record.readGeneration;
    const contents = record.view.webContents;
    const resolver = assistanceResolver;
    const authority = await resolver?.(owner.id, request);
    if (!authority) throw new Error('Browser assistance request unavailable.');
    return assistPage(
      {
        identity: authority.identity,
        owner,
        parent: record.parent,
        contents,
        generation,
        current: () =>
          assistanceResolver === resolver &&
          authority.isCurrent() &&
          recordFor(owner, request.scopeId) === record &&
          record.owner === owner &&
          record.parent.webContents === owner &&
          !!record.committedRequestedUrl &&
          record.readGeneration === generation &&
          !record.sensitiveNavigation &&
          !record.queuedLoads &&
          !contents.isLoadingMainFrame() &&
          canReadPreview(record) &&
          ![...views.values()].some(
            (other) => other !== record && other.owner === owner && canReadPreview(other)
          ),
      },
      request
    );
  },

  cancelAssist(owner: WebContents, request: BrowserAssistanceTarget) {
    cancelPageRequest(owner, request, recordFor(owner, request.scopeId)?.view.webContents);
  },

  async read(
    owner: WebContents,
    scopeId: string,
    options: { start?: number; count?: number; manualCopy?: true } = {}
  ): Promise<BrowserViewReadResult | null> {
    const record = recordFor(owner, scopeId);
    if (!record || !record.committedRequestedUrl) return null;
    const requestedUrl = record.committedRequestedUrl;
    const generation = record.readGeneration;
    const manual = options.manualCopy === true;
    const contents = record.view.webContents;
    let currentUrl: string;
    let page: { title: string; text: string };
    try {
      currentUrl = contents.getURL();
      if (!manual) {
        if (
          record.privateNavigation ||
          isPrivatePreviewUrl(requestedUrl) ||
          isPrivatePreviewUrl(currentUrl)
        )
          throw new Error(READ_DENIED);
        // Initial bounds arrive one animation frame after loadURL resolves.
        if (!record.wasShown && !record.bounds) return null;
        if (!canReadPreview(record)) throw new Error(READ_DENIED);
      }
      if (record.queuedLoads || contents.isLoadingMainFrame()) return null;
      page = await readPreviewDocument(contents, currentUrl, manual);
      if (
        recordFor(owner, scopeId) !== record ||
        generation !== record.readGeneration ||
        record.committedRequestedUrl !== requestedUrl ||
        record.queuedLoads ||
        contents.isLoadingMainFrame() ||
        contents.getURL() !== currentUrl ||
        (!manual && (record.privateNavigation || !canReadPreview(record)))
      )
        throw new Error(READ_DENIED);
    } catch {
      throw new Error(READ_DENIED);
    }
    const { text } = page;
    const start = Math.max(0, Math.floor(Number.isFinite(options.start) ? options.start! : 0));
    const requestedCount = Math.floor(Number.isFinite(options.count) ? options.count! : 24_000);
    const count = Math.min(24_000, Math.max(1, requestedCount));
    const end = Math.min(text.length, start + count);
    return {
      kind: 'url',
      requested_url: requestedUrl,
      current_url: currentUrl,
      url: currentUrl,
      title: page.title,
      text: text.slice(start, end),
      start,
      end,
      total_chars: text.length,
    };
  },

  getAudioMuted(owner: WebContents, scopeId: string): boolean | null {
    const record = recordFor(owner, scopeId);
    return record ? record.view.webContents.isAudioMuted() : null;
  },

  setAudioMuted(owner: WebContents, scopeId: string, muted: boolean): boolean {
    const record = recordFor(owner, scopeId);
    if (!record) return false;
    record.view.webContents.setAudioMuted(muted);
    return true;
  },

  setZoom(owner: WebContents, scopeId: string, zoomFactor: number): boolean {
    const record = recordFor(owner, scopeId);
    if (!record) return false;
    if (!Number.isFinite(zoomFactor)) return false;
    const clamped = Math.min(2, Math.max(0.5, zoomFactor));
    record.view.webContents.setZoomFactor(clamped);
    record.zoomFactor = clamped;
    return true;
  },

  getZoom(owner: WebContents, scopeId: string): number | null {
    const record = recordFor(owner, scopeId);
    if (!record) return null;
    return record.zoomFactor;
  },

  /** Electron WebContentsView has no supported mouse-passthrough API. Browsing
   * already accepts input; annotation must report unavailable to its caller. */
  setInteractive(owner: WebContents, scopeId: string, interactive: boolean): boolean {
    const record = recordFor(owner, scopeId);
    if (!record) return false;
    return interactive;
  },

  async startElementPicker(
    owner: WebContents,
    scopeId: string,
    language: 'zh' | 'en' = 'en'
  ): Promise<ElementPickerResult> {
    const record = recordFor(owner, scopeId);
    if (!record) return { ok: false, error: 'Browser view not found.' };
    if (record.elementPicker) return record.elementPicker.ready;

    const contents = record.view.webContents;
    const token = randomUUID();
    const prefix = ELEMENT_PICKER_SENTINEL + token + ':';
    const onConsole = async (
      details: Electron.Event<Electron.WebContentsConsoleMessageEventParams>,
      ...legacy: [number, string, number, string]
    ) => {
      const message = details.message ?? legacy[1];
      if (record.elementPicker !== picker || !message?.startsWith(prefix)) return;
      let value: unknown;
      try {
        value = JSON.parse(message.slice(prefix.length));
      } catch {
        return;
      }
      const cancelled =
        typeof value === 'object' &&
        value !== null &&
        'cancelled' in value &&
        value.cancelled === true;
      const element = cancelled ? undefined : parsePickedElement(value);
      if (!cancelled && !element) return;

      picker.detach();
      const imageDataUrl = element && (await capturePickedElement(record, element.bounds));
      if (record.elementPicker !== picker) return;
      record.elementPicker = undefined;
      if (element) {
        if (imageDataUrl) element.imageDataUrl = imageDataUrl;
        sendElementPicked(record, { element });
      } else sendElementPicked(record, { cancelled: true });
    };
    const ready = Promise.resolve().then(async () => {
      if (record.elementPicker !== picker) return { ok: true };
      try {
        await runElementPickerScript(
          contents,
          mountElementPicker(token, language, electron.nativeTheme?.shouldUseDarkColors ?? false)
        );
        if (record.elementPicker === picker && !contents.isDestroyed()) contents.focus();
        return { ok: true };
      } catch (error) {
        if (record.elementPicker !== picker) return { ok: true };
        await clearElementPicker(record).catch(() => undefined);
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });
    const picker = { token, ready, detach: () => contents.off('console-message', onConsole) };
    record.elementPicker = picker;
    contents.on('console-message', onConsole);
    return ready;
  },

  async stopElementPicker(owner: WebContents, scopeId: string): Promise<ElementPickerResult> {
    const record = recordFor(owner, scopeId);
    if (!record) return { ok: false, error: 'Browser view not found.' };
    try {
      await clearElementPicker(record);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async captureScreenshot(
    owner: WebContents,
    scopeId: string,
    clip?: BrowserViewBounds
  ): Promise<NativeImage> {
    const record = requireRecord(owner, scopeId);
    // No compositor frame exists for an unshown window. Never substitute a
    // different tab or window when the owning view is not on screen.
    if (record.parent.isVisible?.() === false || record.parent.isMinimized?.()) {
      throw new Error('Show the preview window before capturing a screenshot.');
    }
    const capturedUrl = record.view.webContents.getURL();
    const image = await record.view.webContents.capturePage(clip);
    assertRecordActive(record);
    if (record.view.webContents.getURL() !== capturedUrl) {
      throw new Error('Browser page changed during screenshot capture. Try again.');
    }
    return image;
  },

  async listPageAssets(owner: WebContents, scopeId: string): Promise<BrowserViewPageAssets> {
    const record = requireRecord(owner, scopeId);
    const page = await record.view.webContents.executeJavaScript(`(() => {
      const assets = [];
      const seen = new Set();
      const add = (type, url, label) => {
        if (!url || seen.has(url)) return;
        seen.add(url);
        assets.push({ type, url, ...(label ? { label } : {}) });
      };
      add('document', location.href, document.title || undefined);
      document.querySelectorAll('script[src]').forEach(node => add('script', node.src));
      document.querySelectorAll('link[rel="stylesheet"][href]').forEach(node => add('style', node.href));
      document.querySelectorAll('img').forEach(node => add('image', node.currentSrc || node.src, node.alt || undefined));
      for (const entry of performance.getEntriesByType('resource')) {
        const type = entry.initiatorType === 'script' ? 'script'
          : entry.initiatorType === 'img' || /\\.(png|jpe?g|gif|webp|svg|avif|ico)([?#]|$)/i.test(entry.name) ? 'image'
          : /\\.css([?#]|$)/i.test(entry.name) ? 'style'
          : /\\.(woff2?|ttf|otf|eot)([?#]|$)/i.test(entry.name) ? 'font' : 'other';
        add(type, entry.name);
      }
      return { url: location.href, title: document.title || '', assets };
    })()`);
    assertRecordActive(record);
    return page as BrowserViewPageAssets;
  },

  /** 命中探测：把容器坐标换算成被点击的真实元素（标签/CSS 路径/邻近文本）。 */
  async hitTest(
    owner: WebContents,
    scopeId: string,
    point: { x: number; y: number }
  ): Promise<BrowserViewHit | null> {
    const record = recordFor(owner, scopeId);
    if (!record) return null;
    try {
      const hit = (await record.view.webContents.executeJavaScript(
        String.raw`(() => {
  const element = document.elementFromPoint(${JSON.stringify(point.x)}, ${JSON.stringify(point.y)});
  if (!element) return null;
  const parts = [];
  let node = element;
  for (let depth = 0; node && node.nodeType === 1 && depth < 6; depth += 1) {
    let part = node.tagName.toLowerCase();
    if (node.id) { part += '#' + node.id; parts.unshift(part); break; }
    const parent = node.parentElement;
    if (parent) {
      const siblings = [...parent.children].filter((child) => child.tagName === node.tagName);
      if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
    }
    parts.unshift(part);
    node = parent;
  }
  const text = (element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const stripScripts = (root) => {
    root.querySelectorAll('script').forEach((script) => script.remove());
    root.querySelectorAll('template').forEach((template) => {
      if (template.content) stripScripts(template.content);
    });
  };
  const copyWithoutScripts = (node) => {
    const copy = node.cloneNode(true);
    stripScripts(copy);
    return copy;
  };
  const tagName = element.tagName.toLowerCase();
  const copy = tagName === 'script' ? undefined : copyWithoutScripts(element);
  const outerHTML = copy?.outerHTML.trim().slice(0, ${MAX_HIT_HTML_LENGTH});

  const img = element.closest('img');
  let imageSrc = img?.currentSrc || (img?.getAttribute('src') ? img.src : undefined);
  if (!imageSrc) {
    const background = getComputedStyle(element).backgroundImage;
    const url = /(?:^|,\s*)url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/i.exec(background);
    imageSrc = url && (url[1] ?? url[2] ?? url[3]).trim();
  }
  if (!imageSrc) {
    const svg = element.closest('svg');
    if (svg) {
      const markup = new XMLSerializer().serializeToString(svg === element ? copy : copyWithoutScripts(svg));
      imageSrc = 'data:image/svg+xml,' + encodeURIComponent(markup);
    }
  }
  const { x, y, width, height } = element.getBoundingClientRect();
  return { tagName, selector: parts.join(' > '), text, outerHTML, imageSrc, bounds: { x, y, width, height } };
})()`
      )) as Partial<BrowserViewHit> | null;
      assertRecordActive(record);
      if (!hit || typeof hit.tagName !== 'string' || typeof hit.selector !== 'string') return null;
      const result: BrowserViewHit = {
        tagName: hit.tagName,
        selector: hit.selector,
        text: typeof hit.text === 'string' ? hit.text : '',
      };
      if (typeof hit.outerHTML === 'string') {
        result.outerHTML = hit.outerHTML.trim().slice(0, MAX_HIT_HTML_LENGTH).trimEnd();
      }
      if (typeof hit.imageSrc === 'string' && hit.imageSrc) result.imageSrc = hit.imageSrc;
      if (hit.bounds) {
        const { x, y, width, height } = hit.bounds;
        if ([x, y, width, height].every(Number.isFinite) && width >= 0 && height >= 0) {
          result.bounds = { x, y, width, height };
        }
      }
      return result;
    } catch {
      return null;
    }
  },
};
