import { Laptop, Monitor, Smartphone, Tablet } from 'lucide-react';
import type { AppSettings } from '../../../../types';
import type {
  BrowserAnnotationRect,
  BrowserAnnotationTarget,
  BrowserAsset,
  BrowserEvidenceItem,
  BrowserPlaywrightEventKind,
  BrowserPlaywrightEventStatus,
  ViewportPreset,
} from './PreviewTab.types';

export const viewportPresets: ViewportPreset[] = [
  { id: 'responsive', label: '自适应', size: '', width: 0, height: 0, icon: Monitor },
  { id: 'desktop', label: 'Desktop', size: '1280 x 800', width: 1280, height: 800, icon: Laptop },
  { id: 'tablet', label: 'Tablet', size: '820 x 1180', width: 820, height: 1180, icon: Tablet },
  { id: 'mobile', label: 'Mobile', size: '390 x 844', width: 390, height: 844, icon: Smartphone },
];

export const copy = {
  zh: {
    annotation: '注释',
    annotationActive: '标注中',
    browse: '浏览',
    comment: '评论',
    fixedViewport: '固定视口',
    fitWidth: '按宽度适配',
    annotationBody: '记录当前页面看到的问题、预期行为或需要让 Agent 关注的区域。',
    annotationSaveHint: '⌘ Enter 保存',
    annotationCancel: '取消',
    annotationPick: '点击页面位置',
    annotationPickDesc: '先点选需要标记的区域，再写下这条注释。',
    annotationPlaceholder: '例如：这个按钮点击后应打开运行进度，但现在没有反馈。',
    assets: '页面资源',
    assetsCaptured: '已读取页面资源',
    capabilities: '能力',
    capabilityLoading: '正在检测浏览器能力',
    capabilityUnavailable: '浏览器能力不可用',
    contextAdded: '已加入',
    addToChat: '加入对话',
    sendToChat: '发送到会话',
    browserActions: '页面操作',
    browserOptions: '浏览器选项',
    back: '后退',
    browserPane: '内置浏览器',
    browserDesc: '打开本地页面或文档，把截图、注释和页面线索直接带回当前对话。',
    capture: '截图',
    captureReady: '截图已保存',
    closePreview: '关闭标签',
    copied: '已复制',
    copyScreenshot: '复制截图',
    saveImage: '保存图片',
    saveImageSaved: '图片已保存',
    saveImageCanceled: '已取消保存',
    saveImageFailed: '图片保存失败',
    copyContext: '复制上下文',
    copyUrl: '复制地址',
    clearComments: '清除注释',
    emptyEvidence: '截图和注释会保留在这里。',
    evidence: '浏览器证据',
    forward: '前进',
    go: '打开',
    inputPlaceholder: '输入地址，如 localhost:4189',
    loading: '正在加载页面...',
    menu: '浏览器工具',
    openExternal: '在外部打开',
    pinTab: '固定标签',
    ready: '已就绪',
    reload: '刷新',
    saveAnnotation: '保存注释',
    sendContext: '加入对话',
    startHint: '可以从 localhost、http(s) 地址或文件预览开始。',
    tools: '工具',
    detectedUrls: '对话中检测到的地址',
    noUrlDetected: '在对话中未检测到地址',
    startGuide: '选择下方地址快速开始浏览',
    enterHint: '输入地址后按 Enter 打开',
    viewport: '视口',
    visibility: '展开面板',
    localEvents: '本地事件',
    newWebpage: '新建网页',
    openIn: '打开方式',
    products: 'Products',
    productsDesc: '页面产物与资源',
    hideDeviceToolbar: '隐藏设备工具栏',
    showDeviceToolbar: '显示设备工具栏',
    hideFloatingComposer: '隐藏编辑器',
    showFloatingComposer: '显示编辑器',
    view: '视图',
    zoom: '缩放',
    marker: '标记',
    nearbyText: '附近文本',
    nodePosition: '节点位置',
    targetPath: '目标路径',
    targetSelector: '目标选择器',
    addedToChat: '已添加到对话',
    screenshotSent: '截图已发送到对话',
    screenshotCopied: '截图已复制',
    assetsListed: '已列出资源',
    browserShown: '浏览器窗口已打开',
    commentsCleared: '注释已清除',
    browserConsole: '浏览器控制台',
    noConsoleMessages: '暂无控制台消息',
    screenshotUnavailable: '截图功能不可用',
    screenshotFailed: '截图失败',
    assetsUnavailable: '页面资源读取功能不可用',
  },
  en: {
    annotation: 'Annotate',
    annotationActive: 'Annotating',
    browse: 'Browse',
    comment: 'Comment',
    fixedViewport: 'Fixed viewport',
    fitWidth: 'Fit width',
    annotationBody: 'Record what you see, expected behavior, or the area the agent should inspect.',
    annotationSaveHint: '⌘ Enter to save',
    annotationCancel: 'Cancel',
    annotationPick: 'Click a page position',
    annotationPickDesc: 'Choose the target area first, then write the note.',
    annotationPlaceholder:
      'Example: This button should open run progress, but there is no feedback.',
    assets: 'Page assets',
    assetsCaptured: 'Page assets captured',
    capabilities: 'Capabilities',
    capabilityLoading: 'Checking browser capabilities',
    capabilityUnavailable: 'Browser capabilities unavailable',
    contextAdded: 'Added',
    addToChat: 'Add to chat',
    sendToChat: 'Send to chat',
    browserActions: 'Page actions',
    browserOptions: 'Browser options',
    back: 'Back',
    browserPane: 'In-app browser',
    browserDesc:
      'Open local pages or docs, then send screenshots, notes, and page clues into the current chat.',
    capture: 'Screenshot',
    captureReady: 'Screenshot saved',
    closePreview: 'Close tab',
    copied: 'Copied',
    copyScreenshot: 'Copy screenshot',
    saveImage: 'Save image',
    saveImageSaved: 'Image saved',
    saveImageCanceled: 'Save canceled',
    saveImageFailed: 'Saving the image failed.',
    copyContext: 'Copy context',
    copyUrl: 'Copy URL',
    clearComments: 'Clear comments',
    emptyEvidence: 'Screenshots and notes stay here.',
    evidence: 'Browser evidence',
    forward: 'Forward',
    go: 'Open',
    inputPlaceholder: 'Enter address, e.g. localhost:4189',
    loading: 'Loading page...',
    menu: 'Browser tools',
    openExternal: 'Open externally',
    pinTab: 'Pin tab',
    ready: 'Ready',
    reload: 'Reload',
    saveAnnotation: 'Save note',
    sendContext: 'Add to chat',
    startHint: 'Start with localhost, http(s), or file previews.',
    tools: 'Tools',
    detectedUrls: 'Detected URLs in conversation',
    noUrlDetected: 'No URLs detected in the conversation',
    startGuide: 'Select an address below to start browsing',
    enterHint: 'Enter an address and press Enter to open',
    viewport: 'Viewport',
    visibility: 'Expand panel',
    localEvents: 'Local events',
    newWebpage: 'New webpage',
    openIn: 'Open in',
    products: 'Products',
    productsDesc: 'Page assets and outputs',
    hideDeviceToolbar: 'Hide device toolbar',
    showDeviceToolbar: 'Show device toolbar',
    hideFloatingComposer: 'Hide composer',
    showFloatingComposer: 'Show composer',
    view: 'View',
    zoom: 'Zoom',
    marker: 'Marker',
    nearbyText: 'Nearby text',
    nodePosition: 'Node position',
    targetPath: 'Target path',
    targetSelector: 'Target selector',
    addedToChat: 'Added to chat',
    screenshotSent: 'Screenshot sent to chat',
    screenshotCopied: 'Screenshot copied',
    assetsListed: 'Assets listed',
    browserShown: 'Browser window shown',
    commentsCleared: 'Comments cleared',
    browserConsole: 'Browser Console',
    noConsoleMessages: 'No console messages yet',
    screenshotUnavailable: 'Screenshot capability is unavailable.',
    screenshotFailed: 'Screenshot failed.',
    assetsUnavailable: 'Page asset capability is unavailable.',
  },
};

