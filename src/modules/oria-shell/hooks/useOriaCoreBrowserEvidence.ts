import { useEffect, useMemo, useRef } from 'react';
import { copyText } from '../../../shared/utils';
import {
  copyScreenshotImage,
  copyScreenshotImageErrorsEn,
  copyScreenshotImageErrorsZh,
} from '../../../shared/utils/copyScreenshotImage';
import type {
  BrowserEvidenceItem,
  BrowserPlaywrightEventKind,
  BrowserPlaywrightEventStatus,
  BrowserVisualEffect,
  ViewportPreset,
} from '../../../widgets/detail-panel';
import {
  browserErrorMessage,
  evidenceText,
  makeId,
  playwrightEventLabel,
  titleFromUrl,
} from '../../../widgets/detail-panel';

interface UseOriaCoreBrowserEvidenceOptions {
  language: 'zh' | 'en';
  activeUrl: string;
  activeTitle: string;
  scopeId?: string;
  viewport: ViewportPreset;
  setStatus: (v: string) => void;
  recordPlaywrightEvent: (
    kind: BrowserPlaywrightEventKind,
    detail?: string,
    status?: BrowserPlaywrightEventStatus,
    extra?: Partial<{ source: BrowserRuntimeSource; url: string }>
  ) => string;
  completePlaywrightEvent: (
    id: string,
    status: BrowserPlaywrightEventStatus,
    detail?: string,
    extra?: Partial<{ source: BrowserRuntimeSource }>
  ) => void;
  showBrowserEffect: (effect: Omit<BrowserVisualEffect, 'id'>, duration?: number) => void;
  onBrowserEvidence?: (summary: string, attachmentPaths?: string[], thumbnailUrl?: string) => void;
  onScreenshotCopied?: () => void;
  onEvidenceItem?: (item: BrowserEvidenceItem) => void;
}

export const copy = {
  zh: {
    capture: '截图',
    captureReady: '截图已保存',
    copied: '已复制',
    copyScreenshot: '复制截图',
    saveImageSaved: '图片已保存',
    saveImageCanceled: '已取消保存',
    saveImageFailed: '图片保存失败',
    saveImageMissing: '这次截图没有图片数据可保存，请重试截图。',
    saveImageUnavailable: '图片保存功能不可用',
    copyContext: '复制上下文',
    copyUrl: '复制地址',
    contextAdded: '已加入',
    sendContext: '加入对话',
    assets: '页面资源',
    assetsCaptured: '已读取页面资源',
    visibility: '展开面板',
    screenshotUnavailable: '截图功能不可用',
    screenshotFailed: '截图失败',
    copyFailed: '复制失败',
    copyScreenshotImageFailed: '未能复制图片，请检查剪贴板权限。',
    assetsFailed: '页面资源读取失败',
    visibilityFailed: '浏览器可见性控制失败',
    assetsUnavailable: '页面资源读取功能不可用',
    urlSent: '地址已发送',
    urlCopied: '地址已复制',
  },
  en: {
    capture: 'Screenshot',
    captureReady: 'Screenshot saved',
    copied: 'Copied',
    copyScreenshot: 'Copy screenshot',
    saveImageSaved: 'Image saved',
    saveImageCanceled: 'Save canceled',
    saveImageFailed: 'Saving the image failed.',
    saveImageMissing: 'This screenshot has no image data to save. Take a new screenshot and retry.',
    saveImageUnavailable: 'Image saving is unavailable.',
    copyContext: 'Copy context',
    copyUrl: 'Copy URL',
    contextAdded: 'Added',
    sendContext: 'Add to chat',
    assets: 'Page assets',
    assetsCaptured: 'Page assets captured',
    visibility: 'Expand panel',
    screenshotUnavailable: 'Screenshot capability is unavailable.',
    screenshotFailed: 'Screenshot failed.',
    copyFailed: 'Clipboard copy failed.',
    copyScreenshotImageFailed: 'Copying the screenshot image failed.',
    assetsFailed: 'Page asset capture failed.',
    visibilityFailed: 'Visibility control failed.',
    assetsUnavailable: 'Page asset capability is unavailable.',
    urlSent: 'URL sent',
    urlCopied: 'URL copied',
  },
} as const;

function tCopy(language: 'zh' | 'en') {
  return copy[language === 'zh' ? 'zh' : 'en'];
}

