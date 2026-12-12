import { ProposalCard } from '../../../shared/ui/ProposalCard';
import {
  ProposalReceiptTurn,
  useDisplayedProposalReceipts,
} from '../../../shared/ui/ProposalDecisionPill';
import { userProposalDecision } from '../../../shared/utils/userMessageDisplayText';
import { i18n } from '@/shared/i18n';
import { MessageBubble, type EditAndRegenerate } from './MessageBubble';
import { StreamingText } from './StreamingText';
import { RunBlock } from './RunBlock';
import { CompletedRunBlockGroup } from './CompletedRunBlockGroup';
import { RunNarrativeHeader } from './RunNarrativeHeader';
import { ToolCard } from './ToolCard';
import { ProposalDecisionContext } from './ProposalDecisionContext';
import { OutputArtifacts, extractOutputArtifacts } from './OutputArtifacts';
import type { OutputArtifact } from './OutputArtifacts';
import {
  extractPreviewPaths,
  PreviewArtifactHoistContext,
  type FileArtifactTarget,
} from './MarkdownRenderer';
import { extractProposalBlocks, type Proposal } from '../../../shared/lib/proposal';
import { isHttpOrHttpsUrl } from '../../../shared/lib/artifactPreviewKind';
import {
  artifactPathIdentities,
  artifactPathIdentity,
  findLocalFileReferences,
  resolveClaimedArtifactPaths,
  resolveArtifactPath,
} from '../../../shared/lib/localArtifacts';
import {
  collapseCompletedRunBlocks,
  collapseConsecutiveToolBlocks,
  shouldShowRunBlockInMainOutput,
} from './runActivityPresentation';
import type { CollapsedRunBlockGroup } from './runActivityPresentation';
import { ErrorBoundary, ShimmerMessage, sourceLabels } from '../../../shared/ui';
import { SubagentActivityChips } from './SubagentActivityChips';
import { CodexInProgressPillRow } from './CodexInProgressPillRow';
import type {
  SubagentActivityChipGroup,
  SubagentActivityMessageGroup,
} from './SubagentActivityChips';
import { ThinkingBlock } from './ThinkingBlock';
import { OriaCoreToolRows, OriaCoreTurnTimeline } from './OriaCoreTurnTimeline';
import { OriaCoreTurnProcessBlock } from './OriaCoreTurnProcessBlock';
import { TurnDisclosureScope, TurnDisclosures } from './TurnDisclosure';
import { WorkbenchStepsCard } from './WorkbenchStepsCard';
import { SkillCreationReceipt } from './SkillCreationReceipt';
import { ClarifyReceipt, getClarifyReceiptAnswer } from '../../../shared/ui/ClarifyReceipt';
import {
  collectCreatedSkills,
  type CreatedSkill,
  type CreatedSkillDocument,
} from '../model/createdSkills';
import { resolveWorkbenchSteps, type WorkbenchStep } from '../model/workbenchSteps';
import { isInternalOriaCoreCallback } from '../model/internalOriaCoreCallbacks';
import {
  splitProcessAndFinalSegments,
  countToolsInSegments,
  totalThinkingElapsedMs,
  processAttention,
  singleToolRowSummary,
  shouldUseOriaCoreCompletedTimeline,
  shouldTimelineOwnBody,
  joinedContinuedProcessText,
  withContinuedListNumbering,
} from './oriaCoreProcessSummary';
import { type OriaCoreTurnSegment } from '../../../shared/lib/oria-core/oriaCoreTurnSegments';
import { visibleStreamingMarkdown } from '../../../shared/lib/oria-core/safeMarkdownBoundary';
import { continueOrderedListNumbering } from '../../../shared/lib/oria-core/oriaCoreAssistantText';
import type { ChatMessage, MessageSource, ProjectItem } from '../../../entities/session';
import type { RunBlock as RunBlockData } from '../../../entities/run';
import { redactRunActivityText, type RunThreadView } from '../../../features/run-activity';
import type { AppSettings } from '../../../types';
import { changesTargetForFile, type WorkspaceTarget } from './workspaceNavigation';
import {
  isTerminalTurnOutcome,
  type OutcomeArtifact,
  type TurnOutcome,
  type TurnOutcomeIndex,
} from '../../../entities/run';
import { useContext, useState, type ReactNode } from 'react';

interface ActiveToolCall {
  sessionId: string;
  toolName: string;
  input: unknown;
}

interface MessageRowsCopy {
  sourceNewccNative: string;
  sourceFallback: string;
  sourcePreview: string;
}

interface WindowedMessageRow {
  message: ChatMessage;
  index: number;
  offsetTop: number;
}

interface MessageRowsProps {
  sessionId: string;
  messages: ChatMessage[];
  isResponding: boolean;
  isStreaming: boolean;
  streamingText: string;
  streamingSource?: MessageSource;
  language: AppSettings['language'];
  selectedProject?: ProjectItem;
  activeToolCall?: ActiveToolCall | null;
  isPendingApproval?: boolean;
  runBlocks: RunBlockData[];
  turnOutcomeIndex?: TurnOutcomeIndex;
  runThreadView?: RunThreadView;
  onOpenProgress?: () => void;
  expandedItemState: Record<string, boolean>;
  highlightedMessageId: string;
  highlightedStepId?: string;
  windowingEnabled: boolean;
  windowedRows: WindowedMessageRow[];
  totalHeight: number;
  copy: MessageRowsCopy;
  onAssignMessageNode: (messageId: string, node: HTMLDivElement | null) => void;
  onApprove?: () => void;
  onReject?: () => void;
  approvalPlacements?: Record<string, { toolId: string } | { standalone: true }>;
  renderApprovalCard?: (approvalId: string) => ReactNode;
  onSelectDiffFile?: (filePath: string) => void;
  onOpenChanges?: () => void;
  onOpenPreview?: (filePath?: string) => void;
  onOpenTerminal?: () => void;
  onNavigateWorkspace?: (target: WorkspaceTarget) => void;
  onOpenSession?: (sessionId: string) => void;
  proposalApplyWorkspaceRoot?: string;
  onEditAndRegenerate?: EditAndRegenerate;
  onApplyPlan?: (id: string) => void;
  onExpandedItemChange?: (id: string, expanded: boolean) => void;
  /** Codex "branch to new chat"：以该消息为界分叉出新会话。 */
  onBranchToNewChat?: (messageId: string) => void;
  subagentActivityGroups?: SubagentActivityMessageGroup[];
  liveSubagentActivity?: SubagentActivityChipGroup | null;
  onOpenSubagent?: (id: string, displayName: string) => void;
  /** Streamed thinking/chain-of-thought text for the in-progress live turn. */
  liveThinkingText?: string | null;
  /** Epoch ms when live thinking started (header + live timer). */
  liveThinkingStartedAt?: number | null;
  /** Chronological thinking|text|tools segments for Oria Core interleave. */
  liveTurnSegments?: OriaCoreTurnSegment[] | null;
  oriaCoreTurnPresentation?: boolean;
  oriaCoreProfile?: string | null;
  onOpenSkillPreview?: (skill: CreatedSkillDocument) => void;
}

function isControlledExecution(block: RunBlockData): boolean {
  if (block.approvalGate || block.status === 'pending') return false;
  if (block.kind === 'terminal') return true;
  if (block.kind !== 'tool') return false;
  const name = (block.toolName ?? block.title).trim().toLowerCase();
  return /^(?:terminal|bash|shell|command|exec|execute_code|run_command|run_terminal|sandbox_(?:exec|execute|run)|rpe_(?:exec|execute|run))$/.test(
    name.replace(/-/g, '_')
  );
}

function toRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function fileTargetsFromArtifacts(artifacts: OutcomeArtifact[]): FileArtifactTarget[] {
  return artifacts.flatMap((artifact) => {
    if (artifact.kind !== 'file' && artifact.kind !== 'image') return [];
    return [
      {
        path: artifact.value,
        label:
          artifact.title ||
          artifact.value.replaceAll('\\', '/').split('/').at(-1) ||
          artifact.value,
      },
    ];
  });
}

/**
 * File identities a reader already sees as inline links in the answer body.
 * Fenced blocks and `::preview` directives render as chips/cards, not prose
 * links, so they are excluded from the duplicate check.
 */
