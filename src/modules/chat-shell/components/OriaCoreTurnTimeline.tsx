import type { ReactNode } from 'react';
import type { AppSettings } from '../../../types';
import type { RunBlock as RunBlockData } from '../../../entities/run';
import type { OriaCoreTurnSegment } from '../../../shared/lib/oria-core/oriaCoreTurnSegments';
import { ThinkingBlock } from './ThinkingBlock';
import { StreamingText } from './StreamingText';
import type { FileArtifactTarget } from './MarkdownRenderer';
import { CompletedRunBlockGroup } from './CompletedRunBlockGroup';
import { collapseConsecutiveToolBlocks } from './runActivityPresentation';
import {
  blockToolAction,
  singleToolRowSummary,
  withContinuedListNumbering,
} from './oriaCoreProcessSummary';
import { ErrorBoundary } from '../../../shared/ui/ErrorBoundary';
import { OriaCoreTurnProcessBlock } from './OriaCoreTurnProcessBlock';

interface OriaCoreTurnTimelineProps {
  segments: OriaCoreTurnSegment[];
  runBlocks: RunBlockData[];
  language: AppSettings['language'];
  isResponding?: boolean;
  waitingForInput?: boolean;
  /** @deprecated Live text must live in segments; ignored. */
  liveStreamingText?: string;
  liveThinkingStartedAt?: number | null;
  /** When true, skip text segments that already rendered as interim message bubbles. */
  skipSealedText?: boolean;
  fileArtifacts?: FileArtifactTarget[];
  onOpenFile?: (path: string) => void;
  sessionId?: string;
  hoistProposals?: boolean;
  onOpenArtifact?: (artifactId: string) => void;
  renderRunBlock?: (block: RunBlockData, inlinePreview?: boolean) => ReactNode;
  canGroupTool?: (block: RunBlockData) => boolean;
  /** Disable when the caller already wraps the timeline in a process disclosure. */
  foldCompletedProcess?: boolean;
}

export function OriaCoreToolRows({
  blocks,
  language,
  renderRunBlock,
  canGroupTool,
}: Pick<OriaCoreTurnTimelineProps, 'language' | 'renderRunBlock' | 'canGroupTool'> & {
  blocks: RunBlockData[];
}): ReactNode {
  const renderStep = (block: RunBlockData, inlinePreview = false) =>
    renderRunBlock ? (
      renderRunBlock(block, inlinePreview)
    ) : (
      <div data-run-step-id={block.id}>
        {singleToolRowSummary(block, language === 'zh' ? 'zh' : 'en')}
      </div>
    );

  // Only compact routine inspection. Commands, edits and decisions should be
  // identifiable as soon as the parent execution log is opened.
  return collapseConsecutiveToolBlocks(blocks, language, {
    canGroup: (block) =>
      block.status === 'complete' &&
      !block.approvalGate &&
      ['read', 'search', 'list'].includes(blockToolAction(block)) &&
      (!canGroupTool || canGroupTool(block)),
  }).map((block) => {
    if (block.kind !== 'collapsed') {
      return <ErrorBoundary key={block.id}>{renderStep(block)}</ErrorBoundary>;
    }
    if (block.blocks.length === 1) {
      return (
        <ErrorBoundary key={block.blocks[0]!.id}>{renderStep(block.blocks[0]!)}</ErrorBoundary>
      );
    }
    return (
      <ErrorBoundary key={block.id}>
        <CompletedRunBlockGroup group={block}>
          {block.blocks.map((child) => (
            <div key={child.id}>{renderStep(child, true)}</div>
          ))}
        </CompletedRunBlockGroup>
      </ErrorBoundary>
    );
  });
}

/**
 * Renders thinking | text | tools by mapping the event-order segment array only.
 * No separate live area that re-appends accumulated thinking or streaming text.
 */
