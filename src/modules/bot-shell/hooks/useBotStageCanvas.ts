import { useCallback, useEffect, useRef, useState } from 'react';
import { assistantMessageDisplayText } from '../../../shared/utils';
import type { BotShellController } from './useBotShell';
import type { OpenProposalPreview } from '../../../shared/ui/ProposalCard';
import { useStageComposerRef } from '../components/BotStageCanvas';
import type { BotStageCanvasTarget } from '../components/BotStageCanvasContext';
import { botMessageIdentity } from '../model/botChatEdits';

export interface UseBotStageCanvasOptions {
  controller: BotShellController;
  conversationKey: string;
  responding: boolean;
  activeToolName: string | null;
}

export function useBotStageCanvas({
  controller: c,
  conversationKey,
  responding,
  activeToolName,
}: UseBotStageCanvasOptions) {
  const latestAssistant = c.thread.messages.findLast(
    (message) => message.role === 'assistant' && !message.pending && message.kind !== 'digest'
  );
  const latestAssistantKey = latestAssistant
    ? JSON.stringify([botMessageIdentity(latestAssistant), latestAssistant.text])
    : '';
  const [stage, setStage] = useState<{
    key: number;
    conversationKey: string;
    target: BotStageCanvasTarget;
    openedAfter: string;
  } | null>(null);
  const stageSequence = useRef(0);
  const stageCanvas = stage?.conversationKey === conversationKey ? stage : null;
  const stageComposer = useStageComposerRef(!!stageCanvas);
  const stageIsOpen = useRef(false);
  stageIsOpen.current = !!stageCanvas;
  const [canvasTitle, setCanvasTitle] = useState('');
  const [dismissedReply, setDismissedReply] = useState('');
  const [liveReloadToken, setLiveReloadToken] = useState(0);
  const previewOrigin = useRef<HTMLElement | null>(null);
  const revealReplyOnClose = useRef(false);

  const openStageCanvas = useCallback(
    (target: BotStageCanvasTarget) => {
      previewOrigin.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setStage({
        key: ++stageSequence.current,
        conversationKey,
        target,
        openedAfter: latestAssistantKey,
      });
      setCanvasTitle(
        target.kind === 'proposal'
          ? target.proposal.title
          : (target.title ?? target.path.split(/[\\/]/).at(-1) ?? target.path)
      );
      setDismissedReply('');
    },
    [conversationKey, latestAssistantKey]
  );

  const closeStageCanvas = useCallback(() => setStage(null), []);

  const openStageProposal: OpenProposalPreview = useCallback(
    (proposal, selectedOptionId, controls) => {
      openStageCanvas({
        kind: 'proposal',
        proposal,
        selectedOptionId,
        sessionId: controls?.sessionId ?? c.activeSessionId ?? undefined,
        controls,
      });
    },
    [openStageCanvas, c.activeSessionId]
  );

  useEffect(() => setStage(null), [conversationKey]);
  useEffect(() => {
    if (stageCanvas) return;
    if (document.activeElement === document.body) previewOrigin.current?.focus();
    previewOrigin.current = null;
  }, [stageCanvas]);
  useEffect(() => {
    if (stageIsOpen.current) setLiveReloadToken((token) => token + 1);
  }, [
    responding,
    c.thread.messages,
    c.thread.revision,
    c.thread.draftArtifactPaths,
    c.thread.draftToolSteps,
  ]);

  const stageRunning =
    responding || !!c.thread.draft || !!c.thread.activeToolIds?.length || !!activeToolName;
  const latestAssistantPlainExcerpt =
    stageCanvas &&
    latestAssistantKey !== stageCanvas.openedAfter &&
    latestAssistantKey !== dismissedReply &&
    latestAssistant?.text &&
    assistantMessageDisplayText(latestAssistant.text)
      .replace(/(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:`{3,}|~{3,})(?:\n|$)/g, ' ')
      .replace(/::preview\{[^}]*\}/g, ' ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s*(?:#{1,6}|>|[-*+])\s+/gm, '')
      .replace(/[`*_~]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);

  return {
    latestAssistant,
    latestAssistantKey,
    stageCanvas,
    stageComposer,
    canvasTitle,
    setCanvasTitle,
    setDismissedReply,
    liveReloadToken,
    revealReplyOnClose,
    openStageCanvas,
    closeStageCanvas,
    openStageProposal,
    stageRunning,
    latestAssistantPlainExcerpt,
  };
}