export function normalizeUrl(rawValue: string) {
  const value = rawValue.trim();
  if (!value) return '';
  if (/^(https?|file):\/\//i.test(value)) return value;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/|$)/i.test(value)) {
    return `http://${value}`;
  }
  if (/^[\w.-]+:\d+(?:\/|$)/.test(value)) return `http://${value}`;
  return `https://${value}`;
}

export function titleFromUrl(url: string, fallback: string) {
  try {
    const parsed = new URL(url);
    const host = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    return (
      `${host}${parsed.pathname === '/' ? '' : parsed.pathname}`.replace(/\/$/, '') || fallback
    );
  } catch {
    return url.replace(/^https?:\/\//, '').replace(/\/$/, '') || fallback;
  }
}

export function makeId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function compactText(value?: string | null, limit = 140) {
  const text = value?.replace(/\s+/g, ' ').trim() ?? '';
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}...`;
}

export function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export function semanticTargetElement(element: Element) {
  return (
    element.closest(
      'button,a,input,textarea,select,summary,[role="button"],[role="link"],[aria-label],[data-testid]'
    ) ?? element
  );
}

export function rectForElement(
  element: Element,
  viewportRect: DOMRect
): BrowserAnnotationRect | undefined {
  const bounds = element.getBoundingClientRect();
  if (
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    viewportRect.width <= 0 ||
    viewportRect.height <= 0
  )
    return undefined;

  const left = Math.max(0, bounds.left - viewportRect.left);
  const top = Math.max(0, bounds.top - viewportRect.top);
  const right = Math.min(viewportRect.width, bounds.right - viewportRect.left);
  const bottom = Math.min(viewportRect.height, bounds.bottom - viewportRect.top);
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  if (width < 2 || height < 2) return undefined;

  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(width),
    height: Math.round(height),
    percentX: (left / viewportRect.width) * 100,
    percentY: (top / viewportRect.height) * 100,
    percentWidth: (width / viewportRect.width) * 100,
    percentHeight: (height / viewportRect.height) * 100,
  };
}

export function rectForPoint(
  x: number,
  y: number,
  viewportRect: DOMRect
): BrowserAnnotationRect | undefined {
  if (viewportRect.width <= 0 || viewportRect.height <= 0) return undefined;
  const width = Math.min(56, Math.max(32, viewportRect.width * 0.08));
  const height = Math.min(40, Math.max(28, viewportRect.height * 0.06));
  const left = clamp(x - width / 2, 0, Math.max(0, viewportRect.width - width));
  const top = clamp(y - height / 2, 0, Math.max(0, viewportRect.height - height));
  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(width),
    height: Math.round(height),
    percentX: (left / viewportRect.width) * 100,
    percentY: (top / viewportRect.height) * 100,
    percentWidth: (width / viewportRect.width) * 100,
    percentHeight: (height / viewportRect.height) * 100,
  };
}

export function cssIdentifier(value: string) {
  if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
}

export function selectorForElement(element: Element) {
  const testId = element.getAttribute('data-testid');
  if (testId) return `[data-testid="${testId.replace(/"/g, '\\"')}"]`;
  const ariaLabel = element.getAttribute('aria-label');
  if (ariaLabel)
    return `${element.tagName.toLowerCase()}[aria-label="${ariaLabel.replace(/"/g, '\\"')}"]`;
  if (element.id) return `#${cssIdentifier(element.id)}`;

  const parts: string[] = [];
  let current: Element | null = element;
  while (current && current !== current.ownerDocument.body && parts.length < 4) {
    const tag = current.tagName.toLowerCase();
    const className = [...current.classList]
      .slice(0, 2)
      .map((name) => `.${cssIdentifier(name)}`)
      .join('');
    let part = `${tag}${className}`;
    const parent = current.parentElement;
    if (parent) {
      const siblings = [...parent.children].filter((item) => item.tagName === current?.tagName);
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
    }
    parts.unshift(part);
    current = current.parentElement;
  }
  return parts.join(' > ');
}