export function OriaCoreTurnTimeline({
  segments,
  runBlocks,
  language,
  isResponding = false,
  waitingForInput = false,
  liveThinkingStartedAt = null,
  skipSealedText = false,
  fileArtifacts,
  onOpenFile,
  sessionId,
  onOpenArtifact,
  hoistProposals,
  renderRunBlock,
  canGroupTool,
  foldCompletedProcess = true,
}: OriaCoreTurnTimelineProps): ReactNode {
  const chipLanguage = language === 'zh' ? 'zh' : 'en';
  const byId = new Map(runBlocks.map((b) => [b.id, b]));
  const nodes: ReactNode[] = [];
  const visibleBlockIds = new Set<string>();
  let sawRunningThinking = false;
  const displaySegments = withContinuedListNumbering(segments);
  let completedNodes: ReactNode[] = [];
  let completedKey = '';
  let thinkingOrdinal = 0;
  let completedDisclosureIds: string[] = [];
  let elapsedMs: number | undefined;
  let toolCount = 0;
  let hasThinking = false;

  const flushCompletedProcess = () => {
    if (completedNodes.length >= 2) {
      nodes.push(
        <OriaCoreTurnProcessBlock
          key={`process-${completedKey}`}
          disclosureId={`stage:${completedKey}`}
          childDisclosureIds={completedDisclosureIds}
          elapsedMs={elapsedMs}
          toolCount={toolCount}
          hasThinking={hasThinking}
          language={chipLanguage}
          defaultOpen={false}
        >
          {completedNodes}
        </OriaCoreTurnProcessBlock>
      );
    } else {
      nodes.push(...completedNodes);
    }
    completedNodes = [];
    completedDisclosureIds = [];
    elapsedMs = undefined;
    toolCount = 0;
    hasThinking = false;
  };

  for (const seg of displaySegments) {
    if (seg.kind === 'text') {
      if (skipSealedText && seg.interim && seg.messageId) continue;
      if (!seg.text.trim()) continue;
    }
    const blocks =
      seg.kind === 'tools'
        ? (seg.toolIds.map((id) => byId.get(id)).filter(Boolean) as RunBlockData[])
        : [];
    const disclosureId =
      seg.kind === 'thinking'
        ? `thinking:${++thinkingOrdinal}`
        : seg.kind === 'tools'
          ? 'tool:' + seg.toolIds[0]
          : seg.id;
    const completed =
      foldCompletedProcess &&
      ((seg.kind === 'thinking' && !seg.running) ||
        (seg.kind === 'tools' &&
          blocks.length > 0 &&
          blocks.length === seg.toolIds.length &&
          blocks.every(
            (block) =>
              block.status === 'complete' &&
              !block.error &&
              !(
                'exitCode' in block &&
                typeof block.exitCode === 'number' &&
                block.exitCode !== 0
              ) &&
              !(() => {
                try {
                  const result = JSON.parse(block.result || 'null');
                  return typeof result?.exitCode === 'number' && result.exitCode !== 0;
                } catch {
                  return false;
                }
              })() &&
              !block.approvalGate &&
              block.kind !== 'approval' &&
              (!canGroupTool || canGroupTool(block))
          )));
    if (!completed) flushCompletedProcess();
    else {
      if (completedNodes.length === 0) completedKey = disclosureId;
      completedDisclosureIds.push(disclosureId, ...blocks.map((block) => 'tool:' + block.id));
      if (seg.kind === 'thinking') {
        hasThinking = true;
        if (seg.elapsedMs != null && Number.isFinite(seg.elapsedMs) && seg.elapsedMs >= 0) {
          elapsedMs = (elapsedMs ?? 0) + seg.elapsedMs;
        }
      } else {
        toolCount += blocks.length;
      }
    }
    const segmentNodes = completed ? completedNodes : nodes;
    if (seg.kind === 'thinking') {
      const waiting = Boolean(seg.running && waitingForInput);
      if (waiting && !seg.text.trim()) continue;
      const running = Boolean(seg.running && isResponding && !waiting);
      if (running) sawRunningThinking = true;
      segmentNodes.push(
        <div key={seg.id} data-turn-segment="thinking" data-segment-kind="thinking">
          <ThinkingBlock
            disclosureId={disclosureId}
            text={seg.text}
            waitingForInput={waiting}
            isThinking={running}
            elapsedMs={running ? undefined : seg.elapsedMs}
            startedAt={running ? (seg.startedAt ?? liveThinkingStartedAt ?? undefined) : undefined}
            language={chipLanguage}
          />
        </div>
      );
      continue;
    }
    if (seg.kind === 'text') {
      // Open (non-interim) text at the tail streams; sealed interim/final render solid.
      const isOpenTail =
        isResponding && !seg.interim && displaySegments[displaySegments.length - 1]?.id === seg.id;
      nodes.push(
        <div
          key={seg.id}
          className="task-canvas-assistant-turn min-h-6 text-left text-text-200"
          data-turn-segment="text"
          data-segment-kind="text"
        >
          <StreamingText
            hoistProposals={hoistProposals}
            text={seg.text}
            isStreaming={isOpenTail}
            language={language}
            fileArtifacts={fileArtifacts}
            onOpenFile={onOpenFile}
            sessionId={sessionId}
            onOpenArtifact={onOpenArtifact}
          />
        </div>
      );
      continue;
    }
    if (seg.kind === 'tools') {
      if (blocks.length === 0) continue;
      for (const block of blocks) visibleBlockIds.add(block.id);
      segmentNodes.push(
        <div
          key={seg.id}
          className="space-y-2.5"
          data-turn-segment="tools"
          data-segment-kind="tools"
        >
          <OriaCoreToolRows
            blocks={blocks}
            language={language}
            renderRunBlock={renderRunBlock}
            canGroupTool={canGroupTool}
          />
        </div>
      );
    }
  }
  flushCompletedProcess();

  // An approval can arrive before its tool identity, or without a tool segment at all.
  // The placement renderer filters approvals that already belong to a tool block.
  if (renderRunBlock) {
    for (const block of runBlocks) {
      if (block.kind === 'approval' && !visibleBlockIds.has(block.id)) {
        nodes.push(<ErrorBoundary key={block.id}>{renderRunBlock(block)}</ErrorBoundary>);
      }
    }
  }

  // Live: open thinking header if turn running but no thinking segment yet
  if (
    isResponding &&
    !waitingForInput &&
    !sawRunningThinking &&
    !segments.some((s) => s.kind === 'thinking' && s.running)
  ) {
    const hasAnyThinking = segments.some((s) => s.kind === 'thinking');
    if (!hasAnyThinking && segments.length === 0) {
      nodes.unshift(
        <div key="thinking-placeholder" data-turn-segment="thinking" data-segment-kind="thinking">
          <ThinkingBlock
            text=""
            isThinking
            startedAt={liveThinkingStartedAt}
            language={chipLanguage}
          />
        </div>
      );
    }
  }

  return (
    <div data-oria-core-turn-timeline className="space-y-3">
      {nodes}
    </div>
  );
}
