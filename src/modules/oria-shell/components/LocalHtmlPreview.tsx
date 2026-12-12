import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import { Code, Eye, Globe, RefreshCw } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { OriaCorePreviewConsoleEntry } from '../hooks/useOriaCorePreviewConsole';
import { ORIA_CORE_PREVIEW_CONSOLE_LIMIT } from '../hooks/useOriaCorePreviewConsole';
import { usePreviewFileWatch } from '../hooks/usePreviewFileWatch';
import type { OriaCoreResolvedPreviewTarget } from '../model/desktop-workspace-state';
import {
  composeOriaCoreLocalHtmlDocument,
  ORIA_CORE_LOCAL_HTML_CONSOLE_MESSAGE,
} from '../model/local-html-preview';
import { ConsoleErrorAction } from './ConsoleErrorAction';
import { PreviewConsole } from './PreviewConsole';
import { ProposalReviewFooter } from '../../../shared/ui/ProposalReviewBar';
import { documentReviewPrimaryClass } from '../../../shared/ui/CommentableMarkdown';
import type { OriaCoreProposalReview } from '../model/oriaCoreProposalPreview';
import { ProposalOptionPicker, useOriaCoreProposalDecision } from './ProposalReviewActions';
import { FilePreview } from './FilePreview';

export interface LocalHtmlPreviewProps {
  language: 'zh' | 'en';
  /** Only pass the file target returned by the main process's authorized resolver. */
  target: Extract<OriaCoreResolvedPreviewTarget, { kind: 'file' }>;
  proposalReview?: OriaCoreProposalReview;
  sessionId?: string | null;
  workspaceRoot?: string;
  workspaceAvailable?: boolean;
  onOpenPreview?(target: string): void;
  onOpenInBrowser?: () => void;
  onReload?(options?: { silent: boolean }): void | Promise<void>;
  onSendToAI?(summary: string): void;
}