export function pathForElement(element: Element) {
  const parts: string[] = [];
  let current: Element | null = element;
  while (current && current !== current.ownerDocument.body && parts.length < 5) {
    parts.unshift(current.tagName.toLowerCase());
    current = current.parentElement;
  }
  return parts.join(' > ');
}

export function iframeDocument(iframe: HTMLIFrameElement | null) {
  try {
    return iframe?.contentDocument ?? iframe?.contentWindow?.document ?? null;
  } catch {
    return null;
  }
}

export function resolveAnnotationTarget(
  iframe: HTMLIFrameElement | null,
  x: number,
  y: number,
  rect: DOMRect
): BrowserAnnotationTarget {
  const percentX = rect.width > 0 ? Math.max(0, Math.min(100, (x / rect.width) * 100)) : 0;
  const percentY = rect.height > 0 ? Math.max(0, Math.min(100, (y / rect.height) * 100)) : 0;
  const doc = iframeDocument(iframe);
  const rawElement = doc?.elementFromPoint(x, y);
  if (!rawElement) {
    return {
      x: Math.round(x),
      y: Math.round(y),
      percentX,
      percentY,
      rect: rectForPoint(x, y, rect),
      tagName: 'point',
    };
  }
  const element = semanticTargetElement(rawElement);
  return {
    x: Math.round(x),
    y: Math.round(y),
    percentX,
    percentY,
    rect: rectForElement(element, rect),
    selector: selectorForElement(element),
    path: pathForElement(element),
    text: compactText(element.textContent),
    tagName: element.tagName.toLowerCase(),
  };
}

