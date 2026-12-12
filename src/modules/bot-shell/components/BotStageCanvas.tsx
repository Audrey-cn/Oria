import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import { formatBotUserError } from '../model/botErrorFormatting';
import {
  isValidElement,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  Code2,
  ExternalLink,
  FileImage,
  FileText,
  FolderOpen,
  Globe2,
  LayoutDashboard,
  Table2,
} from 'lucide-react';
import type { Components } from 'react-markdown';
import {
  fileExtensionOf,
  isHttpOrHttpsUrl,
  previewKindForPath,
  type ArtifactQuickLookKind,
} from '../../../shared/lib/artifactPreviewKind';
import { artifactDocumentTitle, richArtifactKind } from '../../../shared/lib/artifactSnippet';
import { resolveArtifactPath } from '../../../shared/lib/localArtifacts';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import { registerPreviewCloseInterceptor } from '../../../shared/lib/previewCloseInterceptors';
import {
  composeUnifiedProposalMarkdown,
  proposalPreviewDocument,
  proposalProceedLabel,
  selectedProposalOption,
  type ProposalDecision,
} from '../../../shared/lib/proposal';
import { useLivePreviewFile } from '../../../shared/lib/useLivePreviewFile';
import { usePreviewFileWatch } from '../../../shared/lib/usePreviewFileWatch';
import {
  loadQuickLookText,
  localizePathAccessError,
  openWithDefaultApp,
} from '../../../shared/ui/ArtifactQuickLook';
import { CardErrorBoundary } from '../../../shared/ui/CardErrorBoundary';
import { PdfPreview } from '../../../shared/ui/PdfPreview';
import {
  composeHtmlPreviewDocument,
  sanitizeSvgPreview,
} from '../../../shared/utils/artifactPreview';
import type { BotLanguage } from '../model/types';
import type { BotStageCanvasTarget } from './BotStageCanvasContext';
import './bot-stage-canvas.css';

import {
  CommentableMarkdown,
  DocumentReviewActions,
  useDocumentComments,
} from '../../../shared/ui/CommentableMarkdown';
import { ProposalOptionPicker, ProposalReviewFooter } from '../../../shared/ui/ProposalReviewBar';
import { InteractiveDataTable } from '../../../shared/ui/InteractiveDataTable';

const MermaidDiagram = lazy(() =>
  import('../../../shared/ui/MermaidDiagram').then((module) => ({ default: module.MermaidDiagram }))
);

