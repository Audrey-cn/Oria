import { useFocusTrap } from '../hooks/useFocusTrap';
import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import { createPortal } from 'react-dom';
import { ExternalLink, FolderOpen, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { composeHtmlPreviewDocument, sanitizeSvgPreview } from '../utils';
import {
  isHttpOrHttpsUrl,
  previewKindForPath,
  type ArtifactQuickLookKind,
} from '../lib/artifactPreviewKind';
import { CommentableMarkdown, useDocumentComments } from './CommentableMarkdown';
import { PdfPreview } from './PdfPreview';

export interface ArtifactQuickLookTarget {
  path: string;
  sessionId?: string;
  title?: string;
}

interface ArtifactQuickLookProps {
  target: ArtifactQuickLookTarget | null;
  language: 'zh' | 'en';
  onClose: () => void;
  /** Optional: open full right-rail preview without replacing Quick Look semantics. */
  onOpenInSidePanel?: (path: string) => void;
}

const copy = {
  zh: {
    title: '快速预览',
    source: '源码',
    rendered: '渲染',
    openDefault: '用默认应用打开',
    reveal: '在文件夹中显示',
    openSide: '在侧栏打开',
    close: '关闭',
    loading: '加载中…',
    failed: '无法预览此文件。',
    blocked: '该文件不在本会话的工作区或产物中，已拦截',
    missing: '文件不存在或已被移动',
    openFailedPrefix: '无法用默认应用打开：',
    revealFailed: '无法在文件夹中显示。',
    zoomIn: '放大',
    zoomOut: '缩小',
  },
  en: {
    title: 'Quick Look',
    source: 'Source',
    rendered: 'Rendered',
    openDefault: 'Open with default app',
    reveal: 'Show in folder',
    openSide: 'Open in side panel',
    close: 'Close',
    loading: 'Loading…',
    failed: 'Unable to preview this file.',
    blocked: 'Path is outside the session workspace or products.',
    missing: 'File is missing or was moved.',
    openFailedPrefix: 'Could not open with the default app: ',
    revealFailed: 'Could not reveal in folder.',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
  },
} as const;

export type PathAccessResult = {
  ok: boolean;
  code?: string;
  error?: string;
};

/** Map main-process path-access codes to localized UX copy (zh primary). */
export function localizePathAccessError(
  language: 'zh' | 'en',
  result: PathAccessResult,
  kind: 'open' | 'reveal' | 'preview' = 'open'
): string {
  const t = copy[language];
  if (result.code === 'missing') return t.missing;
  if (result.code === 'outside-workspace') return t.blocked;
  if (kind === 'preview') return t.failed;
  if (kind === 'reveal') return result.error || t.revealFailed;
  if (result.code === 'open-failed') {
    return `${t.openFailedPrefix}${result.error || (language === 'zh' ? '未知错误' : 'unknown error')}`;
  }
  return (
    result.error ||
    (language === 'zh' ? '无法用默认应用打开此文件。' : 'Could not open with the default app.')
  );
}

/**
 * Lightweight in-app Quick Look overlay (UX-4).
 * Does not navigate the right rail or mark the whole pane selected.
 */
export function ArtifactQuickLook({
  target,
  language,
  onClose,
  onOpenInSidePanel,
}: ArtifactQuickLookProps) {
  const t = copy[language];
  const kind = target ? previewKindForPath(target.path) : null;
  const visible = Boolean(target && kind && kind !== 'unsupported');
  const dialogRef = useFocusTrap<HTMLDivElement>(visible);
  useBrowserViewOcclusion(visible);

  useEffect(() => {
    if (!target) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  if (!target || !kind || kind === 'unsupported') return null;

  // Portal to document.body so the overlay is never clipped by the chat column
  // or covered by the right Outputs / progress dock stacking context (Mac acceptance).
  return createPortal(
    <div
      data-artifact-quick-look
      data-quick-look-kind={kind}
      className="fixed inset-0 z-top-layer flex items-center justify-center bg-black/45 p-6"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t.title}
        ref={dialogRef}
        data-artifact-quick-look-dialog
        className="flex max-h-[min(860px,90vh)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-500">
              {t.title}
            </div>
            <div className="truncate text-sm font-medium text-text-100">
              {target.title || target.path.replaceAll('\\', '/').split('/').at(-1) || target.path}
            </div>
          </div>
          <QuickLookActions
            path={target.path}
            sessionId={target.sessionId}
            kind={kind}
            language={language}
            onOpenInSidePanel={onOpenInSidePanel}
            onClose={onClose}
          />
          <button
            type="button"
            data-quick-look-close
            aria-label={t.close}
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100"
          >
            <X size={16} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-hidden">
          <QuickLookBody target={target} kind={kind} language={language} />
        </div>
      </div>
    </div>,
    document.body
  );
}

function QuickLookActions({
  path,
  sessionId,
  kind,
  language,
  onOpenInSidePanel,
  onClose,
}: {
  path: string;
  sessionId?: string;
  kind: ArtifactQuickLookKind;
  language: 'zh' | 'en';
  onOpenInSidePanel?: (path: string) => void;
  onClose: () => void;
}) {
  const t = copy[language];
  const [actionError, setActionError] = useState<string | null>(null);
  const openDefault = useCallback(() => {
    void (async () => {
      const result = await openWithDefaultApp(path, language === 'zh' ? 'zh' : 'en', sessionId);
      if (!result.ok) {
        setActionError(localizePathAccessError(language, result, 'open'));
      } else {
        setActionError(null);
      }
    })();
  }, [path, language, sessionId]);
  const reveal = useCallback(() => {
    if (isHttpOrHttpsUrl(path)) return;
    void (async () => {
      try {
        const result = await window.electronAPI?.showItemInFolder?.(path, sessionId);
        if (
          result &&
          typeof result === 'object' &&
          'ok' in result &&
          !(result as { ok: boolean }).ok
        ) {
          setActionError(localizePathAccessError(language, result as PathAccessResult, 'reveal'));
        } else {
          setActionError(null);
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [path, sessionId, language]);

  return (
    <div className="relative flex shrink-0 flex-wrap items-center gap-1.5">
      {actionError ? (
        <div
          role="alert"
          data-quick-look-action-error
          className="absolute right-0 top-full z-10 mt-1 max-w-xs rounded-md border border-danger/40 bg-surface px-2 py-1 text-[11px] text-danger shadow-sm"
        >
          {actionError}
        </div>
      ) : null}
      <button
        type="button"
        data-quick-look-open-default
        onClick={openDefault}
        className="inline-flex items-center gap-1.5 rounded-md border border-border-subtle bg-control px-2.5 py-1.5 text-xs text-text-200 hover:bg-control-hover"
      >
        <ExternalLink size={12} />
        {t.openDefault}
      </button>
      {!isHttpOrHttpsUrl(path) ? (
        <button
          type="button"
          data-quick-look-reveal
          onClick={reveal}
          className="inline-flex items-center gap-1.5 rounded-md border border-border-subtle bg-control px-2.5 py-1.5 text-xs text-text-200 hover:bg-control-hover"
        >
          <FolderOpen size={12} />
          {t.reveal}
        </button>
      ) : null}
      {onOpenInSidePanel && kind !== 'url' ? (
        <button
          type="button"
          data-quick-look-side-panel
          onClick={() => {
            onOpenInSidePanel(path);
            onClose();
          }}
          className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-text-400 hover:bg-control-hover hover:text-text-200"
        >
          {t.openSide}
        </button>
      ) : null}
    </div>
  );
}

function QuickLookBody({
  target,
  kind,
  language,
}: {
  target: ArtifactQuickLookTarget;
  kind: ArtifactQuickLookKind;
  language: 'zh' | 'en';
}) {
  if (kind === 'url') {
    return (
      <iframe
        title={target.title || target.path}
        data-quick-look-url-frame
        src={target.path}
        // No same-origin; scripts allowed for interactive HTML pages opened as URL.
        sandbox="allow-scripts allow-forms allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        className="h-[min(640px,70vh)] w-full border-0 bg-white"
      />
    );
  }
  if (kind === 'pdf') {
    return <PdfPreview path={target.path} sessionId={target.sessionId} language={language} />;
  }
  if (kind === 'image') {
    return <ImageQuickLook path={target.path} sessionId={target.sessionId} language={language} />;
  }
  if (kind === 'html') {
    return <HtmlQuickLook path={target.path} sessionId={target.sessionId} language={language} />;
  }
  return (
    <TextQuickLook
      key={JSON.stringify([target.sessionId, target.path])}
      path={target.path}
      sessionId={target.sessionId}
      language={language}
      markdown={kind === 'markdown'}
    />
  );
}

function ImageQuickLook({
  path,
  sessionId,
  language,
}: {
  path: string;
  sessionId?: string;
  language: 'zh' | 'en';
}) {
  const t = copy[language];
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [error, setError] = useState(false);
  const isSvg = /\.svg(?:[?#]|$)/i.test(path);

  useEffect(() => {
    let cancelled = false;
    setDataUrl(null);
    setError(false);
    if (isSvg) {
      // SVG: session-scoped text load + sanitize (same allowlist as HTML Quick Look).
      void loadQuickLookText(path, sessionId)
        .then((content) => {
          if (cancelled) return;
          if (content == null) {
            setError(true);
            return;
          }
          const sanitized = sanitizeSvgPreview(content);
          if (!sanitized) {
            setError(true);
            return;
          }
          setDataUrl(`svg:${sanitized}`);
        })
        .catch(() => {
          if (!cancelled) setError(true);
        });
      return () => {
        cancelled = true;
      };
    }
    const readImage = window.electronAPI?.filesystem?.readFileDataUrl;
    if (!readImage) {
      setError(true);
      return;
    }
    void readImage(path, sessionId)
      .then((result) => {
        if (cancelled) return;
        if (result?.ok && result.dataUrl) setDataUrl(result.dataUrl);
        else setError(true);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [path, sessionId, isSvg]);

  if (error) {
    return (
      <div className="flex h-64 items-center justify-center text-xs text-text-500">{t.failed}</div>
    );
  }
  if (!dataUrl) {
    return (
      <div className="flex h-64 items-center justify-center text-xs text-text-500">{t.loading}</div>
    );
  }
  if (dataUrl.startsWith('svg:')) {
    return (
      <iframe
        title={path}
        data-quick-look-svg
        sandbox=""
        srcDoc={dataUrl.slice(4)}
        className="h-[min(640px,70vh)] w-full border-0 bg-white"
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-end gap-1 border-b border-border-subtle px-3 py-1.5">
        <button
          type="button"
          aria-label={t.zoomOut}
          onClick={() => setScale((value) => Math.max(0.25, Number((value - 0.25).toFixed(2))))}
          className="rounded p-1 text-text-400 hover:bg-control-hover"
        >
          <ZoomOut size={14} />
        </button>
        <button
          type="button"
          aria-label={t.zoomIn}
          onClick={() => setScale((value) => Math.min(4, Number((value + 0.25).toFixed(2))))}
          className="rounded p-1 text-text-400 hover:bg-control-hover"
        >
          <ZoomIn size={14} />
        </button>
      </div>
      <div
        data-quick-look-image-pane
        className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4"
      >
        <img
          data-quick-look-image
          src={dataUrl}
          alt={path}
          style={{ transform: `scale(${scale})`, transformOrigin: 'center center' }}
          className="max-h-full max-w-full object-contain transition-transform"
        />
      </div>
    </div>
  );
}

export async function loadQuickLookText(
  path: string,
  sessionId?: string,
  onResolvedPath?: (path: string) => void
): Promise<string | null> {
  const resolve = window.electronAPI?.oriaCore?.resolvePreviewTarget;
  const readFile = window.electronAPI?.filesystem?.readFile;
  const readFileDataUrl = window.electronAPI?.filesystem?.readFileDataUrl;
  if (resolve && sessionId) {
    try {
      const resolved = await resolve({ sessionId, target: path });
      if (
        resolved?.kind === 'file' &&
        resolved.previewKind === 'text' &&
        typeof resolved.content === 'string'
      ) {
        if (resolved.path) onResolvedPath?.(resolved.path);
        return resolved.content;
      }
    } catch {
      // Managed scratch outputs may still be available through the session binary reader.
    }
  }
  if (readFile && !sessionId) {
    try {
      const result = await readFile(path);
      if (typeof result === 'string') return result;
      if (
        result &&
        typeof result === 'object' &&
        result.success &&
        typeof result.content === 'string'
      ) {
        return result.content;
      }
    } catch {
      return null;
    }
  }
  // Projectless sessions: resolvePreviewTarget is intentionally null, and the
  // active filesystem workspace may be unbound — use the session-scoped binary
  // reader (Oria Core cwd allowlist) and decode UTF-8 text for Quick Look.
  if (readFileDataUrl && sessionId) {
    const envelope = await readFileDataUrl(path, sessionId);
    if (envelope?.ok && typeof envelope.dataUrl === 'string') {
      const comma = envelope.dataUrl.indexOf(',');
      if (comma >= 0) {
        const meta = envelope.dataUrl.slice(0, comma);
        const payload = envelope.dataUrl.slice(comma + 1);
        try {
          if (/;base64/i.test(meta)) {
            return new TextDecoder().decode(Uint8Array.from(atob(payload), (c) => c.charCodeAt(0)));
          }
          return decodeURIComponent(payload);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function HtmlQuickLook({
  path,
  sessionId,
  language,
}: {
  path: string;
  sessionId?: string;
  language: 'zh' | 'en';
}) {
  const t = copy[language];
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setContent(null);
    setError(false);
    // Prefer Oria Core preview resolve (workspace allowlist) when session is known.
    void (async () => {
      try {
        const text = await loadQuickLookText(path, sessionId);
        if (cancelled) return;
        if (text != null) {
          setContent(text);
          return;
        }
        setError(true);
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, sessionId]);

  const srcDoc = useMemo(
    () => (content != null ? composeHtmlPreviewDocument(content) : null),
    [content]
  );

  if (error) {
    return (
      <div className="flex h-64 items-center justify-center text-xs text-text-500">{t.failed}</div>
    );
  }
  if (!srcDoc) {
    return (
      <div className="flex h-64 items-center justify-center text-xs text-text-500">{t.loading}</div>
    );
  }
  return (
    <iframe
      title={path}
      data-quick-look-html
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      className="h-[min(640px,70vh)] w-full border-0 bg-white"
    />
  );
}

function TextQuickLook({
  path,
  sessionId,
  language,
  markdown,
}: {
  path: string;
  sessionId?: string;
  language: 'zh' | 'en';
  markdown: boolean;
}) {
  const t = copy[language];
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setContent(null);
    setError(false);
    void (async () => {
      try {
        const text = await loadQuickLookText(path, sessionId);
        if (cancelled) return;
        if (text != null) {
          setContent(text);
          return;
        }
        setError(true);
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, sessionId]);

  if (error) {
    return (
      <div className="flex h-64 items-center justify-center text-xs text-text-500">{t.failed}</div>
    );
  }
  if (content == null) {
    return (
      <div className="flex h-64 items-center justify-center text-xs text-text-500">{t.loading}</div>
    );
  }
  if (markdown) return <MarkdownQuickLook content={content} language={language} />;
  return (
    <pre
      data-quick-look-text
      data-quick-look-markdown="false"
      className="h-[min(640px,70vh)] overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-[12px] leading-5 text-text-200"
    >
      {content}
    </pre>
  );
}

// Opening a local document must not fetch tracking pixels or navigate the app.
const quickLookComponents = {
  img: ({ alt }: { alt?: string }) => <span>{alt}</span>,
  a: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
};
function MarkdownQuickLook({ content, language }: { content: string; language: 'zh' | 'en' }) {
  const [source, setSource] = useState(false);
  const comments = useDocumentComments('quick-look');
  const t = copy[language];
  return (
    <div
      data-quick-look-text
      data-quick-look-markdown="true"
      className="flex h-[min(640px,70vh)] max-h-full flex-col"
    >
      <div className="flex shrink-0 gap-1 px-4 pt-2">
        {[false, true].map((raw) => (
          <button
            key={String(raw)}
            type="button"
            aria-pressed={source === raw}
            onClick={() => setSource(raw)}
            className="rounded-md px-2 py-1 text-xs text-text-400 hover:bg-control-hover aria-pressed:bg-control-active aria-pressed:text-text-100"
          >
            {raw ? t.source : t.rendered}
          </button>
        ))}
      </div>
      {source ? (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-5 text-text-200">
          {content}
        </pre>
      ) : (
        <article className="min-h-0 flex-1 space-y-3 overflow-auto px-5 py-4 text-[14.5px] leading-7 text-text-200 [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6 [&_pre]:overflow-x-auto [&_th]:border [&_td]:border [&_td]:p-1 [&_th]:p-1">
          <CommentableMarkdown
            enabled={false}
            language={language}
            comments={comments}
            documentKey="quick-look"
            content={content}
            components={quickLookComponents}
          />
        </article>
      )}
    </div>
  );
}

/** Open path/URL with the OS default handler (web → browser). */
export async function openWithDefaultApp(
  pathOrUrl: string,
  language: 'zh' | 'en' = 'en',
  sessionId?: string
): Promise<{ ok: boolean; code?: string; error?: string }> {
  if (isHttpOrHttpsUrl(pathOrUrl)) {
    const result = await window.electronAPI?.openExternalUrl?.(pathOrUrl);
    if (result && typeof result === 'object' && 'ok' in result) {
      const envelope = result as PathAccessResult;
      if (!envelope.ok) {
        return { ...envelope, error: localizePathAccessError(language, envelope, 'open') };
      }
      return envelope;
    }
    return { ok: Boolean(result) };
  }
  const result = await window.electronAPI?.openFilePath?.(pathOrUrl, sessionId);
  if (!result) {
    return {
      ok: false,
      error: language === 'zh' ? '无法用默认应用打开此文件。' : 'openFilePath unavailable',
    };
  }
  const envelope = result as PathAccessResult;
  if (!envelope.ok) {
    return { ...envelope, error: localizePathAccessError(language, envelope, 'open') };
  }
  return envelope;
}