export function sendBrowserEvidence(
  item: BrowserEvidenceItem,
  language: 'zh' | 'en',
  onBrowserEvidence?: (summary: string, attachmentPaths?: string[], thumbnailUrl?: string) => void
) {
  const summary = evidenceText(item, language);
  if (!summary) return false;
  onBrowserEvidence?.(summary, item.imagePath ? [item.imagePath] : undefined, item.imageDataUrl);
  return true;
}

function isEvidenceSource(source: unknown): source is Exclude<BrowserRuntimeSource, 'unavailable'> {
  return (
    typeof source === 'string' &&
    ['desktop-window', 'desktop-shell', 'browser-mock', 'renderer-preview'].includes(source)
  );
}

function isPageMetadata(value: { url?: unknown; title?: unknown }): boolean {
  return (
    typeof value.url === 'string' &&
    value.url.trim().length > 0 &&
    (value.title === undefined || typeof value.title === 'string')
  );
}

function isPageAsset(asset: unknown): boolean {
  if (!asset || typeof asset !== 'object') return false;
  const value = asset as { type?: unknown; url?: unknown; label?: unknown };
  return (
    typeof value.type === 'string' &&
    ['document', 'script', 'style', 'image', 'font', 'other'].includes(value.type) &&
    typeof value.url === 'string' &&
    value.url.trim().length > 0 &&
    (value.label === undefined || typeof value.label === 'string')
  );
}