export function collectFrameAssets(
  iframe: HTMLIFrameElement | null,
  pageUrl: string
): BrowserAsset[] {
  const doc = iframeDocument(iframe);
  if (!doc) return [];
  const resolveUrl = (value: string | null) => {
    if (!value) return '';
    try {
      return new URL(value, pageUrl).toString();
    } catch {
      return value;
    }
  };
  const assets: BrowserAsset[] = [
    { type: 'document', url: pageUrl, label: doc.title || 'document' },
  ];
  doc.querySelectorAll('script[src]').forEach((node) => {
    const url = resolveUrl(node.getAttribute('src'));
    if (url) assets.push({ type: 'script', url, label: 'script' });
  });
  doc.querySelectorAll('link[rel~="stylesheet"][href]').forEach((node) => {
    const url = resolveUrl(node.getAttribute('href'));
    if (url) assets.push({ type: 'style', url, label: 'stylesheet' });
  });
  doc.querySelectorAll('img[src]').forEach((node) => {
    const url = resolveUrl(node.getAttribute('src'));
    if (url) assets.push({ type: 'image', url, label: node.getAttribute('alt') || 'image' });
  });
  return assets.slice(0, 80);
}

export function evidenceText(item: BrowserEvidenceItem, language: AppSettings['language']) {
  const kind =
    item.kind === 'screenshot'
      ? language === 'zh'
        ? '\u622a\u56fe'
        : 'Screenshot'
      : item.kind === 'assets'
        ? language === 'zh'
          ? '\u9875\u9762\u8d44\u6e90'
          : 'Page assets'
        : language === 'zh'
          ? '\u6ce8\u91ca'
          : 'Annotation';
  const lines = [
    `[${copy[language === 'zh' ? 'zh' : 'en'].evidence}: ${kind}] ${item.title}`,
    `URL: ${item.url}`,
    `Viewport: ${item.viewportLabel}`,
    `Captured: ${item.createdAt}`,
  ];
  if (item.assetCount !== undefined) lines.push(`Assets: ${item.assetCount}`);
  if (item.imagePath) lines.push(`Screenshot file: ${item.imagePath}`);
  if (item.target) {
    lines.push(`Node position: (${item.target.x}, ${item.target.y})`);
    if (item.target.rect)
      lines.push(
        `Target bounds: (${item.target.rect.x}, ${item.target.rect.y}, ${item.target.rect.width} x ${item.target.rect.height})`
      );
    if (item.target.tagName) lines.push(`Target tag: ${item.target.tagName}`);
    if (item.target.selector) lines.push(`Target selector: ${item.target.selector}`);
    if (item.target.path) lines.push(`Target path: ${item.target.path}`);
    if (item.target.text) lines.push(`Nearby text: ${item.target.text}`);
  }
  if (item.note) lines.push(`Note: ${item.note}`);
  return lines.join('\n');
}

export function playwrightEventLabel(
  kind: BrowserPlaywrightEventKind,
  language: AppSettings['language']
) {
  const labels = {
    zh: {
      goto: '打开',
      reload: '刷新',
      viewport: '视口',
      screenshot: '截图',
      annotation: '注释',
      assets: '资源',
      element: '元素',
      visibility: '面板',
    },
    en: {
      goto: 'Open',
      reload: 'Reload',
      viewport: 'Viewport',
      screenshot: 'Screenshot',
      annotation: 'Annotation',
      assets: 'Assets',
      element: 'Element',
      visibility: 'Panel',
    },
  } as const;
  return labels[language === 'zh' ? 'zh' : 'en'][kind];
}

export function playwrightStatusDotClass(status: BrowserPlaywrightEventStatus) {
  if (status === 'canceled') return 'bg-text-500';
  if (status === 'running') return 'bg-warning animate-pulse ring-1 ring-warning/20';
  if (status === 'error') return 'bg-danger ring-1 ring-danger/20';
  return 'bg-success ring-1 ring-success/20';
}

export function eventTimeLabel(value: string) {
  return value.slice(11, 19);
}

export function browserRuntimeSourceLabel(source?: BrowserRuntimeSource) {
  if (!source) return '';
  return (
    {
      'browser-mock': 'mock',
      'desktop-shell': 'shell',
      'desktop-window': 'window',
      'renderer-preview': 'preview',
      unavailable: 'off',
    } satisfies Record<BrowserRuntimeSource, string>
  )[source];
}

export function browserErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return fallback;
}
