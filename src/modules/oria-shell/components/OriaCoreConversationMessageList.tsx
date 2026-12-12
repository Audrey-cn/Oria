import { lazy, useEffect, useRef, useState } from 'react';
import {
  loadMessageList,
  isWorkspaceTextFile,
  isInternalOriaCoreCallback,
  parseWorkspaceFileLink,
  type MessageListProps,
  type WorkspaceTarget,
} from '../../chat-shell';
import { isHttpOrHttpsUrl, shouldOpenQuickLook } from '../../../shared/lib/artifactPreviewKind';
import { canonicalWorkspaceRoot } from '../../../shared/utils/canonicalWorkspaceRoot';
import {
  ArtifactQuickLook,
  openWithDefaultApp,
  type ArtifactQuickLookTarget,
} from '../../../shared/ui/ArtifactQuickLook';
import { proposalPreviewDocument } from '../../../shared/lib/proposal';
import {
  ProposalPreviewContext,
  type OpenProposalPreview,
  type ProposalStageControls,
} from '../../../shared/ui/ProposalCard';
import { useRpeProposalReviews } from './RpeProposalReviews';

const MessageList = lazy(loadMessageList);

interface OriaCoreConversationMessageListProps extends MessageListProps {
  workspaceAvailable: boolean;
  compactFilePreview?: boolean;
  workspaceRoot?: string;
  onReportError: (error: string) => void;
  onOpenPreview: NonNullable<MessageListProps['onOpenPreview']>;
  onNavigateWorkspace: NonNullable<MessageListProps['onNavigateWorkspace']>;
  onRevealWorkspace?: () => void;
  /** Full inline proposals can be opened by a host-owned, read-only workspace preview. */
  onOpenProposalPreview?: OpenProposalPreview;
}

/** Route previews by capability; the main process authorizes project and scratch paths. */
export function OriaCoreConversationMessageList({
  workspaceAvailable,
  compactFilePreview = false,
  workspaceRoot,
  onReportError,
  onOpenPreview,
  onNavigateWorkspace,
  onRevealWorkspace,
  onOpenProposalPreview,
  ...props
}: OriaCoreConversationMessageListProps) {
  const [quickLook, setQuickLook] = useState<ArtifactQuickLookTarget | null>(null);
  const language = props.language === 'zh' ? 'zh' : 'en';
  const rpeReviews = useRpeProposalReviews(props.sessionId, language);

  const latestUserMessage = props.messages.findLast(
    (message) =>
      message.role === 'user' && !message.midTurnSteer && !isInternalOriaCoreCallback(message)
  );
  const turnKey = JSON.stringify([props.sessionId, latestUserMessage?.id]);
  const activeTurn = useRef(turnKey);
  activeTurn.current = turnKey;
  const turnListeners = useRef(new Set<() => void>());
  useEffect(() => {
    turnListeners.current.forEach((listener) => listener());
  }, [turnKey]);

  const resolveFilePath = (value: string) => {
    const path = parseWorkspaceFileLink(value).path;
    if (!workspaceRoot || isHttpOrHttpsUrl(path) || /^(?:[\\/]|[a-z]:[\\/]|~[\\/])/i.test(path)) {
      return path;
    }
    return canonicalWorkspaceRoot(`${workspaceRoot}/${path}`);
  };

  const openFallback = (value: string) => {
    const path = resolveFilePath(value);
    if (shouldOpenQuickLook(path)) {
      setQuickLook({ path, sessionId: props.sessionId });
      return;
    }
    void openWithDefaultApp(path, language, props.sessionId)
      .then((result) => {
        if (!result.ok) {
          onReportError(
            result.error ||
              (language === 'zh'
                ? '无法用默认应用打开此文件。'
                : 'Could not open with the default app.')
          );
        }
      })
      .catch((cause: unknown) => {
        onReportError(cause instanceof Error ? cause.message : String(cause));
      });
  };

  const openPreview = (path?: string) => {
    if (!path) return;
    if (!compactFilePreview && (isWorkspaceTextFile(path) || shouldOpenQuickLook(path))) {
      onRevealWorkspace?.();
      onOpenPreview(path);
    } else {
      openFallback(path);
    }
  };

  const navigateWorkspace = (target: WorkspaceTarget) => {
    const path =
      target.view === 'file' && target.artifact?.type === 'file'
        ? target.artifact.path
        : target.view === 'preview'
          ? (target.previewUrl ??
            (target.artifact?.type === 'preview' ? target.artifact.url : undefined))
          : undefined;
    if (path && (compactFilePreview || !(isWorkspaceTextFile(path) || shouldOpenQuickLook(path)))) {
      openFallback(path);
      return;
    }
    if (path) onRevealWorkspace?.();
    onNavigateWorkspace(target);
  };

  const openProposalPreview: OpenProposalPreview = (proposal, selectedOptionId, controls) => {
    if (!workspaceAvailable || compactFilePreview) return false;
    if (onOpenProposalPreview) {
      onRevealWorkspace?.();
      // A workspace tab can outlive a virtualized conversation row.
      const review: ProposalStageControls | undefined = controls && {
        sessionId: controls.sessionId,
        get disabled() {
          return activeTurn.current !== turnKey || controls.disabled;
        },
        get resolvedStatus() {
          return controls.resolvedStatus;
        },
        get selectedOptionId() {
          return controls.selectedOptionId;
        },
        selectOption: controls.selectOption,
        submitDecision: async (...args) => {
          if (activeTurn.current === turnKey) await controls.submitDecision(...args);
        },
        subscribe: (listener) => {
          const unsubscribe = controls.subscribe?.(listener);
          turnListeners.current.add(listener);
          return () => {
            unsubscribe?.();
            turnListeners.current.delete(listener);
          };
        },
      };
      return onOpenProposalPreview(proposal, selectedOptionId, review);
    }
    const { path, inline } = proposalPreviewDocument(proposal, selectedOptionId);
    if (!path || inline !== undefined) return false;
    onRevealWorkspace?.();
    onOpenPreview(resolveFilePath(path));
  };

  return (
    <ProposalPreviewContext.Provider value={openProposalPreview}>
      <MessageList
        {...props}
        proposalApplyWorkspaceRoot={props.proposalApplyWorkspaceRoot ?? workspaceRoot}
        onOpenPreview={openPreview}
        onNavigateWorkspace={navigateWorkspace}
        timelineTail={
          rpeReviews ? (
            <>
              {props.timelineTail}
              {rpeReviews}
            </>
          ) : (
            props.timelineTail
          )
        }
      />
      <ArtifactQuickLook
        target={quickLook}
        language={language}
        onClose={() => setQuickLook(null)}
      />
    </ProposalPreviewContext.Provider>
  );
}