function inlineFileIdentities(content: string, workspace?: string): Set<string> {
  const prose = content.replace(/```[\s\S]*?```/g, '').replace(/(?<!\\)::preview[^\n]*/g, '');
  return new Set(
    findLocalFileReferences(prose).map((reference) =>
      artifactPathIdentity(reference.path, workspace)
    )
  );
}

function legacyArtifactsToOutcome(
  sessionId: string,
  messageId: string,
  artifacts: OutputArtifact[]
): TurnOutcome | undefined {
  if (artifacts.length === 0) return undefined;
  const change = artifacts.find(
    (artifact): artifact is Extract<OutputArtifact, { kind: 'change' }> =>
      artifact.kind === 'change'
  );
  const outputs: OutcomeArtifact[] = artifacts.flatMap((artifact, index) => {
    if (artifact.kind === 'change') return [];
    const value = artifact.path || artifact.url;
    if (!value) return [];
    return [
      {
        id: `legacy:${messageId}:${index}`,
        kind: artifact.kind,
        value,
        title: artifact.label || value,
        source: artifact.kind === 'file' ? ('legacy-run-block' as const) : ('legacy-text' as const),
      },
    ];
  });
  const timestamp = new Date(0);
  return {
    id: `legacy:${messageId}`,
    sessionId,
    status: 'complete',
    startedAt: timestamp,
    updatedAt: timestamp,
    outputs,
    ...(change
      ? {
          changes: {
            fileCount: change.fileCount,
            additions: change.additions,
            deletions: change.deletions,
            hasChanges: change.fileCount > 0,
            files: change.files,
            stepIds: change.stepIds,
            reviewStatus: change.reviewStatus,
          },
        }
      : {}),
  };
}

function collectTurnOutputs(
  outcome: TurnOutcome | undefined,
  previewPaths: string[],
  proposalPaths: string[],
  sessionId: string,
  messageId: string,
  workspace?: string
) {
  const outputs = new Map<string, OutcomeArtifact>();
  for (const artifact of outcome?.outputs ?? []) {
    const key =
      artifact.kind === 'code' || artifact.kind === 'terminal'
        ? `${artifact.kind}:${artifact.value}`
        : artifactPathIdentity(artifact.value, workspace);
    if (!outputs.has(key)) outputs.set(key, artifact);
  }
  const candidates = [
    ...Array.from(outputs.values())
      .filter((artifact) => artifact.kind !== 'code' && artifact.kind !== 'terminal')
      .map((artifact) => artifact.value),
    ...previewPaths.filter((path) => /[\\/]/.test(path)),
  ];
  // Proposal viewers resolve links against the workspace. A matching basename
  // in a different directory is still a separate delivery.
  const proposalClaims = artifactPathIdentities(proposalPaths, workspace);
  const excludedPaths = new Set(proposalClaims);
  const explicitPreviews = new Map<string, OutcomeArtifact>();
  for (const path of previewPaths) {
    const identity = artifactPathIdentity(path, workspace);
    const key = workspace
      ? identity
      : (resolveClaimedArtifactPaths(new Set([path]), candidates)
          .values()
          .next().value ?? identity);
    excludedPaths.add(key);
    if (explicitPreviews.has(key) || proposalClaims.has(key)) continue;
    const existing = outputs.get(key);
    const remote = isHttpOrHttpsUrl(path);
    const value =
      existing?.value ??
      candidates.find((candidate) => artifactPathIdentity(candidate, workspace) === key) ??
      path;
    explicitPreviews.set(key, {
      id: `preview:${messageId}:${explicitPreviews.size}`,
      kind: existing?.kind ?? (remote ? 'preview' : 'file'),
      value: remote ? value : resolveArtifactPath(value, workspace),
      title:
        existing?.title ??
        ((remote ? new URL(path).pathname : path).replaceAll('\\', '/').split('/').at(-1) || path),
      source: existing?.source ?? 'legacy-text',
    });
  }
  return {
    outcome: {
      ...(outcome ?? {
        id: `preview:${messageId}`,
        sessionId,
        status: 'complete' as const,
        startedAt: new Date(0),
        updatedAt: new Date(0),
      }),
      outputs: [...outputs.values()],
    },
    excludedPaths,
    explicitPreviews: [...explicitPreviews.values()],
  };
}

// 镜像自 Codex v26.818.41509（契约 docs/codex-alignment/2026-08-29-thread-batch5-contract.md §2.3）：
// RunBlockData → ToolCard props 的值级映射（R2）。error 优先展示（失败可读）；
// pending 并入 running（Codex 无 pending 信号，§5 备案 2）。
export function toolCardPropsFromBlock(block: RunBlockData): {
  toolName: string;
  toolInput: Record<string, unknown> | undefined;
  toolOutput: string | undefined;
  isRunning: boolean;
  isComplete: boolean;
  isError: boolean;
} {
  return {
    toolName: block.toolName ?? '',
    toolInput: block.input,
    toolOutput: block.error ?? block.result,
    isRunning: block.status === 'pending' || block.status === 'running',
    isComplete: block.status === 'complete',
    isError: block.status === 'error',
  };
}

const renderRunBlock = (
  block: RunBlockData,
  language: AppSettings['language'],
  expandedItemState: Record<string, boolean>,
  activeToolCall: ActiveToolCall | null | undefined,
  isPendingApproval: boolean | undefined,
  onApprove: (() => void) | undefined,
  onReject: (() => void) | undefined,
  approvalPlacements: Record<string, { toolId: string } | { standalone: true }> | undefined,
  renderApprovalCard: ((approvalId: string) => ReactNode) | undefined,
  onSelectDiffFile: ((filePath: string) => void) | undefined,
  onOpenChanges: (() => void) | undefined,
  onNavigateWorkspace: ((target: WorkspaceTarget) => void) | undefined,
  proposalApplyWorkspaceRoot: string | undefined,
  onExpandedItemChange: ((id: string, expanded: boolean) => void) | undefined,
  highlightedStepId?: string,
  processPresentation?: { inlinePreview?: boolean }
) => {
  const itemId = 'run:' + block.id;
  const approvalIds = Object.entries(approvalPlacements ?? {}).flatMap(
    ([approvalId, placement]) => {
      if (block.kind === 'tool' && 'toolId' in placement && placement.toolId === block.id) {
        return [approvalId];
      }
      if (
        block.kind === 'approval' &&
        block.id === `approval:${approvalId}` &&
        'standalone' in placement
      ) {
        return [approvalId];
      }
      return [];
    }
  );
  if (
    block.kind === 'approval' &&
    block.id.startsWith('approval:') &&
    approvalIds.length === 0 &&
    approvalPlacements
  ) {
    return null;
  }
  const approvalContent = renderApprovalCard
    ? approvalIds.map((approvalId) => <div key={approvalId}>{renderApprovalCard(approvalId)}</div>)
    : null;
  // B5-1（契约 §2.1/§2.2）：tool 块无审批挂载时走 Codex ivs 行式 ToolCard；
  // 审批域保留 RunBlock（NC 特有交互不丢）；wrapper 保住 data-run-step-id /
  // data-run-block-status 滚动锚点与步骤高亮语义。
  // The workbench owns one queue of interactive decisions. Its waiting flag
  // also covers clarification prompts and must never identify a tool by name.
  const legacyApproval =
    !approvalPlacements &&
    !processPresentation &&
    isPendingApproval &&
    activeToolCall?.toolName === block.title;
  const usesToolCard =
    (block.kind === 'tool' || (block.kind === 'terminal' && processPresentation)) &&
    (approvalIds.length === 0 || block.approvalGate) &&
    !legacyApproval;
  if (usesToolCard) {
    const toolProps = toolCardPropsFromBlock(block);
    const locale = language === 'zh' ? 'zh' : 'en';
    const clarifyAnswer = getClarifyReceiptAnswer(
      block.toolName ?? block.title,
      block.status,
      block.result
    );
    return (
      <div
        key={block.id}
        data-run-step-id={block.id}
        data-run-block-status={
          block.approvalGate === 'pending' ? 'pending' : block.approvalGate ? 'error' : block.status
        }
        data-approval-gate={block.approvalGate}
        className={
          highlightedStepId !== undefined && block.id === highlightedStepId
            ? 'rounded-xl bg-accent/[0.04]'
            : undefined
        }
      >
        {clarifyAnswer !== null ? (
          <ClarifyReceipt answer={clarifyAnswer} language={language} />
        ) : (
          <ToolCard
            {...toolProps}
            disclosureId={processPresentation ? 'tool:' + block.id : undefined}
            defaultExpanded={toolProps.isError && !processPresentation}
            language={locale}
            summaryText={
              processPresentation || block.approvalGate
                ? singleToolRowSummary(block, locale)
                : undefined
            }
            inlinePreview={processPresentation?.inlinePreview}
          />
        )}
        {approvalContent}
      </div>
    );
  }
  return (
    <RunBlock
      key={block.id}
      block={block}
      language={language}
      expanded={expandedItemState[itemId]}
      isPendingApproval={block.kind === 'tool' && legacyApproval}
      onApprove={onApprove}
      onReject={onReject}
      approvalContent={approvalContent}
      onSelectDiffFile={onSelectDiffFile}
      onOpenChanges={onOpenChanges}
      onNavigateWorkspace={onNavigateWorkspace}
      proposalApplyWorkspaceRoot={proposalApplyWorkspaceRoot}
      onExpandedChange={(expanded) => onExpandedItemChange?.(itemId, expanded)}
      highlighted={highlightedStepId !== undefined && block.id === highlightedStepId}
    />
  );
};