/** Reserve the real composer height when multiline input, approvals or a reply pill expand it. */
export function useStageComposerRef(open: boolean) {
  const ref = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const form = ref.current;
    const column = form?.parentElement;
    if (!open || !form || !column) return;
    const measure = () =>
      column.style.setProperty('--bot-composer-height', `${form.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(form);
    return () => {
      observer.disconnect();
      column.style.removeProperty('--bot-composer-height');
    };
  }, [open]);
  return ref;
}

const stageIcons = {
  html: LayoutDashboard,
  markdown: FileText,
  table: Table2,
  image: FileImage,
  url: Globe2,
  pdf: FileText,
  text: FileText,
  code: Code2,
  unsupported: FileText,
};

function stageMarkdownComponents(language: BotLanguage): Components {
  return {
    a: ({ href, children }) => (
      <a
        href={href}
        onClick={(event) => {
          if (href?.startsWith('#')) return;
          event.preventDefault();
          if (href && isHttpOrHttpsUrl(href))
            void window.electronAPI?.openExternalUrl?.(href)?.catch(() => {});
        }}
      >
        {children}
      </a>
    ),
    img: ({ alt }) => <span>{alt}</span>,
    pre: ({ children }) => {
      if (
        isValidElement<{ className?: string; children?: ReactNode }>(children) &&
        children.props.className?.split(/\s+/).includes('language-mermaid')
      ) {
        return (
          <Suspense fallback={<pre>{children}</pre>}>
            <MermaidDiagram chart={String(children.props.children).trimEnd()} language={language} />
          </Suspense>
        );
      }
      return <pre>{children}</pre>;
    },
  };
}

const emptySubscription = () => () => {};

function previewMessage(zh: boolean, loading: boolean) {
  return loading
    ? zh
      ? '正在加载…'
      : 'Loading…'
    : zh
      ? '无法预览此文件。'
      : 'Unable to preview this file.';
}

function fileTitle(path: string) {
  const pathname = isHttpOrHttpsUrl(path) ? new URL(path).pathname : path;
  return pathname.split(/[\\/]/).at(-1) || path;
}

async function readStageImage(path: string, sessionId?: string): Promise<string | null> {
  if (fileExtensionOf(path) === 'svg') {
    const content = await loadQuickLookText(path, sessionId);
    return content == null ? null : sanitizeSvgPreview(content);
  }
  const result = await window.electronAPI?.filesystem?.readFileDataUrl?.(path, sessionId);
  return result?.ok && result.dataUrl?.startsWith('data:image/') ? result.dataUrl : null;
}

function StagePdf({
  path,
  sessionId,
  language,
  liveReloadToken,
}: {
  path: string;
  sessionId?: string;
  language: BotLanguage;
  liveReloadToken: number;
}) {
  const [revision, reload] = useReducer((value: number) => value + 1, 0);
  usePreviewFileWatch(path, reload);
  return (
    <PdfPreview
      key={`${liveReloadToken}:${revision}`}
      path={path}
      sessionId={sessionId}
      language={language}
    />
  );
}

export function botStageComposerPlaceholder(title: string, language: BotLanguage): string {
  return language === 'zh' ? `针对《${title}》继续对话或修改…` : `Continue or refine "${title}"…`;
}

export function BotStageCanvas({
  target,
  language,
  workspace,
  liveReloadToken,
  onClose,
  onTitleChange,
  protectComposerEscape,
  onSendFeedback,
}: {
  target: BotStageCanvasTarget;
  language: BotLanguage;
  workspace?: string | null;
  liveReloadToken: number;
  onClose: () => void;
  onTitleChange: (title: string) => void;
  protectComposerEscape: (event: KeyboardEvent) => boolean;
  onSendFeedback?: (feedback: string) => void | Promise<void>;
}) {
  const zh = language === 'zh';
  const markdownComponents = useMemo(() => stageMarkdownComponents(language), [language]);
  const [selectedOptionId, setSelectedOptionId] = useState(
    target.kind === 'proposal' ? target.selectedOptionId : undefined
  );
  const [source, setSource] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const decisionLock = useRef(false);
  const [error, setError] = useState('');
  const closeButton = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const titleId = useId();

  const proposal = target.kind === 'proposal' ? target.proposal : undefined;
  const controls = target.kind === 'proposal' ? target.controls : undefined;
  const synchronizedOption = useSyncExternalStore(
    controls?.subscribe ?? emptySubscription,
    () => controls?.selectedOptionId
  );
  const unified = proposal ? composeUnifiedProposalMarkdown(proposal) : undefined;
  const document = proposal
    ? proposalPreviewDocument(
        proposal,
        unified ? undefined : (synchronizedOption ?? selectedOptionId)
      )
    : null;
  const documentKey = JSON.stringify([
    target.sessionId,
    target.kind === 'file' ? target.path : (proposal?.id ?? proposal?.title),
    document?.option?.id,
  ]);
  const docComments = useDocumentComments(documentKey);
  const rawPath = target.kind === 'file' ? target.path : document?.path;
  const path =
    target.kind === 'proposal' && rawPath && !isHttpOrHttpsUrl(rawPath)
      ? resolveArtifactPath(rawPath, workspace)
      : rawPath;
  const kind: ArtifactQuickLookKind = document ? document.format : previewKindForPath(path ?? '');
  const richKind = document?.format ?? (path ? richArtifactKind(path) : null);
  const readPath =
    path && document?.inline === undefined && !['pdf', 'url', 'unsupported'].includes(kind)
      ? path
      : null;
  const loaded = useLivePreviewFile(
    readPath,
    target.sessionId,
    kind === 'image' ? readStageImage : loadQuickLookText,
    liveReloadToken
  );
  const content = document?.inline ?? (path ? loaded : document?.fallback);
  const title =
    target.kind === 'proposal'
      ? target.proposal.title
      : ((richKind && content ? artifactDocumentTitle(richKind, content) : undefined) ??
        target.title ??
        fileTitle(target.path));
  const KindIcon = stageIcons[richKind ?? kind];
  const isSvg = kind === 'image' && !!path && fileExtensionOf(path) === 'svg';
  const canToggleSource = target.kind === 'file' && (kind === 'html' || kind === 'markdown');
  const settled = useSyncExternalStore(
    controls?.subscribe ?? emptySubscription,
    () => controls?.resolvedStatus ?? proposal?.status ?? 'pending'
  );
  const decisionDisabled =
    useSyncExternalStore(
      controls?.subscribe ?? emptySubscription,
      () => !controls || controls.disabled
    ) || submitting;
  const options = proposal?.options;
  const selectedOption = proposal
    ? selectedProposalOption(proposal, synchronizedOption ?? selectedOptionId)
    : undefined;

  const isVisible = useContext(BotSurfaceVisibleContext);
  useEffect(() => onTitleChange(title), [title, onTitleChange]);
  useEffect(() => {
    closeButton.current?.focus();
  }, []);
  // The desktop Bot window is itself an Escape layer. The stage takes
  // precedence while open, including when Escape belongs to a focused input.
  useEscapeDismissLayer({
    enabled: isVisible,
    priority: 300,
    onDismiss: onClose,
    shouldDismiss: (event) =>
      !event.defaultPrevented &&
      !event.isComposing &&
      event.keyCode !== 229 &&
      !protectComposerEscape(event),
  });
  useEffect(() => {
    if (!isVisible) return;
    return registerPreviewCloseInterceptor(() => {
      onClose();
      return true;
    });
  }, [isVisible, onClose]);

  useEffect(
    () =>
      window.electronAPI?.onPreviewFrameEscape?.(() => {
        if (frame.current && window.document.activeElement === frame.current) {
          frame.current.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
          );
        }
      }),
    []
  );

  function selectOption(id: string) {
    setSelectedOptionId(id);
    setError('');
    controls?.selectOption(id);
  }

  async function submitDecision(decision: ProposalDecision, comments?: string) {
    if (!controls || decisionDisabled || decisionLock.current || settled !== 'pending') return;
    decisionLock.current = true;
    setSubmitting(true);
    setError('');
    try {
      await controls.submitDecision(decision, comments, selectedOption?.id);
    } finally {
      decisionLock.current = false;
      setSubmitting(false);
    }
  }

  function proceed() {
    void submitDecision('approved').catch((failure: unknown) => {
      setError(formatBotUserError(failure, language));
    });
  }

  async function openFile(action: 'open' | 'reveal') {
    if (!path) return;
    try {
      const result =
        action === 'open'
          ? await openWithDefaultApp(path, language, target.sessionId)
          : await window.electronAPI?.showItemInFolder?.(path, target.sessionId);
      setError(
        result?.ok ? '' : localizePathAccessError(language, result ?? { ok: false }, action)
      );
    } catch (failure) {
      setError(formatBotUserError(failure, language));
    }
  }

  function renderDocument() {
    if (kind === 'url' && path) {
      return (
        <iframe
          ref={frame}
          title={title}
          src={path}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
        />
      );
    }
    if (kind === 'pdf' && path) {
      return (
        <StagePdf
          path={path}
          sessionId={target.sessionId}
          language={language}
          liveReloadToken={liveReloadToken}
        />
      );
    }
    if (kind === 'unsupported')
      return (
        <p role="alert" className="bot-stage-message">
          {previewMessage(zh, false)}
        </p>
      );
    if (content == null) {
      return (
        <p role={content === undefined ? 'status' : 'alert'} className="bot-stage-message">
          {previewMessage(zh, content === undefined)}
        </p>
      );
    }
    if (kind === 'image') {
      return isSvg ? (
        <iframe ref={frame} title={title} sandbox="" srcDoc={content} />
      ) : (
        <img className="bot-stage-image" src={content} alt={title} />
      );
    }
    if (kind === 'html' && !source) {
      return (
        <iframe
          ref={frame}
          title={title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={composeHtmlPreviewDocument(content)}
        />
      );
    }
    if (kind === 'markdown' && !source) {
      return (
        <article className="bot-stage-document bot-markdown">
          <CommentableMarkdown
            documentKey={documentKey}
            language={language}
            comments={docComments}
            content={content}
            components={markdownComponents}
            enabled={proposal ? settled === 'pending' && !!controls : !!onSendFeedback}
          />
        </article>
      );
    }
    if (richKind === 'table') {
      return (
        <InteractiveDataTable
          content={content}
          delimiter={path && fileExtensionOf(path) === 'tsv' ? '\t' : ','}
          language={language}
        />
      );
    }
    return (
      <pre className="bot-stage-document bot-stage-source" dir="ltr">
        <code>{content}</code>
      </pre>
    );
  }

  const openLabel = zh ? '用默认应用打开' : 'Open with default app';
  const revealLabel = zh ? '在文件夹中显示' : 'Show in folder';
  const backLabel = zh ? '返回对话' : 'Back to chat';
  const decisionLabel = {
    approved: zh ? '已批准执行' : 'Proceeded with',
    rejected: zh ? '已退回修改' : 'Changes requested',
    applied: zh ? '已应用' : 'Applied',
    archived: zh ? '已归档' : 'Archived',
  };

  return (
    <section className="bot-stage-canvas" data-bot-stage-canvas aria-labelledby={titleId}>
      <header
        className="bot-stage-header"
        data-bot-stage-header
        data-mac={/Mac/.test(navigator.platform)}
      >
        <button
          ref={closeButton}
          className="bot-stage-back"
          type="button"
          data-bot-stage-close
          aria-label={backLabel}
          onClick={onClose}
        >
          <ArrowLeft size={15} aria-hidden="true" />
          {backLabel}
        </button>
        <div className="bot-stage-pill" data-bot-stage-pill title={title}>
          <KindIcon size={14} aria-hidden="true" />
          <span id={titleId}>{title}</span>
        </div>
        <div className="bot-stage-actions">
          {!proposal && path && (
            <>
              {canToggleSource && (
                <button
                  type="button"
                  aria-pressed={source}
                  onClick={() => setSource((value) => !value)}
                >
                  {source ? (zh ? '渲染' : 'Rendered view') : zh ? '源码' : 'Source'}
                </button>
              )}
              <button
                type="button"
                title={openLabel}
                aria-label={openLabel}
                onClick={() => void openFile('open')}
              >
                <ExternalLink size={15} aria-hidden="true" />
              </button>
              {!isHttpOrHttpsUrl(path) && (
                <button
                  type="button"
                  title={revealLabel}
                  aria-label={revealLabel}
                  onClick={() => void openFile('reveal')}
                >
                  <FolderOpen size={15} aria-hidden="true" />
                </button>
              )}
            </>
          )}
          {!proposal && kind === 'markdown' && (
            <DocumentReviewActions
              language={language}
              path={path ?? title}
              comments={docComments}
              onSend={onSendFeedback}
              primaryClassName="bot-stage-proceed"
            />
          )}
        </div>
      </header>
      {(docComments.error || error) && (
        <p role="alert" className="bot-stage-error">
          {docComments.error ? formatBotUserError(docComments.error, language) : error}
        </p>
      )}
      <div
        className="bot-stage-body scrollbar-auto-hide"
        data-bot-stage-body
        data-stage-proposal={!!proposal}
      >
        <ProposalOptionPicker
          language={language}
          options={options}
          selectedOptionId={selectedOption?.id}
          onSelect={selectOption}
        />
        <CardErrorBoundary language={language} key={path ?? document?.option?.id}>
          {renderDocument()}
        </CardErrorBoundary>
      </div>
      {proposal && (controls || settled !== 'pending') && (
        <ProposalReviewFooter>
          {settled !== 'pending' ? (
            <span className="bot-stage-settled" role="status">
              {decisionLabel[settled]}
            </span>
          ) : (
            <DocumentReviewActions
              language={language}
              path={title}
              comments={docComments}
              onProceed={proceed}
              proceedLabel={
                controls?.confirmLabel ??
                proposalProceedLabel(
                  language,
                  (options?.length ?? 0) > 1 ? selectedOption : undefined,
                  proposal.kind
                )
              }
              onSend={(review) => submitDecision('rejected', review)}
              disabled={decisionDisabled}
            />
          )}
        </ProposalReviewFooter>
      )}
    </section>
  );
}