export function LocalHtmlPreview({
  language,
  target,
  proposalReview,
  sessionId,
  workspaceRoot,
  workspaceAvailable,
  onOpenPreview,
  onOpenInBrowser,
  onReload,
  onSendToAI,
}: LocalHtmlPreviewProps) {
  const documentKey = JSON.stringify([sessionId, target.path]);
  const decision = useOriaCoreProposalDecision(proposalReview, documentKey);
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered');
  const [reloadRevision, setReloadRevision] = useState(0);
  const [isReloading, setIsReloading] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const manualReloadPending = useRef(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  // A new document or owner must never accept messages queued by its predecessor.
  const channel = useMemo(
    () => crypto.randomUUID(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionId, target.path, target.content, reloadRevision]
  );
  const document = useMemo(
    () => composeOriaCoreLocalHtmlDocument(target.content, channel),
    [target.content, channel]
  );
  const [buffer, setBuffer] = useState<{ channel: string; entries: OriaCorePreviewConsoleEntry[] }>(
    {
      channel,
      entries: [],
    }
  );
  const entries = buffer.channel === channel ? buffer.entries : [];
  const nextId = useRef(0);
  usePreviewFileWatch(onReload ? target.path : null, () => {
    // A background refresh could supersede the manual preview request.
    if (!manualReloadPending.current) void onReload?.({ silent: true });
  });

  async function reloadManually() {
    if (!onReload || manualReloadPending.current) return;
    manualReloadPending.current = true;
    setIsReloading(true);
    setReloadError(null);
    setReloadRevision((revision) => revision + 1);
    try {
      await onReload({ silent: false });
    } catch (error) {
      setReloadError(
        error instanceof Error
          ? error.message
          : language === 'zh'
            ? '无法刷新预览。'
            : 'Could not reload the preview.'
      );
    } finally {
      manualReloadPending.current = false;
      setIsReloading(false);
    }
  }

  useLayoutEffect(() => {
    const receive = (event: MessageEvent) => {
      // srcdoc has an opaque origin. Neither a matching tag nor channel alone
      // grants access: the sender must be this exact current iframe window.
      if (
        !frameRef.current?.contentWindow ||
        event.source !== frameRef.current.contentWindow ||
        event.origin !== 'null'
      )
        return;
      const value: unknown = event.data;
      if (!value || typeof value !== 'object') return;
      const data = value as Record<string, unknown>;
      if (
        data.type !== ORIA_CORE_LOCAL_HTML_CONSOLE_MESSAGE ||
        data.channel !== channel ||
        typeof data.message !== 'string' ||
        !data.message.trim()
      )
        return;
      const entry: OriaCorePreviewConsoleEntry = {
        id: nextId.current++,
        level: 3,
        message: data.message.slice(0, 4000),
        sourceId: target.path,
        line:
          typeof data.line === 'number' && Number.isFinite(data.line)
            ? Math.max(0, Math.floor(data.line))
            : 0,
      };
      setBuffer((previous) => ({
        channel,
        entries: [...(previous.channel === channel ? previous.entries : []), entry].slice(
          -ORIA_CORE_PREVIEW_CONSOLE_LIMIT
        ),
      }));
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [channel, target.path]);

  const clear = () => setBuffer({ channel, entries: [] });
  return (
    <div
      data-oria-core-local-html-preview
      className="flex h-full min-h-0 flex-col bg-[var(--oria-surface-canvas)]"
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border-subtle bg-panel px-2">
        <span title={target.path} className="min-w-0 flex-1 truncate text-[11px] text-text-400">
          {target.label}
        </span>
        {(['rendered', 'source'] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
            className={`flex h-7 items-center gap-1 rounded px-2 text-[11px] ${mode === value ? 'bg-control text-text-100' : 'text-text-400 hover:bg-control-hover'}`}
          >
            {value === 'rendered' ? <Eye size={12} /> : <Code size={12} />}
            {value === 'rendered'
              ? language === 'zh'
                ? '渲染'
                : 'Rendered'
              : language === 'zh'
                ? '源码'
                : 'Source'}
          </button>
        ))}
        {onOpenInBrowser && workspaceAvailable !== false && !proposalReview ? (
          <button
            type="button"
            data-oria-core-local-html-open-browser
            onClick={onOpenInBrowser}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 text-[11px] text-text-400 hover:bg-control-hover hover:text-text-100 focus-visible:outline-accent"
          >
            <Globe size={12} aria-hidden="true" />
            {language === 'zh' ? '用项目预览' : 'Open project preview'}
          </button>
        ) : null}
        {onReload && !proposalReview ? (
          <button
            type="button"
            onClick={() => void reloadManually()}
            disabled={isReloading}
            aria-label={language === 'zh' ? '刷新预览' : 'Reload preview'}
            title={language === 'zh' ? '刷新预览' : 'Reload preview'}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-400 hover:bg-control-hover"
          >
            <RefreshCw size={12} />
          </button>
        ) : null}
      </div>
      <ProposalOptionPicker language={language} review={proposalReview} />
      {isReloading && (
        <div role="status" className="shrink-0 px-3 py-1 text-xs text-text-400">
          {language === 'zh' ? '正在刷新预览…' : 'Reloading preview…'}
        </div>
      )}
      {reloadError && (
        <div
          role="alert"
          className="shrink-0 px-3 py-1 text-xs text-danger [overflow-wrap:anywhere]"
        >
          {formatOriaCoreComposerError(reloadError, language)}
        </div>
      )}
      {decision.error && (
        <div
          role="alert"
          className="shrink-0 px-3 py-1 text-xs text-danger [overflow-wrap:anywhere]"
        >
          {formatOriaCoreComposerError(decision.error, language)}
        </div>
      )}
      {target.truncated ? (
        <div role="status" className="shrink-0 px-3 py-1 text-xs text-warning">
          {language === 'zh'
            ? '预览内容已截断；显示安全读取的部分。'
            : 'Preview truncated; showing the portion read safely.'}
        </div>
      ) : null}
      {!proposalReview && mode === 'rendered' && (
        <p
          className="m-0 shrink-0 border-b border-border-subtle px-3 py-1 text-xs text-text-400"
          data-local-html-preview-hint
        >
          {workspaceAvailable !== false && onOpenInBrowser
            ? language === 'zh'
              ? '有些图片和样式需要用项目预览。页面仅在本机打开。'
              : 'Some images and styles need the local project preview. Only this computer can open it.'
            : language === 'zh'
              ? '当前只预览这个文件。请回到原项目重新选择文件，再查看关联的图片和样式。'
              : 'Only this file is available. Reopen it from the original project to see linked images and styles.'}
        </p>
      )}
      {/* Keep the live page mounted while inspecting source so interaction state survives. */}
      <iframe
        key={channel}
        ref={frameRef}
        title={target.label}
        sandbox="allow-scripts"
        srcDoc={document}
        hidden={mode !== 'rendered'}
        className="min-h-0 w-full flex-1 border-0 bg-control"
      />
      {mode === 'source' ? (
        <div
          data-testid="oria-core-local-html-source"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <FilePreview
            language={language}
            target={target}
            sessionId={sessionId ?? undefined}
            workspaceRoot={workspaceRoot}
            workspaceAvailable={workspaceAvailable}
            onReload={onReload}
            onOpenPreview={onOpenPreview}
            onOpenInProjectPreview={onOpenInBrowser}
            sourceOnly
            watchFile={false}
          />
        </div>
      ) : null}
      <PreviewConsole
        language={language}
        entries={entries}
        onClear={clear}
        action={
          <ConsoleErrorAction
            language={language}
            entries={entries}
            target={`file:///${target.path.replace(/\\/g, '/').replace(/^\/+/, '')}`}
            source={target.content}
            onSendToAI={onSendToAI}
          />
        }
      />
      {decision.active && (
        <ProposalReviewFooter>
          <button
            type="button"
            className={documentReviewPrimaryClass}
            disabled={decision.disabled}
            onClick={decision.proceed}
          >
            {decision.proceedLabel(language)}
          </button>
        </ProposalReviewFooter>
      )}
    </div>
  );
}