export function MessageRows(props: MessageRowsProps) {
  const scope = JSON.stringify([props.oriaCoreProfile ?? null, props.sessionId]);
  return (
    <TurnDisclosures key={scope} scope={scope} messages={props.messages}>
      <MessageRowsContent {...props} />
    </TurnDisclosures>
  );
}

function MessageRowsContent({
  sessionId,
  messages: unfilteredMessages,
  isResponding,

  isStreaming,
  streamingText,
  streamingSource,
  language,
  selectedProject,
  activeToolCall,
  isPendingApproval,
  runBlocks: sessionRunBlocks,
  turnOutcomeIndex,
  runThreadView,
  onOpenProgress,
  expandedItemState,
  highlightedMessageId,
  highlightedStepId,
  windowingEnabled,
  windowedRows,
  totalHeight,
  copy,
  onAssignMessageNode,
  onApprove,
  onReject,
  approvalPlacements,
  renderApprovalCard,
  onSelectDiffFile,
  onOpenChanges,
  onOpenPreview,

  onOpenTerminal: _onOpenTerminal,
  onNavigateWorkspace,
  onOpenSession,
  proposalApplyWorkspaceRoot,
  onEditAndRegenerate,
  onApplyPlan,
  onExpandedItemChange,
  onBranchToNewChat,
  subagentActivityGroups,
  liveSubagentActivity,
  onOpenSubagent,
  liveThinkingText,
  liveThinkingStartedAt = null,
  liveTurnSegments = null,
  oriaCoreTurnPresentation = false,
  oriaCoreProfile = null,
  onOpenSkillPreview,
}: MessageRowsProps) {
  const proposalDecision = useContext(ProposalDecisionContext);
  const [undoneSkills, setUndoneSkills] = useState<ReadonlySet<string>>(new Set());
  const canGroupProcessTool = (block: RunBlockData) =>
    (block.kind === 'tool' || block.kind === 'terminal') &&
    block.status === 'complete' &&
    !block.error &&
    !block.approvalGate &&
    !Object.values(approvalPlacements ?? {}).some(
      (placement) => 'toolId' in placement && placement.toolId === block.id
    );
  const renderProcessRunBlock = (block: RunBlockData, inlinePreview?: boolean) =>
    renderRunBlock(
      block,
      language,
      expandedItemState,
      activeToolCall,
      isPendingApproval,
      onApprove,
      onReject,
      approvalPlacements,
      renderApprovalCard,
      onSelectDiffFile,
      onOpenChanges,
      onNavigateWorkspace,
      proposalApplyWorkspaceRoot,
      onExpandedItemChange,
      highlightedStepId,
      { inlinePreview }
    );
  const messages = unfilteredMessages.filter((message) => !isInternalOriaCoreCallback(message));
  const latestAssistantMessageId = [...messages]
    .reverse()
    .find((message) => message.role === 'assistant')?.id;
  const latestUserMessageIndex = messages.findLastIndex(
    (message) => message.role === 'user' && !message.midTurnSteer
  );
  const priorToolIds = new Set<string>();
  const currentToolIds = new Set(
    liveTurnSegments?.flatMap((seg) => (seg.kind === 'tools' ? seg.toolIds : []))
  );
  for (const [index, message] of messages.entries()) {
    const ids = index < latestUserMessageIndex ? priorToolIds : currentToolIds;
    for (const block of message.runBlocks ?? []) ids.add(block.id);
    for (const seg of message.turnSegments ?? []) {
      if (seg.kind === 'tools') for (const id of seg.toolIds) ids.add(id);
    }
  }
  const runBlocks = oriaCoreTurnPresentation
    ? sessionRunBlocks.filter(
        (block) => !priorToolIds.has(block.id) || currentToolIds.has(block.id)
      )
    : sessionRunBlocks;
  const hasLiveResponse = isResponding || isStreaming;
  const hasLiveTail =
    isResponding &&
    (oriaCoreTurnPresentation || (!windowingEnabled && messages.at(-1)?.role !== 'assistant'));
  const receipts = useDisplayedProposalReceipts();
  const receiptTurns = new Map<string, string>();
  let receiptTurn = messages[0]?.id ?? 'initial';
  const stepsByAnchor = new Map<
    string,
    { steps: readonly WorkbenchStep[]; planMessageId?: string }
  >();
  let turnSteps: readonly WorkbenchStep[] = [];
  let stepAnchor: string | undefined;
  let planMessageId: string | undefined;
  const disclosureTurns = new Map(
    messages.map((m) => [m.id, m.oriaCoreRowId == null ? m.id : 'row:' + m.oriaCoreRowId])
  );
  const sealSteps = () => {
    if (stepAnchor && turnSteps.length)
      stepsByAnchor.set(stepAnchor, { steps: turnSteps, planMessageId });
  };
  for (const message of messages) {
    receiptTurns.set(message.id, receiptTurn);
    if (message.role === 'user' && !message.midTurnSteer) {
      receiptTurn = message.id;
      sealSteps();
      turnSteps = [];
      stepAnchor = undefined;
      planMessageId = undefined;
      continue;
    }
    if (message.planSteps) planMessageId = message.id;
    turnSteps = resolveWorkbenchSteps(message.planSteps ?? turnSteps, message.runBlocks ?? []);
    if (message.toolCall) {
      turnSteps = resolveWorkbenchSteps(turnSteps, [
        {
          id: message.id,
          kind: 'tool',
          title: message.toolCall.toolName,
          toolName: message.toolCall.toolName,
          status: message.toolCall.status,
          input: message.toolCall.input,
          result: message.toolCall.result,
          error: message.toolCall.error,
        },
      ]);
    }
    if (message.role === 'assistant') stepAnchor = message.id;
  }
  // Runtime blocks belong only to the latest turn. Stored turns reconstruct from
  // their own message/tool snapshots, including after pagination or a restart.
  if (hasLiveResponse || !oriaCoreTurnPresentation) {
    turnSteps = resolveWorkbenchSteps(turnSteps, runBlocks);
  }
  if (!hasLiveTail) sealSteps();
  const liveSteps = hasLiveTail ? turnSteps : [];

  // Read the whole turn, rather than only adjacent assistant rows: tool-only
  // messages can sit between text segments and must not create extra footers.
  const assistantActionMessageIds = new Set<string>();
  let turnHasAssistantBody = false;
  let turnIsComplete = !hasLiveResponse;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user' && !message.midTurnSteer) {
      turnHasAssistantBody = false;
      turnIsComplete = true;
    } else if (
      message.role === 'assistant' &&
      !turnHasAssistantBody &&
      (message.content.trim() || message.planSteps?.length)
    ) {
      turnHasAssistantBody = true;
      if (turnIsComplete && !message.interim) assistantActionMessageIds.add(message.id);
    }
  }

  const handleOpenArtifact = (artifactId: string) => {
    onNavigateWorkspace?.({
      view: 'artifact',
      source: 'manual',
      artifact: { type: 'artifact', artifactId },
    });
  };

  const getMessageRunBlocks = (message: ChatMessage): RunBlockData[] => {
    const blocks = (message.runBlocks || []).filter(shouldShowRunBlockInMainOutput);
    if (
      !oriaCoreTurnPresentation &&
      !isResponding &&
      message.id === latestAssistantMessageId &&
      messages.indexOf(message) > latestUserMessageIndex
    ) {
      for (const durableBlock of runBlocks.filter(
        (block) => block.kind === 'artifact' || block.kind === 'diff'
      )) {
        if (!blocks.some((block) => block.id === durableBlock.id)) blocks.push(durableBlock);
      }
    }
    if (message.toolCall) {
      blocks.push({
        id: message.id + '-tool-' + message.toolCall.toolName,
        kind: 'tool',
        status: message.toolCall.status,
        title: message.toolCall.toolName,
        toolName: message.toolCall.toolName,
        input: message.toolCall.input,
        result: message.toolCall.result,
        error: message.toolCall.error,
      });
    }
    return blocks;
  };

  const skillTurns = new Map<string, CreatedSkill[]>();
  const skillScopes = new Map<string, string>();
  let skillTurnMessages: ChatMessage[] = [];
  let skillTurnScope = 'initial';
  let liveSkills: CreatedSkill[] = [];
  const sealSkillTurn = (last: boolean) => {
    const skills = collectCreatedSkills([
      ...skillTurnMessages.flatMap(getMessageRunBlocks),
      ...(last ? runBlocks : []),
    ]);
    const owner =
      [...skillTurnMessages]
        .reverse()
        .find((message) => message.role === 'assistant' && !message.interim) ??
      skillTurnMessages.at(-1);
    if (last && hasLiveTail) liveSkills = skills;
    else if (owner && skills.length) {
      skillTurns.set(owner.id, skills);
      skillScopes.set(owner.id, skillTurnScope);
    }
  };
  for (const message of messages) {
    if (message.role === 'user' && !message.midTurnSteer) {
      sealSkillTurn(false);
      skillTurnMessages = [];
      skillTurnScope = message.id;
    } else skillTurnMessages.push(message);
  }
  sealSkillTurn(true);
  const renderSkillReceipts = (skills: CreatedSkill[], turnId: string) =>
    skills.map((skill) => {
      const key = JSON.stringify([sessionId, oriaCoreProfile, turnId, skill.name]);
      return (
        <SkillCreationReceipt
          key={key}
          skill={skill}
          language={language === 'zh' ? 'zh' : 'en'}
          profile={oriaCoreProfile}
          onOpenSkillPreview={onOpenSkillPreview}
          undone={undoneSkills.has(key)}
          onUndone={() => setUndoneSkills((previous) => new Set([...previous, key]))}
          onOpenPreview={
            onNavigateWorkspace
              ? (path) =>
                  onNavigateWorkspace({
                    view: 'file',
                    source: 'manual',
                    artifact: { type: 'file', path },
                  })
              : onOpenPreview
          }
        />
      );
    });

  const submitProposal = proposalDecision.onSubmitDecision;
  const renderProposals = (proposals: Proposal[] | undefined, superseded = false) =>
    submitProposal && proposals?.length ? (
      <div
        className="mx-auto mt-3 w-full max-w-[var(--thread-content-max-width)] space-y-2"
        data-turn-proposals
      >
        {proposals.map((proposal) => (
          <ErrorBoundary key={`${sessionId}:${proposal.id ?? JSON.stringify(proposal)}`}>
            <ProposalCard
              proposal={proposal}
              language={chipLanguage}
              sessionId={sessionId}
              onSubmitDecision={submitProposal}
              disabled={proposalDecision.disabled || hasLiveResponse}
              superseded={superseded}
            />
          </ErrorBoundary>
        ))}
      </div>
    ) : null;

  const artifactWorkspace = proposalApplyWorkspaceRoot ?? selectedProject?.rootPath;
  type TurnOutputs = ReturnType<typeof collectTurnOutputs>;
  type TurnFooter = TurnOutputs & { proposals: Proposal[] };
  const previewTurns = new Map<string, TurnFooter & { ownerId: string }>();
  let livePreview: TurnFooter | undefined;
  let previewTurnMessages: ChatMessage[] = [];
  let previewAnchor = messages[0]?.role === 'assistant' ? messages[0].id : undefined;
  const outcomesByAnchor = new Map<string, TurnOutcome>();
  for (const outcome of [...(turnOutcomeIndex?.all ?? []), turnOutcomeIndex?.latest]) {
    if (outcome?.sessionId === sessionId && !outcome.scope && outcome.anchorMessageId) {
      outcomesByAnchor.set(outcome.anchorMessageId, outcome);
    }
  }
  const sealPreviewTurn = (live: boolean) => {
    const owner =
      [...previewTurnMessages]
        .reverse()
        .find((message) => !message.interim && message.content.trim()) ??
      previewTurnMessages.at(-1);
    const texts = previewTurnMessages.flatMap((message) => [
      ...(message.turnSegments ?? []).flatMap((segment) =>
        segment.kind === 'text' ? [segment.text] : []
      ),
      message.content,
    ]);
    if (live) {
      for (const segment of liveTurnSegments ?? []) {
        if (segment.kind === 'text') texts.push(segment.text);
      }
      texts.push(streamingText);
    }
    const paths = texts.flatMap(extractPreviewPaths);
    // Persisted messages and projected segments can describe the same proposal.
    const proposals = new Map<string, Proposal>();
    const proposalPaths = new Set<string>();
    for (const text of new Set(texts)) {
      for (const { proposal } of extractProposalBlocks(text)) {
        proposals.set(proposal.id ?? JSON.stringify(proposal), proposal);
        if (proposal.artifactPath) proposalPaths.add(proposal.artifactPath);
        for (const option of proposal.options ?? []) {
          if (option.artifactPath) proposalPaths.add(option.artifactPath);
        }
      }
    }
    const anchored = previewAnchor ? outcomesByAnchor.get(previewAnchor) : undefined;
    const canonical = live
      ? anchored?.status === 'running'
        ? anchored
        : undefined
      : isTerminalTurnOutcome(anchored)
        ? anchored
        : undefined;
    const legacy = legacyArtifactsToOutcome(
      sessionId,
      owner?.id ?? 'live',
      previewTurnMessages.flatMap((message) =>
        extractOutputArtifacts(message.content, getMessageRunBlocks(message))
      )
    );
    if (!canonical && !legacy && !paths.length && !proposals.size) return;
    const merged =
      canonical && legacy
        ? {
            ...canonical,
            outputs: [...canonical.outputs, ...legacy.outputs],
            changes: canonical.changes ?? legacy.changes,
          }
        : (canonical ?? legacy);
    const turn = {
      ...collectTurnOutputs(
        merged,
        paths,
        [...proposalPaths],
        sessionId,
        owner?.id ?? 'live',
        artifactWorkspace
      ),
      proposals: [...proposals.values()],
    };
    if (live) livePreview = turn;
    else if (!owner && previewAnchor && canonical) {
      previewTurns.set(previewAnchor, { ...turn, ownerId: previewAnchor });
    }
    for (const message of previewTurnMessages)
      previewTurns.set(message.id, { ...turn, ownerId: live ? '' : owner!.id });
  };
  for (const message of messages) {
    if (message.role === 'user' && !message.midTurnSteer) {
      sealPreviewTurn(false);
      previewTurnMessages = [];
      previewAnchor = message.id;
    } else if (message.role === 'assistant') previewTurnMessages.push(message);
  }
  // Never steal artifacts from an already-completed previous assistant turn into
  // the live tail of a new streaming turn. Seal completed turns first so each
  // artifact stays anchored to the turn that produced it.
  if (hasLiveTail && previewTurnMessages.length > 0 && !previewTurnMessages.at(-1)?.interim) {
    sealPreviewTurn(false);
    previewTurnMessages = [];
  }
  sealPreviewTurn(hasLiveTail);

  const chipLanguage = language === 'zh' ? 'zh' : 'en';
  const renderMessageRow = (message: ChatMessage) => {
    // Closure reads suppressedOriaCoreMessageIds after it is initialized (call-time).
    if (isInternalOriaCoreCallback(message) || suppressedOriaCoreMessageIds.has(message.id)) {
      return null;
    }
    const decision = message.role === 'user' ? userProposalDecision(message.content) : null;
    const receiptTurn = receiptTurns.get(message.id)!;
    const messageIndex = messages.indexOf(message);
    const hasNewerUserMessage = messageIndex < latestUserMessageIndex;
    const messageRunBlocks = getMessageRunBlocks(message);
    const messageSubagentGroups = (subagentActivityGroups ?? []).filter(
      (group) => group.anchorMessageId === message.id
    );
    const messageHasContent = message.content.trim().length > 0;
    const previewTurn = previewTurns.get(message.id);
    const canonicalOutcome =
      previewTurn?.ownerId === message.id
        ? outcomesByAnchor.get(message.role === 'user' ? message.id : receiptTurn)
        : undefined;
    const processHasError = canonicalOutcome
      ? canonicalOutcome.status === 'error'
      : messageRunBlocks.some((block) => block.error || block.status === 'error');
    const processStatus =
      canonicalOutcome?.status === 'cancelled'
        ? 'cancelled'
        : processHasError
          ? 'error'
          : 'complete';
    const failedBlock = processHasError
      ? messageRunBlocks.findLast((block) => block.error || block.status === 'error')
      : undefined;
    const failureReason = failedBlock?.approvalGate
      ? processAttention([failedBlock], chipLanguage)
      : failedBlock
        ? redactRunActivityText(failedBlock.error || failedBlock.result || failedBlock.title)
            .trim()
            .split('\n', 1)[0]
            ?.slice(0, 200)
        : undefined;
    const legacyToolBlocks = messageRunBlocks.filter(
      (block) => block.kind === 'tool' || block.kind === 'terminal'
    );
    // Older messages do not carry event-order segments. Keep their existing
    // thinking-before-tools presentation inside one fold without inventing a timeline.
    const legacyProcessFold = Boolean(
      oriaCoreTurnPresentation &&
      message.role === 'assistant' &&
      !message.interim &&
      !message.turnSegments?.length &&
      (message.thinking?.text || legacyToolBlocks.length > 1)
    );
    const messageOutcome = previewTurn?.ownerId === message.id ? previewTurn.outcome : undefined;
    const messageFileArtifacts = fileTargetsFromArtifacts([
      ...((previewTurn?.outcome ?? messageOutcome)?.outputs ?? []),
      ...(previewTurn?.explicitPreviews ?? []),
    ]);
    // Inline file links in the message body already show the file once; drop
    // the matching pills rendered right below the same message.
    const inlinePaths =
      message.role === 'assistant' && messageHasContent
        ? inlineFileIdentities(message.content, artifactWorkspace)
        : undefined;
    const sameTurnPrior = (() => {
      const idx = messages.findIndex((m) => m.id === message.id);
      const parts: string[] = [];
      for (let i = idx - 1; i >= 0; i -= 1) {
        const m = messages[i];
        if (!m) continue;
        if (m.role === 'user' && !m.midTurnSteer) break;
        if (m.role === 'assistant') parts.push(m.content);
      }
      return parts.reverse().join('\n');
    })();
    // Completed Oria Core: the execution log follows the final body and files.
    // Final answer is always the message bubble outside the process block.
    // Gate on THIS message being live — not global isResponding — so a prior turn
    // keeps its final body outside the fold while the next turn streams.
    const oriaCoreCompletedTimeline = shouldUseOriaCoreCompletedTimeline({
      oriaCoreTurnPresentation: Boolean(oriaCoreTurnPresentation),
      hasTurnSegments: Boolean(message.turnSegments && message.turnSegments.length > 0),
      interim: message.interim,
    });
    const { processSegs: oriaCoreProcessSegsRaw } = oriaCoreCompletedTimeline
      ? splitProcessAndFinalSegments(message.turnSegments ?? [], message.content)
      : { processSegs: message.turnSegments ?? [] };
    // Continue 1..N across text segments inside the process timeline (and hydrate).
    const oriaCoreProcessSegs = withContinuedListNumbering(oriaCoreProcessSegsRaw);
    const useLatestRunBlocks =
      messageRunBlocks.length === 0 &&
      !isResponding &&
      message.id === latestAssistantMessageId &&
      messageIndex >= latestUserMessageIndex;
    const timelineRunBlocks = useLatestRunBlocks ? runBlocks : messageRunBlocks;
    const processToolIds = new Set(
      oriaCoreProcessSegs.flatMap((segment) => (segment.kind === 'tools' ? segment.toolIds : []))
    );
    const processTools = legacyProcessFold
      ? legacyToolBlocks
      : timelineRunBlocks.filter((block) => processToolIds.has(block.id));
    const unsafeProcess = [...timelineRunBlocks, ...legacyToolBlocks].some((block) => {
      if (
        block.error ||
        ('exitCode' in block && typeof block.exitCode === 'number' && block.exitCode !== 0) ||
        block.status === 'error' ||
        block.approvalGate ||
        block.kind === 'approval' ||
        block.kind === 'artifact' ||
        block.kind === 'diff'
      )
        return true;
      try {
        const result = JSON.parse(block.result || 'null');
        return typeof result?.exitCode === 'number' && result.exitCode !== 0;
      } catch {
        return false;
      }
    });
    const sandboxProtected =
      messageRunBlocks.some(isControlledExecution) ||
      (useLatestRunBlocks &&
        oriaCoreProcessSegs.some(
          (segment) =>
            segment.kind === 'tools' &&
            timelineRunBlocks.some(
              (block) => segment.toolIds.includes(block.id) && isControlledExecution(block)
            )
        ));
    // Issue #10: a completed process fold owns its finished subagent steps —
    // don't dangle finished chips below the final answer (radar keeps details).
    // Running/needs-attention groups stay visible.
    const completedProcessFold =
      legacyProcessFold ||
      (Boolean(oriaCoreTurnPresentation) &&
        !message.interim &&
        Boolean(message.turnSegments?.length) &&
        oriaCoreProcessSegs.length > 0);
    const visibleSubagentGroups = completedProcessFold
      ? messageSubagentGroups.filter(
          (group) => !group.items.every((item) => item.status === 'done')
        )
      : messageSubagentGroups;
    // Final answer outside the block continues from the last intermediate step.
    const processTextPrior = joinedContinuedProcessText(oriaCoreProcessSegsRaw);
    const listPriorForBubble = [sameTurnPrior, processTextPrior].filter(Boolean).join('\n');
    const displayMessageForBubble =
      message.role === 'assistant' && listPriorForBubble
        ? {
            ...message,
            content: continueOrderedListNumbering(listPriorForBubble, message.content),
          }
        : message;
    const timelineOwnsBody = shouldTimelineOwnBody({
      oriaCoreTurnPresentation: Boolean(oriaCoreTurnPresentation),
      interim: message.interim,
      hasTextSegment: Boolean(
        message.turnSegments && message.turnSegments.some((s) => s.kind === 'text')
      ),
    });
    const shouldRenderMessageBubble = oriaCoreCompletedTimeline
      ? messageHasContent
      : !timelineOwnsBody &&
        (message.role !== 'assistant' ||
          messageHasContent ||
          message.planSteps?.length ||
          messageRunBlocks.length === 0);
    const showCompletedTrace =
      message.role === 'assistant' &&
      !isResponding &&
      message.id === latestAssistantMessageId &&
      messageRunBlocks.length > 0 &&
      !oriaCoreTurnPresentation;
    const messageRowsCopy = {
      processed: i18n.t('chat.messagerows.processed'),
      traceTooltip: i18n.t('chat.messagerows.traceTooltip'),
    };
    const completedTraceLabel = messageRowsCopy.processed;
    const completedTraceCount = i18n.t('chat.messagerows.stepCount', {
      n: String(messageRunBlocks.length),
    });

    const renderMessageRunBlocks = (blocks: RunBlockData[]) =>
      (oriaCoreTurnPresentation
        ? collapseConsecutiveToolBlocks(blocks, language, { includeRunning: true })
        : collapseCompletedRunBlocks(blocks, language)
      ).map((block) => {
        if ('kind' in block && block.kind === 'collapsed') {
          const c = block as CollapsedRunBlockGroup;
          return (
            <ErrorBoundary key={c.id}>
              <CompletedRunBlockGroup group={c}>
                {c.blocks.map((childBlock) =>
                  renderRunBlock(
                    childBlock,
                    language,
                    expandedItemState,
                    activeToolCall,
                    isPendingApproval,
                    onApprove,
                    onReject,
                    approvalPlacements,
                    renderApprovalCard,
                    onSelectDiffFile,
                    onOpenChanges,
                    onNavigateWorkspace,
                    proposalApplyWorkspaceRoot,
                    onExpandedItemChange,
                    highlightedStepId
                  )
                )}
              </CompletedRunBlockGroup>
            </ErrorBoundary>
          );
        }
        return (
          <ErrorBoundary key={(block as RunBlockData).id}>
            {renderRunBlock(
              block as RunBlockData,
              language,
              expandedItemState,
              activeToolCall,
              isPendingApproval,
              onApprove,
              onReject,
              approvalPlacements,
              renderApprovalCard,
              onSelectDiffFile,
              onOpenChanges,
              onNavigateWorkspace,
              proposalApplyWorkspaceRoot,
              onExpandedItemChange,
              highlightedStepId
            )}
          </ErrorBoundary>
        );
      });
    const renderedRunBlocks = renderMessageRunBlocks(
      legacyProcessFold
        ? messageRunBlocks.filter((block) => block.kind !== 'tool' && block.kind !== 'terminal')
        : messageRunBlocks
    );

    if (
      message.role === 'assistant' &&
      !messageHasContent &&
      !message.planSteps?.length &&
      !stepsByAnchor.has(message.id) &&
      messageRunBlocks.length === 0 &&
      !messageOutcome &&
      !message.thinking?.text &&
      !skillTurns.has(message.id) &&
      !(oriaCoreCompletedTimeline && oriaCoreProcessSegs.length > 0)
    ) {
      return null;
    }

    const outputArtifacts = messageOutcome && (
      <OutputArtifacts
        taskSessionId={sessionId}
        outcome={messageOutcome}
        workspaceRoot={artifactWorkspace}
        excludedPaths={previewTurn?.excludedPaths}
        explicitPreviews={previewTurn?.explicitPreviews}
        inlinePaths={inlinePaths}
        language={language === 'zh' ? ('zh' as const) : ('en' as const)}
        selectedProject={selectedProject}
        onOpenPreview={onOpenPreview}
        onNavigateWorkspace={onNavigateWorkspace}
      />
    );
    const turnFooter = (
      <>
        {outputArtifacts}
        {previewTurn?.ownerId === message.id &&
          renderProposals(previewTurn.proposals, hasNewerUserMessage)}
      </>
    );
    const plan = stepsByAnchor.get(message.id);
    const completedSteps = plan?.steps.filter(
      (step) => step.completed && !step.failed && !step.skipped
    ).length;
    const completedLabel =
      plan && completedSteps !== undefined
        ? chipLanguage === 'zh'
          ? `${completedSteps}/${plan.steps.length} 步已完成`
          : `${completedSteps}/${plan.steps.length} steps completed`
        : undefined;
    const resultStatus =
      oriaCoreTurnPresentation && !message.interim && processStatus !== 'complete' ? (
        <p
          data-turn-status={processStatus}
          className="mx-auto w-full max-w-[var(--thread-content-max-width)] text-sm font-medium text-text-200"
        >
          {processStatus === 'cancelled'
            ? chipLanguage === 'zh'
              ? '已停止'
              : 'Stopped'
            : chipLanguage === 'zh'
              ? '需要处理'
              : 'Needs attention'}
          {processHasError && failureReason ? ` · ${failureReason}` : ''}
          {completedLabel ? ` · ${completedLabel}` : ''}
        </p>
      ) : null;
    const checklist = stepsByAnchor.has(message.id) ? (
      <div className="mx-auto w-full max-w-[var(--thread-content-max-width)] px-1">
        <WorkbenchStepsCard
          steps={stepsByAnchor.get(message.id)!.steps}
          language={language}
          isLive={hasLiveResponse && messageIndex > latestUserMessageIndex}
          terminalStatus={
            canonicalOutcome?.status === 'running' ? undefined : canonicalOutcome?.status
          }
          expanded={expandedItemState[`steps:${receiptTurn}`]}
          onExpandedChange={(expanded) => onExpandedItemChange?.(`steps:${receiptTurn}`, expanded)}
          onApply={
            onApplyPlan && stepsByAnchor.get(message.id)?.planMessageId
              ? () => onApplyPlan(stepsByAnchor.get(message.id)!.planMessageId!)
              : undefined
          }
        />
      </div>
    ) : null;
    const row = (
      <div
        data-message-id={message.id}
        data-message-role={message.role}
        ref={(node) => onAssignMessageNode(message.id, node)}
        className={`flex flex-col gap-3 ${highlightedMessageId === message.id ? 'rounded-xl bg-accent/[0.04]' : ''}`}
      >
        {showCompletedTrace && (
          <details
            data-completed-run-trace
            className="group mx-auto w-full max-w-[var(--thread-content-max-width)] rounded-lg text-[11px] text-text-500"
          >
            <summary className="flex cursor-pointer list-none items-center gap-1 rounded-lg px-2 py-1 hover:bg-control/25">
              <span
                aria-hidden="true"
                className="inline-block transition-transform group-open:rotate-90"
              >
                ›
              </span>
              <span>{completedTraceLabel}</span>
              <span className="text-[10px] text-text-600">{completedTraceCount}</span>
            </summary>
            <div className="space-y-1 px-1 pb-1">{renderedRunBlocks}</div>
          </details>
        )}
        {message.role === 'assistant' && resultStatus}
        {shouldRenderMessageBubble && (
          <ErrorBoundary>
            <MessageBubble
              hideProposalDecision={!!decision && receipts.includes(receiptTurn, decision)}
              message={displayMessageForBubble}
              footerBeforeMeta={message.role === 'assistant' ? turnFooter : undefined}
              hoistProposals={Boolean(submitProposal)}
              hidePlanSteps
              hideTimestamp={
                oriaCoreTurnPresentation &&
                (message.role !== 'assistant' || !assistantActionMessageIds.has(message.id))
              }
              language={language}
              expandedItemState={expandedItemState}
              isExecutingPlan={isResponding}
              onOpenPreview={onOpenPreview}
              onEditAndRegenerate={
                message.role === 'user' && hasLiveResponse ? undefined : onEditAndRegenerate
              }
              onApplyPlan={onApplyPlan}
              onExpandedItemChange={onExpandedItemChange}
              onNavigateWorkspace={onNavigateWorkspace}
              onOpenSession={onOpenSession}
              fileArtifacts={messageFileArtifacts}
              sessionId={sessionId}
              onOpenArtifact={handleOpenArtifact}
              onBranchToNewChat={onBranchToNewChat}
              showActions={message.role === 'user' || assistantActionMessageIds.has(message.id)}
            />
          </ErrorBoundary>
        )}
        {visibleSubagentGroups.length > 0 && (
          <div className="mx-auto w-full max-w-[var(--thread-content-max-width)] px-1">
            <SubagentActivityChips
              groups={visibleSubagentGroups}
              language={chipLanguage}
              onOpenSubagent={onOpenSubagent}
            />
          </div>
        )}
        {messageRunBlocks.length > 0 &&
          !showCompletedTrace &&
          !(
            oriaCoreTurnPresentation &&
            message.turnSegments &&
            message.turnSegments.length > 0
          ) && (
            <div className="mx-auto w-full max-w-[var(--thread-content-max-width)] space-y-2.5 px-1">
              {renderedRunBlocks}
            </div>
          )}
        {message.role === 'user' && resultStatus}
        {(!shouldRenderMessageBubble || message.role === 'user') && turnFooter}
        {!completedProcessFold && checklist}
        {oriaCoreTurnPresentation &&
        message.turnSegments &&
        message.turnSegments.length > 0 &&
        !message.interim ? (
          oriaCoreProcessSegs.length > 0 ? (
            <div className="mx-auto w-full max-w-[var(--thread-content-max-width)] px-1">
              <OriaCoreTurnProcessBlock
                elapsedMs={
                  message.thinking?.elapsedMs ?? totalThinkingElapsedMs(oriaCoreProcessSegs)
                }
                toolCount={countToolsInSegments(oriaCoreProcessSegs)}
                forceOpen={unsafeProcess}
                attention={processAttention(processTools, chipLanguage)}
                hasThinking={oriaCoreProcessSegs.some((segment) => segment.kind === 'thinking')}
                sandboxProtected={sandboxProtected}
                language={chipLanguage}
              >
                {checklist}
                <OriaCoreTurnTimeline
                  segments={oriaCoreProcessSegs}
                  runBlocks={timelineRunBlocks}
                  language={language}
                  isResponding={false}
                  skipSealedText={false}
                  hoistProposals={Boolean(submitProposal)}
                  fileArtifacts={messageFileArtifacts}
                  sessionId={sessionId}
                  onOpenArtifact={handleOpenArtifact}
                  renderRunBlock={renderProcessRunBlock}
                  canGroupTool={canGroupProcessTool}
                  foldCompletedProcess={false}
                />
              </OriaCoreTurnProcessBlock>
            </div>
          ) : null
        ) : legacyProcessFold ? (
          <div className="mx-auto w-full max-w-[var(--thread-content-max-width)] px-1">
            <OriaCoreTurnProcessBlock
              elapsedMs={message.thinking?.elapsedMs}
              hasThinking={Boolean(message.thinking?.text)}
              toolCount={legacyToolBlocks.length}
              forceOpen={unsafeProcess}
              attention={processAttention(processTools, chipLanguage)}
              sandboxProtected={sandboxProtected}
              language={chipLanguage}
            >
              {checklist}
              {message.thinking?.text ? (
                <ThinkingBlock
                  disclosureId="thinking:legacy"
                  text={message.thinking.text}
                  isThinking={false}
                  elapsedMs={message.thinking.elapsedMs}
                  language={chipLanguage}
                />
              ) : null}
              <OriaCoreToolRows
                blocks={legacyToolBlocks}
                language={language}
                renderRunBlock={renderProcessRunBlock}
                canGroupTool={canGroupProcessTool}
              />
            </OriaCoreTurnProcessBlock>
          </div>
        ) : message.thinking && message.thinking.text ? (
          <div>
            <ThinkingBlock
              text={message.thinking.text}
              isThinking={false}
              elapsedMs={message.thinking.elapsedMs}
              language={chipLanguage}
            />
          </div>
        ) : null}

        {skillTurns.has(message.id) && (
          <div className="mx-auto w-full max-w-[var(--thread-content-max-width)] space-y-1 px-1">
            {renderSkillReceipts(skillTurns.get(message.id)!, skillScopes.get(message.id)!)}
          </div>
        )}
      </div>
    );
    return (
      <ProposalDecisionContext.Provider
        key={message.id}
        value={{ ...proposalDecision, superseded: hasNewerUserMessage }}
      >
        <ProposalReceiptTurn.Provider value={receipts.scope(receiptTurn)}>
          <TurnDisclosureScope.Provider value={disclosureTurns.get(receiptTurn)}>
            {row}
          </TurnDisclosureScope.Provider>
        </ProposalReceiptTurn.Provider>
      </ProposalDecisionContext.Provider>
    );
  };

  // Structural interleave: projection event-order array is the only source.
  // Never synthesize a fake timeline from flattened thinking/tools/texts.
  const effectiveLiveSegments: OriaCoreTurnSegment[] | null = liveTurnSegments ?? null;

  const suppressedOriaCoreMessageIds = computeSuppressedOriaCoreMessageIds(
    messages,
    oriaCoreTurnPresentation,
    isResponding
  );

  const listContext = (() => {
    const parts: string[] = [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (!m) continue;
      if (m.role === 'user' && !m.midTurnSteer) break;
      if (m.role === 'assistant') parts.push(m.content);
    }
    return parts.reverse().join('\n');
  })();
  const displayStreamingText = continueOrderedListNumbering(
    listContext,
    visibleStreamingMarkdown(streamingText)
  );
  const hasStreamingText = displayStreamingText.trim().length > 0;

  // Render live run blocks in real event order after removing refresh-only status
  // blocks. The run header/progress popover owns those short-lived states; this
  // trace keeps durable events the user may need to inspect later.
  const renderLiveBlockList = (blocks: RunBlockData[]) =>
    collapseConsecutiveToolBlocks(blocks, language, { includeRunning: true }).map((block) => {
      if ('kind' in block && block.kind === 'collapsed') {
        const c = block as CollapsedRunBlockGroup;
        return (
          <ErrorBoundary key={c.id}>
            <CompletedRunBlockGroup group={c}>
              {c.blocks.map((childBlock) =>
                renderRunBlock(
                  childBlock,
                  language,
                  expandedItemState,
                  activeToolCall,
                  isPendingApproval,
                  onApprove,
                  onReject,
                  approvalPlacements,
                  renderApprovalCard,
                  onSelectDiffFile,
                  onOpenChanges,
                  onNavigateWorkspace,
                  proposalApplyWorkspaceRoot,
                  onExpandedItemChange,
                  highlightedStepId
                )
              )}
            </CompletedRunBlockGroup>
          </ErrorBoundary>
        );
      }
      const liveBlock = block as RunBlockData;
      return (
        <ErrorBoundary key={liveBlock.id}>
          {renderRunBlock(
            liveBlock,
            language,
            expandedItemState,
            activeToolCall,
            isPendingApproval,
            onApprove,
            onReject,
            approvalPlacements,
            renderApprovalCard,
            onSelectDiffFile,
            onOpenChanges,
            onNavigateWorkspace,
            proposalApplyWorkspaceRoot,
            onExpandedItemChange,
            highlightedStepId
          )}
        </ErrorBoundary>
      );
    });

  // Codex-style interleave: order-sorted run blocks are split around the model
  // response. Blocks emitted before the model began (reads, commands, etc.)
  // render above the streaming answer; blocks emitted after it (tools the model
  // called mid-response) render below — matching Codex's true event order. The
  // model block itself is excluded because the live `streamingText` IS its body.
  const liveBlocks = runBlocks.filter((b) => b.status !== 'pending');
  const liveModelIdx = liveBlocks.findIndex((b) => b.kind === 'model' || b.kind === 'fallback');
  // Split around the model step (its body is the live streamingText), then drop
  // refresh-only narration so only real activity renders.
  const liveBlocksBefore = (
    liveModelIdx >= 0 ? liveBlocks.slice(0, liveModelIdx) : liveBlocks
  ).filter(shouldShowRunBlockInMainOutput);
  const liveBlocksAfter = (liveModelIdx >= 0 ? liveBlocks.slice(liveModelIdx + 1) : []).filter(
    shouldShowRunBlockInMainOutput
  );
  const latestOutcome = previewAnchor ? outcomesByAnchor.get(previewAnchor) : undefined;
  const liveFileArtifacts = fileTargetsFromArtifacts(
    latestOutcome && latestOutcome.status === 'running' ? latestOutcome.outputs : []
  );

  const streamingNode = (
    <div className="min-h-6 task-canvas-assistant-turn">
      {hasStreamingText ? (
        <>
          <StreamingText
            text={displayStreamingText}
            hoistProposals={Boolean(submitProposal)}
            isStreaming={true}
            language={language}
            fileArtifacts={liveFileArtifacts}
            onOpenFile={(path) => {
              if (onNavigateWorkspace) {
                onNavigateWorkspace({
                  view: 'file',
                  source: 'manual',
                  artifact: { type: 'file', path },
                });
                return;
              }
              onOpenPreview?.(path);
            }}
            sessionId={sessionId}
            onOpenArtifact={handleOpenArtifact}
          />
          {streamingSource &&
            streamingSource !== 'newcc-native' &&
            sourceLabels[streamingSource] && (
              <span
                className={
                  'mt-2 inline-block rounded-full border px-1.5 py-0.5 text-[10px] ' +
                  sourceLabels[streamingSource].className
                }
              >
                {copy[sourceLabels[streamingSource].key]}
              </span>
            )}
        </>
      ) : (
        <ShimmerMessage className="py-1" />
      )}
    </div>
  );

  return (
    <PreviewArtifactHoistContext.Provider value={true}>
      <div
        className={windowingEnabled ? 'relative flex-1' : 'flex flex-1 flex-col gap-6'}
        style={windowingEnabled ? { height: totalHeight } : undefined}
        data-message-windowing={windowingEnabled ? 'true' : 'false'}
      >
        {windowingEnabled
          ? windowedRows.map(({ message, index: _index, offsetTop }) => {
              const row = renderMessageRow(message);
              if (!row) return null;
              return (
                <div
                  key={message.id}
                  className="absolute left-0 right-0"
                  style={{ transform: 'translateY(' + offsetTop + 'px)' }}
                >
                  {row}
                </div>
              );
            })
          : messages.map((message) => renderMessageRow(message))}

        {/* Oria Core keeps a live tail after sealed interim segments. Other shells
          retain their finalized-message handoff guard. */}
        {/* Oria Core live timeline must mount even when message windowing is on. */}
        {isResponding &&
          (oriaCoreTurnPresentation ||
            (!windowingEnabled && messages[messages.length - 1]?.role !== 'assistant')) && (
            <TurnDisclosureScope.Provider
              value={previewAnchor && disclosureTurns.get(previewAnchor)}
            >
              <article
                className="mx-auto mt-2 w-full max-w-[var(--thread-content-max-width)]"
                data-live-assistant-turn
                data-live-seg-count={effectiveLiveSegments?.length ?? 0}
                data-live-timeline={oriaCoreTurnPresentation ? '1' : '0'}
              >
                <div className="min-w-0 space-y-3 px-1 text-text-200">
                  <WorkbenchStepsCard
                    steps={liveSteps}
                    waitingForInput={isPendingApproval}
                    language={language}
                    isLive
                    expanded={expandedItemState[`steps:${previewAnchor}`]}
                    onExpandedChange={(expanded) =>
                      onExpandedItemChange?.(`steps:${previewAnchor}`, expanded)
                    }
                  />
                  {/* High-signal narrative line: what the agent is doing right now */}
                  {liveSteps.length === 0 &&
                  !isPendingApproval &&
                  runThreadView?.hasActivity &&
                  !(
                    isResponding &&
                    [...liveBlocksBefore, ...liveBlocksAfter].some(
                      (b) => b.kind === 'tool' || b.kind === 'terminal'
                    )
                  ) ? (
                    <div>
                      <RunNarrativeHeader
                        threadView={runThreadView}
                        language={language}
                        isRunning={isResponding}
                        onOpenProgress={onOpenProgress}
                      />
                    </div>
                  ) : null}
                  {/* Oria Core chronological timeline: thinking | text | tools in event order.
                  Text sealed as interim bubbles is skipped here (skipSealedText); live
                  streamingText is the open tail. Completed process stages fold together. */}
                  {oriaCoreTurnPresentation ? (
                    <OriaCoreTurnTimeline
                      segments={effectiveLiveSegments ?? []}
                      runBlocks={runBlocks}
                      language={language}
                      isResponding={isResponding}
                      liveThinkingStartedAt={liveThinkingStartedAt}
                      waitingForInput={isPendingApproval}
                      skipSealedText={false}
                      hoistProposals={Boolean(submitProposal)}
                      fileArtifacts={liveFileArtifacts}
                      onOpenFile={(path) => {
                        if (onNavigateWorkspace) {
                          onNavigateWorkspace({
                            view: 'file',
                            source: 'manual',
                            artifact: { type: 'file', path },
                          });
                          return;
                        }
                        onOpenPreview?.(path);
                      }}
                      sessionId={sessionId}
                      onOpenArtifact={handleOpenArtifact}
                      renderRunBlock={renderProcessRunBlock}
                      canGroupTool={canGroupProcessTool}
                    />
                  ) : (
                    <>
                      {liveBlocksBefore.length > 0 && (
                        <div className="space-y-2.5">{renderLiveBlockList(liveBlocksBefore)}</div>
                      )}
                      {oriaCoreTurnPresentation && isResponding ? (
                        <div>
                          <ThinkingBlock
                            text={liveThinkingText ?? ''}
                            isThinking
                            startedAt={liveThinkingStartedAt}
                            language={chipLanguage}
                          />
                        </div>
                      ) : liveThinkingText ? (
                        <div>
                          <ThinkingBlock
                            text={liveThinkingText}
                            isThinking
                            language={chipLanguage}
                          />
                        </div>
                      ) : null}
                      {streamingNode}
                      {liveBlocksAfter.length > 0 && (
                        <div className="space-y-2.5">{renderLiveBlockList(liveBlocksAfter)}</div>
                      )}
                    </>
                  )}
                  {liveSubagentActivity && liveSubagentActivity.items.length > 0 && (
                    <div>
                      <SubagentActivityChips
                        groups={[liveSubagentActivity]}
                        language={chipLanguage}
                        onOpenSubagent={onOpenSubagent}
                      />
                    </div>
                  )}
                  {livePreview && (
                    <OutputArtifacts
                      taskSessionId={sessionId}
                      outcome={livePreview.outcome}
                      workspaceRoot={artifactWorkspace}
                      excludedPaths={livePreview.excludedPaths}
                      explicitPreviews={livePreview.explicitPreviews}
                      language={chipLanguage}
                      selectedProject={selectedProject}
                      onOpenPreview={onOpenPreview}
                      onNavigateWorkspace={onNavigateWorkspace}
                    />
                  )}
                  {/* B8 批3：底部固定内容行（todo plan + diff pill，Codex Ma 锚点，契约 §6.3）。
                渲染门见 CodexInProgressPillRow（宿主未发 plan → todo pill 不亮）。
                行为映射（R2）：Codex 单文件行点击 → NC 统一走 Changes 视图（TurnDiffCard 先例）。 */}
                  <CodexInProgressPillRow
                    runBlocks={runBlocks}
                    showPlan={liveSteps.length === 0}
                    language={chipLanguage}
                    delayMount
                    onOpenChanges={(filePath) => {
                      if (filePath && onNavigateWorkspace) {
                        onNavigateWorkspace(
                          changesTargetForFile(filePath, { source: 'run-block' })
                        );
                        return;
                      }
                      onOpenChanges?.();
                    }}
                  />
                  <ProposalReceiptTurn.Provider
                    value={receipts.scope(messages[latestUserMessageIndex]?.id ?? 'initial')}
                  >
                    {renderProposals(livePreview?.proposals)}
                  </ProposalReceiptTurn.Provider>
                  {liveSkills.length > 0 && (
                    <div className="space-y-2.5">
                      {renderSkillReceipts(liveSkills, skillTurnScope)}
                    </div>
                  )}
                </div>
              </article>
            </TurnDisclosureScope.Provider>
          )}

        {/* Stray running tool call (not covered by run activity) */}
        {!windowingEnabled && !isResponding && activeToolCall && (
          <div className="mt-2 mx-auto w-full max-w-[var(--thread-content-max-width)] px-1">
            {renderRunBlock(
              {
                id: 'active-tool-' + activeToolCall.toolName,
                kind: 'tool',
                status: 'running',
                title: String(activeToolCall.toolName),
                input: toRecord(activeToolCall.input),
              },
              language,
              expandedItemState,
              activeToolCall,
              isPendingApproval,
              onApprove,
              onReject,
              approvalPlacements,
              renderApprovalCard,
              onSelectDiffFile,
              onOpenChanges,
              onNavigateWorkspace,
              proposalApplyWorkspaceRoot,
              onExpandedItemChange
            )}
          </div>
        )}
      </div>
    </PreviewArtifactHoistContext.Provider>
  );
}