export function useOriaCoreBrowserEvidence({
  language,
  activeUrl,
  activeTitle,
  scopeId,
  viewport,
  setStatus,
  recordPlaywrightEvent,
  completePlaywrightEvent,
  showBrowserEffect,
  onBrowserEvidence,
  onScreenshotCopied,
  onEvidenceItem,
}: UseOriaCoreBrowserEvidenceOptions) {
  const t = tCopy(language);
  const lifetime = useMemo(() => ({ active: true, scopeId, activeUrl }), [scopeId, activeUrl]);
  const currentLifetimeRef = useRef(lifetime);
  currentLifetimeRef.current = lifetime;
  useEffect(() => {
    lifetime.active = true;
    return () => {
      lifetime.active = false;
    };
  }, [lifetime]);
  const isCurrent = () => lifetime.active && currentLifetimeRef.current === lifetime;

  const viewportId = viewport.id === 'responsive' ? 'desktop' : viewport.id;

  const copyOrThrow = async (text: string) => {
    if (!(await copyText(text))) throw new Error(t.copyFailed);
  };

  const captureScreenshot = async (transient = false) => {
    const captureFn = window.electronAPI?.browser?.captureScreenshot;
    if (!captureFn) throw new Error(t.screenshotUnavailable);
    const result = await captureFn({
      ...(transient && scopeId ? { purpose: 'export' as const } : {}),
      url: activeUrl,
      title: activeTitle,
      ...(scopeId !== undefined ? { scopeId } : {}),
      viewport: {
        id: viewportId as 'desktop' | 'tablet' | 'mobile',
        width: viewport.width,
        height: viewport.height,
      },
    });
    if (
      !result ||
      result.ok !== true ||
      !isEvidenceSource(result.source) ||
      !isPageMetadata(result) ||
      typeof result.capturedAt !== 'string' ||
      !Number.isFinite(Date.parse(result.capturedAt))
    ) {
      throw new Error(result?.error || t.screenshotFailed);
    }
    const hasImageData =
      typeof result.imageDataUrl === 'string' &&
      /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(result.imageDataUrl);
    const hasImagePath = typeof result.imagePath === 'string' && result.imagePath.trim().length > 0;
    if (
      (!hasImageData && !hasImagePath) ||
      (result.imageDataUrl !== undefined && !hasImageData) ||
      (result.imagePath !== undefined && !hasImagePath)
    ) {
      throw new Error(t.screenshotFailed);
    }
    return result;
  };

  const screenshotItem = (
    result: Awaited<ReturnType<typeof captureScreenshot>>
  ): BrowserEvidenceItem => ({
    id: makeId('browser-shot'),
    kind: 'screenshot',
    title: result.title || activeTitle,
    url: result.url || activeUrl,
    viewportLabel: `${viewport.label} ${viewport.size}`,
    createdAt: result.capturedAt || new Date().toISOString(),
    imageDataUrl: result.imageDataUrl,
    imagePath: result.imagePath,
    source: result.source,
  });

  const handleCapture = async () => {
    if (!isCurrent() || !activeUrl) return;
    const eventId = recordPlaywrightEvent('screenshot', activeTitle, 'running', {
      url: activeUrl,
    });
    showBrowserEffect({ kind: 'flash', label: playwrightEventLabel('screenshot', language) }, 900);
    try {
      const item = screenshotItem(await captureScreenshot());
      if (!isCurrent()) return;
      onEvidenceItem?.(item);
      completePlaywrightEvent(
        eventId,
        'complete',
        item.imagePath ? titleFromUrl(item.imagePath, item.title) : item.title,
        { source: item.source as BrowserRuntimeSource }
      );
      handleSendContext(item);
    } catch (error) {
      if (!isCurrent()) return;
      const message = browserErrorMessage(error, t.screenshotFailed);
      completePlaywrightEvent(eventId, 'error', message, { source: 'unavailable' });
      setStatus(message);
    }
  };

  const handleCopyScreenshot = async () => {
    if (!isCurrent() || !activeUrl) return;
    const eventId = recordPlaywrightEvent('screenshot', activeTitle, 'running', {
      url: activeUrl,
    });
    showBrowserEffect({ kind: 'flash', label: playwrightEventLabel('screenshot', language) }, 900);
    try {
      const item = screenshotItem(await captureScreenshot(true));
      if (!isCurrent()) return;
      await copyScreenshotImage(
        item.imageDataUrl ?? '',
        language === 'zh' ? copyScreenshotImageErrorsZh : copyScreenshotImageErrorsEn,
        isCurrent
      );
      if (!isCurrent()) return;
      onScreenshotCopied?.();
      setStatus(
        language === 'zh'
          ? '截图已复制，可粘贴到聊天中。'
          : 'Screenshot copied. Paste it into a chat.'
      );
      onEvidenceItem?.(item);
      completePlaywrightEvent(eventId, 'complete', item.title, {
        source: item.source as BrowserRuntimeSource,
      });
    } catch (error) {
      if (!isCurrent()) return;
      const message = browserErrorMessage(error, t.copyScreenshotImageFailed);
      completePlaywrightEvent(eventId, 'error', message, { source: 'unavailable' });
      setStatus(message);
    }
  };

  const handleSaveImage = async () => {
    if (!isCurrent() || !activeUrl) return;
    const eventId = recordPlaywrightEvent('screenshot', activeTitle, 'running', {
      url: activeUrl,
    });
    showBrowserEffect({ kind: 'flash', label: playwrightEventLabel('screenshot', language) }, 900);
    try {
      const item = screenshotItem(await captureScreenshot(true));
      if (!isCurrent()) return;
      // The screenshot may only carry a local reference — saving needs the
      // real image bytes, so fail with a hint instead of claiming success.
      const dataUrl = item.imageDataUrl?.trim();
      if (!dataUrl) throw new Error(t.saveImageMissing);
      const savePng = window.electronAPI?.savePngDataUrl;
      if (!savePng) throw new Error(t.saveImageUnavailable);
      const result = await savePng(dataUrl, item.title || activeTitle);
      if (!isCurrent()) return;
      if (result && result.ok === true && result.saved === true) {
        setStatus(t.saveImageSaved);
        onEvidenceItem?.(item);
        completePlaywrightEvent(eventId, 'complete', item.title, {
          source: item.source as BrowserRuntimeSource,
        });
        return;
      }
      if (result && result.ok === true && result.saved === false) {
        // User canceled the dialog: nothing was written and nothing succeeded.
        setStatus(t.saveImageCanceled);
        completePlaywrightEvent(eventId, 'canceled', t.saveImageCanceled, {
          source: item.source as BrowserRuntimeSource,
        });
        return;
      }
      throw new Error(
        result?.ok === false && typeof result.error === 'string' ? result.error : t.saveImageFailed
      );
    } catch (error) {
      if (!isCurrent()) return;
      const message = browserErrorMessage(error, t.saveImageFailed);
      completePlaywrightEvent(eventId, 'error', message, { source: 'unavailable' });
      setStatus(message);
    }
  };

  const handleSendUrl = () => {
    if (!isCurrent() || !activeUrl) return;
    const summary = `[URL] ${activeTitle || activeUrl}\n${activeUrl}`;
    onBrowserEvidence?.(summary);
    setStatus(t.urlSent);
  };

  const handleCopyUrl = async () => {
    if (!isCurrent() || !activeUrl) return;
    try {
      await copyOrThrow(activeUrl);
      if (!isCurrent()) return;
      setStatus(t.urlCopied);
    } catch (error) {
      if (!isCurrent()) return;
      setStatus(browserErrorMessage(error, t.copyFailed));
    }
  };

  const handleAssets = async () => {
    if (!isCurrent() || !activeUrl) return;
    const eventId = recordPlaywrightEvent('assets', activeTitle, 'running', {
      url: activeUrl,
    });
    try {
      const listPageAssets = window.electronAPI?.browser?.listPageAssets;
      if (!listPageAssets) {
        const message = t.assetsUnavailable;
        completePlaywrightEvent(eventId, 'error', message, { source: 'unavailable' });
        setStatus(message);
        return;
      }
      const result = await listPageAssets({
        url: activeUrl,
        title: activeTitle,
        ...(scopeId !== undefined ? { scopeId } : {}),
      });
      if (!isCurrent()) return;
      if (
        !result ||
        result.ok !== true ||
        !isEvidenceSource(result.source) ||
        !isPageMetadata(result) ||
        (result.message !== undefined && typeof result.message !== 'string') ||
        !Array.isArray(result.assets) ||
        !result.assets.every(isPageAsset)
      ) {
        throw new Error(result?.error || t.assetsFailed);
      }
      const item: BrowserEvidenceItem = {
        id: makeId('browser-assets'),
        kind: 'assets',
        title: result.title || activeTitle,
        url: result.url || activeUrl,
        note: result?.message,
        viewportLabel: `${viewport.label} ${viewport.size}`,
        createdAt: new Date().toISOString(),
        assetCount: result?.assets.length ?? 0,
        source: result?.source ?? 'renderer-preview',
      };
      onEvidenceItem?.(item);
      completePlaywrightEvent(eventId, 'complete', `${item.assetCount ?? 0}`, {
        source: item.source as BrowserRuntimeSource,
      });
      const summary = evidenceText(item, language);
      if (summary) {
        onBrowserEvidence?.(summary);
      }
      setStatus(t.assetsCaptured);
    } catch (error) {
      if (!isCurrent()) return;
      const message = browserErrorMessage(error, t.assetsFailed);
      completePlaywrightEvent(eventId, 'error', message, { source: 'unavailable' });
      setStatus(message);
    }
  };

  const handleVisibility = async () => {
    if (!isCurrent()) return;
    const eventId = recordPlaywrightEvent('visibility', activeUrl, 'running', { url: activeUrl });
    try {
      const setVisibility = window.electronAPI?.browser?.setVisibility;
      if (!setVisibility) {
        const message =
          language === 'zh'
            ? '浏览器可见性控制功能不可用'
            : 'Visibility capability is unavailable.';
        completePlaywrightEvent(eventId, 'error', message, { source: 'unavailable' });
        setStatus(message);
        return;
      }
      const result = await setVisibility(true);
      if (!isCurrent()) return;
      if (
        !result ||
        result.ok !== true ||
        result.visible !== true ||
        !isEvidenceSource(result.source)
      ) {
        throw new Error(
          browserErrorMessage(
            (result as { error?: unknown } | undefined)?.error,
            t.visibilityFailed
          )
        );
      }
      completePlaywrightEvent(eventId, 'complete', undefined, {
        source: result?.source as BrowserRuntimeSource | undefined,
      });
      setStatus(t.visibility);
    } catch (error) {
      if (!isCurrent()) return;
      const message = browserErrorMessage(error, t.visibilityFailed);
      completePlaywrightEvent(eventId, 'error', message, { source: 'unavailable' });
      setStatus(message);
    }
  };

  const handleSendContext = (item?: BrowserEvidenceItem) => {
    if (!isCurrent()) return;
    const summary = item
      ? evidenceText(item, language)
      : `[Browser context] ${activeTitle || activeUrl}\nURL: ${activeUrl}\nViewport: ${viewport.label} ${viewport.size}`;
    if (!summary) return;
    if (item) {
      sendBrowserEvidence(item, language, onBrowserEvidence);
    } else {
      onBrowserEvidence?.(summary);
    }
    setStatus(t.contextAdded);
  };

  const handleCopyContext = async (item?: BrowserEvidenceItem) => {
    if (!isCurrent()) return;
    const summary = item
      ? evidenceText(item, language)
      : `[Browser context] ${activeTitle || activeUrl}\nURL: ${activeUrl}\nViewport: ${viewport.label} ${viewport.size}`;
    if (!summary) return;
    try {
      await copyOrThrow(summary);
      if (!isCurrent()) return;
      setStatus(t.copied);
    } catch (error) {
      if (!isCurrent()) return;
      setStatus(browserErrorMessage(error, t.copyFailed));
    }
  };

  return {
    handleCapture,
    handleCopyScreenshot,
    handleSaveImage,
    handleSendUrl,
    handleCopyUrl,
    handleAssets,
    handleVisibility,
    handleSendContext,
    handleCopyContext,
  };
}
