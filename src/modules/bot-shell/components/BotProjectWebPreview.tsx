import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { BotGlassModal } from './BotGlassModal';
import { Globe } from 'lucide-react';
import type { BotLanguage } from '../model/types';
import { loadWorkspaceActivityBrowser, type OriaCoreBrowserTabProps } from '../../oria-shell';

// Lazy: the workspace browser host is a heavy chunk and the inbox only needs it
// after an explicit "preview page" click. Keep this overlay tiny.
const OriaCoreBrowserTab = lazy(loadWorkspaceActivityBrowser);

type PreviewState =
  | { phase: 'idle' | 'loading' }
  | { phase: 'open'; tabId: string; target: NonNullable<OriaCoreBrowserTabProps['target']> }
  | { phase: 'error'; message: string };

function isLocalBrowserUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return host === 'localhost' || host === '::1' || host === '[::1]' || host === '127.0.0.1';
}

function previewNotice(
  language: BotLanguage,
  kind: 'hint' | 'unsupported' | 'mismatch' | 'denied' | 'gone'
): string {
  const zh = language === 'zh';
  switch (kind) {
    case 'hint':
      return zh
        ? '在本机打开，加载同一项目的图片和样式。只打开信任的网页。'
        : 'Loads local project images and styles. Only open pages you trust.';
    case 'unsupported':
      return zh
        ? '此环境不支持内置浏览器网页预览，请使用文件预览。'
        : 'This environment has no built-in browser. Use the file preview instead.';
    case 'mismatch':
      return zh
        ? '无法确认本机网页预览地址，请使用文件预览。'
        : 'The local page preview address could not be verified. Use the file preview.';
    case 'denied':
      return zh
        ? '网页预览未通过本机访问校验，请回到原会话重新选择文件。'
        : 'Local page preview failed its access check. Select the file again in the original conversation.';
    case 'gone':
      return zh
        ? '文件不存在或已被移动。请回到原会话重新选择。'
        : 'File is missing or was moved. Locate it in the original conversation.';
  }
}

/**
 * Explicit "preview page" action for HTML project artifacts: resolves the
 * path through the task's own original session, then shows the shared
 * OriaCoreBrowserTab overlay above the glass modal (share tools / screenshots).
 * Expects its parent to render inside a BotGlassModal.
 */
export function BotProjectWebPreview({
  language,
  sessionId,
  path,
  html,
  onScreenshotCopied,
  onClosePreviewToChat,
  onFilePreview,
  children,
}: {
  language: BotLanguage;
  /** Task's original session — never the currently open conversation. */
  sessionId: string;
  /** Already access-classified artifact path (absolute, in-workspace). */
  path: string;
  html: boolean;
  /** Keeps the existing QuickLook file preview as the non-browser route. */
  onFilePreview: () => void;
  onScreenshotCopied?: () => void;
  onClosePreviewToChat?: () => void;
  children: ReactNode;
}) {
  const [state, setState] = useState<PreviewState>({ phase: 'idle' });
  const intent = useRef(0);
  const zh = language === 'zh';
  const scopeId =
    state.phase === 'open' ? 'oria-core-preview:' + sessionId + ':' + state.tabId : null;
  useEffect(
    () => () => {
      intent.current++;
    },
    [sessionId, path]
  );
  useEffect(() => {
    if (!scopeId) return;
    return () => {
      void window.electronAPI?.browserView?.close?.({ scopeId }).catch(() => {});
    };
  }, [scopeId]);

  const openPage = useCallback(async () => {
    const ticket = ++intent.current;
    setState({ phase: 'loading' });
    try {
      const api = window.electronAPI?.oriaCore;
      if (
        !api?.resolvePreviewTarget ||
        !window.electronAPI?.browserView?.open ||
        !window.electronAPI.browserView.setBounds
      ) {
        if (ticket === intent.current)
          setState({ phase: 'error', message: previewNotice(language, 'unsupported') });
        return;
      }
      const resolved = await api.resolvePreviewTarget({
        sessionId,
        target: path,
        preferBrowser: true,
      });
      if (ticket !== intent.current) return;
      if (!resolved || resolved.kind !== 'url' || !isLocalBrowserUrl(resolved.url)) {
        setState({ phase: 'error', message: previewNotice(language, 'mismatch') });
        return;
      }
      setState({ phase: 'open', tabId: 'bot-task-page-' + crypto.randomUUID(), target: resolved });
    } catch (error) {
      if (ticket !== intent.current) return;
      const text = String(error);
      setState({
        phase: 'error',
        message: /missing|moved|not found|ENOENT|不存在|移动/i.test(text)
          ? previewNotice(language, 'gone')
          : previewNotice(language, 'denied'),
      });
    }
  }, [language, path, sessionId]);

  const closePage = useCallback(() => {
    intent.current += 1;
    setState({ phase: 'idle' });
  }, []);

  if (!html) return <>{children}</>;
  if (state.phase === 'open') {
    return (
      <BotGlassModal
        className="bot-project-web-preview"
        title={zh ? '本机网页预览' : 'Local page preview'}
        onClose={closePage}
      >
        <div className="bot-project-web-preview-frame">
          <Suspense fallback={<p>{zh ? '正在加载网页…' : 'Loading page…'}</p>}>
            <OriaCoreBrowserTab
              sessionId={sessionId}
              tabId={state.tabId}
              language={language}
              target={state.target}
              onScreenshotCopied={onScreenshotCopied}
              previewVisible
            />
          </Suspense>
        </div>
        <div className="bot-modal-actions">
          <button type="button" className="bot-modal-button" onClick={closePage}>
            {onClosePreviewToChat
              ? zh
                ? '返回任务结果'
                : 'Back to result'
              : zh
                ? '关闭网页预览'
                : 'Close page preview'}
          </button>
          {onClosePreviewToChat && (
            <button
              type="button"
              className="bot-modal-button bot-modal-button--primary"
              onClick={onClosePreviewToChat}
            >
              {zh ? '关闭预览并回到对话' : 'Close preview and return to chat'}
            </button>
          )}
        </div>
      </BotGlassModal>
    );
  }
  return (
    <div className="bot-project-web-preview-row">
      <button
        type="button"
        className="bot-task-artifact-open bot-project-web-preview-open"
        title={previewNotice(language, 'hint')}
        disabled={state.phase === 'loading'}
        onClick={() => void openPage()}
      >
        <Globe size={14} aria-hidden="true" strokeWidth={1.75} />
        {state.phase === 'loading'
          ? zh
            ? '正在打开网页预览…'
            : 'Opening page preview…'
          : zh
            ? '预览网页'
            : 'Preview page'}
      </button>
      <span className="bot-project-web-preview-note" role="note">
        {previewNotice(language, 'hint')}
      </span>
      {children}
      {state.phase === 'error' && (
        <p className="bot-task-warning" role="alert">
          {state.message}{' '}
          <button type="button" className="bot-task-artifact-open" onClick={onFilePreview}>
            {zh ? '改用文件预览' : 'Use file preview'}
          </button>
        </p>
      )}
    </div>
  );
}