export function computeSuppressedOriaCoreMessageIds(
  messages: ChatMessage[],
  oriaCoreTurnPresentation: boolean,
  isResponding: boolean
): Set<string> {
  const ids = new Set(messages.filter(isInternalOriaCoreCallback).map((message) => message.id));
  if (!oriaCoreTurnPresentation) return ids;
  // Hydrated history keeps durable intermediate rows, while each final owns
  // their ordered process in its turnSegments. Suppress EVERY absorbed interim
  // row of such turns — thinking-only/tool-only rows have no text segment to
  // reference them, so track them by turn instead of by segment.messageId.
  let turnInterimIds: string[] = [];
  let turnHasSegments = false;
  const sealTurn = () => {
    if (turnHasSegments) for (const id of turnInterimIds) ids.add(id);
    turnInterimIds = [];
    turnHasSegments = false;
  };
  for (const message of messages) {
    if (ids.has(message.id)) continue;
    if (message.role === 'user' && !message.midTurnSteer) {
      sealTurn();
      continue;
    }
    if (message.role !== 'assistant') continue;
    if (message.interim) {
      turnInterimIds.push(message.id);
      continue;
    }
    if (message.turnSegments?.length) turnHasSegments = true;
    for (const segment of message.turnSegments ?? []) {
      if (
        segment.kind === 'text' &&
        segment.interim &&
        segment.messageId &&
        segment.messageId !== message.id
      ) {
        ids.add(segment.messageId);
      }
    }
  }
  sealTurn();
  // Only the current live timeline replaces trailing assistant rows. A
  // completed plain answer has no replacement timeline, even when an earlier
  // user turn has process segments. Completed timelines suppress only the
  // intermediate message IDs they explicitly own above.
  if (!isResponding) return ids;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m) continue;
    if (ids.has(m.id)) continue;
    if (m.role === 'user' && !m.midTurnSteer) break;
    if (m.role === 'assistant') {
      ids.add(m.id);
    }
  }
  return ids;
}
