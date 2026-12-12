import { X } from 'lucide-react';
import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import { lazy, Suspense, useEffect, isValidElement, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import type { Components } from 'react-markdown';
import {
  composeUnifiedProposalMarkdown,
  proposalPreviewDocument,
  proposalProceedLabel,
  selectedProposalOption,
  type Proposal,
} from '../lib/proposal';
import { composeHtmlPreviewDocument } from '../utils/artifactPreview';
import {
  CommentableMarkdown,
  DocumentReviewActions,
  useDocumentComments,
} from './CommentableMarkdown';
import { ProposalOptionPicker } from './ProposalReviewBar';
import './proposal-card.css';

const MermaidDiagram = lazy(() =>
  import('./MermaidDiagram').then((module) => ({ default: module.MermaidDiagram }))
);

export interface ProposalPreviewModalProps {
  proposal: Proposal;
  language?: 'zh' | 'en';
  sessionId?: string;
  selectedOptionId?: string;
  onSelectOption: (id: string) => void;
  onClose: () => void;
  onProceed: () => void;
  confirmLabel?: string;
  onRequestChanges?: (review: string, optionId?: string) => Promise<void>;
  disabled?: boolean;
  busy?: boolean;
  error?: string | null;
}

async function loadArtifact(path: string, sessionId?: string): Promise<string> {
  const api = window.electronAPI;
  let error = '';
  if (api?.oriaCore?.resolvePreviewTarget && sessionId) {
    try {
      const result = await api.oriaCore.resolvePreviewTarget({ sessionId, target: path });
      if (
        result?.kind === 'file' &&
        result.previewKind === 'text' &&
        typeof result.content === 'string'
      )
        return result.content;
    } catch (failure) {
      error = String(failure);
    }
  }
  if (api?.filesystem?.readFile) {
    try {
      const result = await api.filesystem.readFile(path);
      if (result.success && typeof result.content === 'string') return result.content;
      error = result.error ?? error;
    } catch (failure) {
      error = String(failure);
    }
  }
  if (api?.filesystem?.readFileDataUrl && sessionId) {
    try {
      const result = await api.filesystem.readFileDataUrl(path, sessionId);
      if (result.ok && result.dataUrl) {
        const comma = result.dataUrl.indexOf(',');
        if (comma >= 0)
          return /;base64/i.test(result.dataUrl.slice(0, comma))
            ? new TextDecoder().decode(
                Uint8Array.from(atob(result.dataUrl.slice(comma + 1)), (char) => char.charCodeAt(0))
              )
            : decodeURIComponent(result.dataUrl.slice(comma + 1));
      }
    } catch (failure) {
      error = String(failure);
    }
  }
  throw new Error(error || 'No text preview is available for this file.');
}

export function ProposalPreviewModal({
  proposal,
  language = 'zh',
  sessionId,
  selectedOptionId,
  onSelectOption,
  onClose,
  onProceed,
  confirmLabel,
  onRequestChanges,
  disabled,
  busy = false,
  error,
}: ProposalPreviewModalProps) {
  useBrowserViewOcclusion(true);
  const zh = language === 'zh';
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const unified = composeUnifiedProposalMarkdown(proposal);
  const {
    option: selected,
    format,
    path,
    inline,
    fallback,
  } = proposalPreviewDocument(proposal, unified ? undefined : selectedOptionId);
  const decisionOption = selectedProposalOption(proposal, selectedOptionId);
  const multiple = (proposal.options?.length ?? 0) > 1;
  const sourceKey = JSON.stringify([selected?.id, path, inline]);
  const comments = useDocumentComments(sourceKey);
  const markdownComponents = useMemo<Components>(
    () => ({
      a: ({ href, children }) => (
        <a
          href={href}
          onClick={(event) => {
            event.preventDefault();
            if (href && /^https?:\/\//i.test(href))
              void window.electronAPI?.openExternalUrl?.(href);
          }}
        >
          {children}
        </a>
      ),
      pre: ({ children }) =>
        isValidElement<{ className?: string; children?: ReactNode }>(children) &&
        children.props.className?.split(/\s+/).includes('language-mermaid') ? (
          <Suspense fallback={<pre>{children}</pre>}>
            <MermaidDiagram chart={String(children.props.children).trimEnd()} language={language} />
          </Suspense>
        ) : (
          <pre>{children}</pre>
        ),
    }),
    [language]
  );
  const [loaded, setLoaded] = useState<{ key: string; content?: string; error?: string }>({
    key: '',
  });
  const content = inline ?? (loaded.key === sourceKey ? loaded.content : undefined);
  const loadError = loaded.key === sourceKey ? loaded.error : undefined;
  const reviewError = error || comments.error;
  const actionsDisabled = disabled || busy;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-document-comment-editor]')
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        close.current();
      }
      if (event.key !== 'Tab' || !panel.current) return;
      const elements = Array.from(
        panel.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]),input[type="radio"]:checked,textarea:not([disabled]),a[href],iframe,[tabindex="0"]'
        )
      );
      const index = elements.indexOf(document.activeElement as HTMLElement);
      if (!elements.length) {
        event.preventDefault();
        panel.current.focus();
      } else if (event.shiftKey && index <= 0) {
        event.preventDefault();
        elements.at(-1)?.focus();
      } else if (!event.shiftKey && (index < 0 || index === elements.length - 1)) {
        event.preventDefault();
        elements[0].focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    if (inline !== undefined || !path) return;
    let active = true;
    void loadArtifact(path, sessionId).then(
      (text) => {
        if (active) setLoaded({ key: sourceKey, content: text });
      },
      (failure: unknown) => {
        if (active)
          setLoaded({
            key: sourceKey,
            error: failure instanceof Error ? failure.message : String(failure),
          });
      }
    );
    return () => {
      active = false;
    };
  }, [inline, path, sessionId, sourceKey]);

  return createPortal(
    <div
      className="ncc-proposal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="ncc-proposal-modal"
      >
        <header>
          <div>
            <h2 id={titleId}>{proposal.title}</h2>
            {!unified && proposal.summary && <p>{proposal.summary}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label={zh ? '关闭预览' : 'Close preview'}>
            <X aria-hidden="true" size={16} strokeWidth={1.5} />
          </button>
        </header>
        <div className="ncc-proposal-preview-body">
          <ProposalOptionPicker
            language={language}
            options={proposal.options}
            selectedOptionId={decisionOption?.id}
            onSelect={onSelectOption}
          />
          {selected?.summary && <p>{selected.summary}</p>}
          {path && <div className="ncc-proposal-path">{path}</div>}
          {loadError ? (
            <p role="alert">
              {zh ? '无法加载预览：' : 'Could not load preview: '}
              {loadError}
            </p>
          ) : content === undefined && path ? (
            <p role="status">{zh ? '正在加载…' : 'Loading…'}</p>
          ) : format === 'html' ? (
            <iframe
              title={`${proposal.title} preview`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              srcDoc={composeHtmlPreviewDocument(content ?? '')}
            />
          ) : (
            <div className="ncc-proposal-markdown">
              <CommentableMarkdown
                language={language}
                documentKey={sourceKey}
                content={content ?? fallback}
                comments={comments}
                enabled={!!onRequestChanges && !actionsDisabled}
                components={markdownComponents}
              />
            </div>
          )}
          <footer aria-busy={busy}>
            {reviewError && (
              <p role="alert" className="mr-auto min-w-0 break-words text-sm text-danger">
                {reviewError}
              </p>
            )}
            <button type="button" onClick={onClose}>
              {zh ? '关闭' : 'Close'}
            </button>
            {comments.items.length > 0 && onRequestChanges ? (
              <DocumentReviewActions
                language={language}
                comments={comments}
                path={proposal.title}
                onProceed={onProceed}
                proceedLabel={confirmLabel}
                onSend={(review) => onRequestChanges(review, decisionOption?.id)}
                disabled={actionsDisabled}
                primaryClassName="ncc-proposal-primary"
              />
            ) : (
              <button
                type="button"
                className="ncc-proposal-primary"
                disabled={actionsDisabled}
                onClick={onProceed}
              >
                {confirmLabel ??
                  (multiple || proposal.kind === 'skill'
                    ? proposalProceedLabel(language, decisionOption, proposal.kind)
                    : zh
                      ? '批准此方案并执行'
                      : 'Proceed with selected')}
              </button>
            )}
          </footer>
        </div>
      </div>
    </div>,
    document.body
  );
}
