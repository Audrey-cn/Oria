import { Children, memo, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  Brain,
  CheckCircle2,
  ChevronDown,
  Circle,
  Loader2,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { AppSettings } from '../../../types';
import type { RunBlock as RunBlockData, RunBlockStatus } from '../../../entities/run';
import { runBlockSummary, runBlockTitle } from '../../../entities/run';
import { displayText } from '../../../shared/utils';
import { useAppStore } from '../../../stores/useAppStore';
import { StructuredValueBlock } from '../../../shared/ui';
import { WebSearchResults, parseWebSearchResults } from './WebSearchResults';
import { ShimmerLine } from '../../../shared/ui';
import { sourceLabels } from '../../../shared/ui';
import { PatchSummaryList } from '../../../widgets/diff-viewer';
import { DiffViewer } from '../../../widgets/diff-viewer';
import { changesTargetForFile, type WorkspaceTarget } from './workspaceNavigation';
import { getProposalApplyAvailability, getProposalApplyOptions } from './proposalReviewModel';
import { AdvisoryRunCard } from './AdvisoryRunCard';

interface RunBlockProps {
  block: RunBlockData;
  language: AppSettings['language'];
  expanded?: boolean;
  isPendingApproval?: boolean;
  onApprove?: () => void;
  onReject?: () => void;
  approvalContent?: ReactNode;
  onSelectDiffFile?: (filePath: string) => void;
  onOpenChanges?: () => void;
  onNavigateWorkspace?: (target: WorkspaceTarget) => void;
  onExpandedChange?: (expanded: boolean) => void;
  proposalApplyWorkspaceRoot?: string;
  /** Transient highlight when this step is the scroll-to-step focus target. */
  highlighted?: boolean;
}

const statusIcons: Record<RunBlockStatus, typeof Circle> = {
  pending: Circle,
  running: Loader2,
  complete: CheckCircle2,
  error: XCircle,
};

const statusClasses: Record<RunBlockStatus, string> = {
  pending: 'text-text-400',
  running: 'text-accent/80 animate-spin',
  complete: 'text-text-400',
  error: 'text-danger',
};

const labels = {
  zh: {
    pending: '等待',
    running: '进行中',
    complete: '完成',
    error: '失败',
    input: '输入',
    result: '结果',
    details: '详情',
    summary: '摘要',
    changes: '变更',
    filesChanged: '个文件变更',
    diff: '代码对比',
    expanded: '收起',
    collapsed: '展开',
    sourceWebSearch: '网络搜索',
    sourceCodeSearch: '代码搜索',
    sourceFileRead: '文件读取',
    sourceTerminal: '终端',
    sourceMcpTool: 'MCP 工具',
    proposalMemory: '记忆提案',
    proposalSkill: '技能提案',
    proposalScope: '范围',
    proposalName: '名称',
    proposalReason: '理由',
    proposalContent: '内容',
    proposalApprove: '批准',
    proposalReject: '拒绝',
    proposalArchive: '归档',
    proposalApply: '应用',
    proposalApplying: '应用中',
    proposalApproved: '已批准，可手动应用',
    proposalApplied: '已应用',
    proposalAppliedTo: '已应用到',
    proposalApplyNeedsWorkspace: '需要先绑定项目后才能应用到项目记忆',
    proposalApplyUnsupported: '这个提案暂不支持直接应用',
    proposalApplyFailed: '应用失败，请稍后重试',
    proposalRejected: '已拒绝',
    proposalArchived: '已归档',
    proposalNoWrite: '先审阅提案；批准后可由你手动应用，不会自动写入。',
  },
  en: {
    pending: 'Pending',
    running: 'Running',
    complete: 'Done',
    error: 'Failed',
    input: 'Input',
    result: 'Result',
    details: 'Details',
    summary: 'Summary',
    changes: 'Changes',
    filesChanged: 'files changed',
    diff: 'Diff',
    expanded: 'Collapse',
    collapsed: 'Expand',
    sourceWebSearch: 'Web search',
    sourceCodeSearch: 'Code search',
    sourceFileRead: 'File read',
    sourceTerminal: 'Terminal',
    sourceMcpTool: 'MCP tool',
    proposalMemory: 'Memory proposal',
    proposalSkill: 'Skill proposal',
    proposalScope: 'Scope',
    proposalName: 'Name',
    proposalReason: 'Reason',
    proposalContent: 'Content',
    proposalApprove: 'Approve',
    proposalReject: 'Reject',
    proposalArchive: 'Archive',
    proposalApply: 'Apply',
    proposalApplying: 'Applying',
    proposalApproved: 'Approved, ready to apply manually',
    proposalApplied: 'Applied',
    proposalAppliedTo: 'Applied to',
    proposalApplyNeedsWorkspace: 'Select a project before applying project memory',
    proposalApplyUnsupported: 'This proposal cannot be applied directly yet',
    proposalApplyFailed: 'Apply failed. Please try again.',
    proposalRejected: 'Rejected',
    proposalArchived: 'Archived',
    proposalNoWrite: 'Review the proposal first. It will only write after you apply it.',
  },
} as const;

type ProposalReviewStatus = 'approved' | 'rejected' | 'archived' | 'applied' | null;
type ProposalDecision = Exclude<ProposalReviewStatus, 'applied' | null>;

interface ProposalLedgerApi {
  record: (input: {
    sessionId: string;
    runId?: string;
    stepId?: string;
    kernelId?: string;
    kind: 'memory' | 'skill';
    scope?: 'user' | 'project' | 'kernel';
    name?: string;
    content: string;
    reason?: string;
  }) => Promise<{
    id: string;
    status: 'pending' | Exclude<ProposalReviewStatus, null>;
    appliedTarget?: string;
  }>;
  decide: (
    id: string,
    decision: ProposalDecision
  ) => Promise<{ id: string; status: 'pending' | Exclude<ProposalReviewStatus, null> }>;
  apply: (
    id: string,
    options?: { workspaceRoot?: string }
  ) => Promise<{
    id: string;
    status: 'pending' | Exclude<ProposalReviewStatus, null>;
    appliedTarget?: string;
  }>;
}

const PROPOSAL_DECISION_STORAGE_KEY = 'new-cc:proposal-decisions:v1';

function proposalLedgerApi(): ProposalLedgerApi | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.electronAPI?.proposalLedger as ProposalLedgerApi | undefined;
}

function readProposalDecisions(): Record<string, Exclude<ProposalReviewStatus, null>> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PROPOSAL_DECISION_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, Exclude<ProposalReviewStatus, null>>)
      : {};
  } catch {
    return {};
  }
}

function readProposalDecision(blockId: string): ProposalReviewStatus {
  const decision = readProposalDecisions()[blockId];
  if (
    decision === 'approved' ||
    decision === 'rejected' ||
    decision === 'archived' ||
    decision === 'applied'
  ) {
    return decision;
  }
  return null;
}

function writeProposalDecision(blockId: string, decision: Exclude<ProposalReviewStatus, null>) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PROPOSAL_DECISION_STORAGE_KEY,
      JSON.stringify({
        ...readProposalDecisions(),
        [blockId]: decision,
      })
    );
  } catch {
    // Best-effort only. Proposal review should not fail the run UI.
  }
}

type ApprovalReceiptDecision = 'once' | 'session' | 'always' | 'deny' | 'allowed' | 'resolved';

const approvalReceiptLabels = {
  zh: {
    once: '已允许一次',
    session: '已在本次会话允许',
    always: '已始终允许',
    deny: '已拒绝',
    allowed: '已允许',
    resolved: '已处理',
    command: '命令',
    path: '路径',
    cwd: '工作目录',
    decision: '决定',
    details: '确认详情',
  },
  en: {
    once: 'Allowed once',
    session: 'Allowed for session',
    always: 'Always allowed',
    deny: 'Denied',
    allowed: 'Allowed',
    resolved: 'Resolved',
    command: 'Command',
    path: 'Path',
    cwd: 'Working directory',
    decision: 'Decision',
    details: 'Approval details',
  },
} as const;

function approvalReceiptStorageKey(blockId: string) {
  return `new-cc:approval-receipt-expanded:v1:${blockId}`;
}

function approvalReceiptExpanded(blockId: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(approvalReceiptStorageKey(blockId)) === 'true';
  } catch {
    return false;
  }
}

function saveApprovalReceiptExpanded(blockId: string, expanded: boolean) {
  if (typeof window === 'undefined') return;
  try {
    if (expanded) window.localStorage.setItem(approvalReceiptStorageKey(blockId), 'true');
    else window.localStorage.removeItem(approvalReceiptStorageKey(blockId));
  } catch {
    // Expansion is a local preference; unavailable storage must not block a receipt.
  }
}

function approvalDecision(value: unknown): ApprovalReceiptDecision | undefined {
  if (value === true) return 'allowed';
  if (value === false) return 'deny';
  if (typeof value !== 'string') return undefined;
  switch (value.trim().toLowerCase().replace(/[ -]+/g, '_')) {
    case 'once':
    case 'allow_once':
    case 'approved_once':
      return 'once';
    case 'session':
    case 'allow_session':
    case 'approved_session':
      return 'session';
    case 'always':
    case 'allow_always':
    case 'approved_always':
      return 'always';
    case 'deny':
    case 'denied':
    case 'reject':
    case 'rejected':
      return 'deny';
    case 'allow':
    case 'allowed':
    case 'approved':
      return 'allowed';
    default:
      return undefined;
  }
}

function approvalReceiptFields(block: RunBlockData) {
  // Some archived kernels store the decision in JSON output. Read only the
  // documented display fields; never pass an approval payload to the raw viewer.
  let output: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(block.result ?? 'null');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      output = parsed as Record<string, unknown>;
    }
  } catch {
    // Plain output is accepted only when it is an exact known decision below.
  }
  const input = block.input ?? {};
  const text = (...values: unknown[]) =>
    values
      .find((value): value is string => typeof value === 'string' && Boolean(value.trim()))
      ?.trim();
  const decision =
    [
      input.choice,
      input.decision,
      input.approvalStatus,
      input.approval_status,
      input.status,
      output.choice,
      output.decision,
      output.status,
      block.result,
      block.error,
      input.approved,
      output.approved,
    ]
      .map(approvalDecision)
      .find(Boolean) ?? 'resolved';
  return {
    decision,
    command: text(input.command, input.cmd, output.command),
    path: text(input.path, input.filePath, input.file_path, output.path),
    cwd: text(input.cwd, output.cwd),
  };
}

function ResolvedApprovalReceipt({
  block,
  language,
  onExpandedChange,
  highlighted,
}: RunBlockProps) {
  const [isExpanded, setIsExpanded] = useState(() => approvalReceiptExpanded(block.id));
  const detailsId = useId();
  const locale = language === 'zh' ? 'zh' : 'en';
  const t = approvalReceiptLabels[locale];
  const fields = approvalReceiptFields(block);
  const decision = t[fields.decision];
  const target = fields.command || fields.path;
  const ReceiptIcon = fields.decision === 'deny' ? XCircle : CheckCircle2;
  return (
    <div
      data-run-block
      data-run-block-kind="approval"
      data-run-block-status={block.status}
      data-run-step-id={block.id}
      className={`overflow-hidden rounded-lg ${highlighted ? 'ring-1 ring-accent/40' : ''}`}
    >
      <button
        type="button"
        aria-label={isExpanded ? labels[locale].expanded : labels[locale].collapsed}
        aria-expanded={isExpanded}
        aria-controls={detailsId}
        onClick={() => {
          const next = !isExpanded;
          setIsExpanded(next);
          saveApprovalReceiptExpanded(block.id, next);
          onExpandedChange?.(next);
        }}
        className="flex min-h-8 w-full items-center gap-2 px-2.5 py-1 text-left text-xs text-text-400"
      >
        <ReceiptIcon size={14} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          {decision}
          {target ? ` · ${target.replace(/\s+/g, ' ')}` : ''}
        </span>
        <ChevronDown size={12} className={`shrink-0 ${isExpanded ? '' : '-rotate-90'}`} />
      </button>
      {isExpanded && (
        <div
          id={detailsId}
          role="region"
          aria-label={t.details}
          className="space-y-1 border-t border-border-subtle px-8 py-2 text-xs text-text-400"
        >
          {(['command', 'path', 'cwd'] as const).map((field) =>
            fields[field] ? (
              <div key={field}>
                <span className="text-text-500">{t[field]}: </span>
                <span className="whitespace-pre-wrap break-words font-mono">{fields[field]}</span>
              </div>
            ) : null
          )}
          <div>
            <span className="text-text-500">{t.decision}: </span>
            {decision}
          </div>
        </div>
      )}
    </div>
  );
}

function inferToolSource(toolName: string): keyof typeof sourceLabels | null {
  const lower = toolName.toLowerCase();
  if (
    lower.includes('web_search') ||
    lower.includes('websearch') ||
    lower.includes('search-web') ||
    lower.includes('browser_search')
  )
    return 'web-search';
  if (
    lower.includes('code_search') ||
    lower.includes('codesearch') ||
    lower.includes('grep') ||
    lower.includes('ripgrep')
  )
    return 'code-search';
  if (
    lower.includes('read_file') ||
    lower.includes('readfile') ||
    lower.includes('file_read') ||
    lower.includes('cat')
  )
    return 'file-read';
  if (
    lower.includes('terminal') ||
    lower.includes('bash') ||
    lower.includes('shell') ||
    lower.includes('exec')
  )
    return 'terminal';
  if (lower.startsWith('mcp_') || lower.includes('mcp-')) return 'mcp-tool';
  return null;
}

function parseDiffFileLine(line: string): string | undefined {
  const match = line.match(/^(added|modified|deleted|renamed|untracked):\s+(.+)$/);
  return match?.[2]?.trim();
}

/**
 * Codex-style inline terminal output: a dark, monospace, scrollable pane that
 * preserves whitespace and auto-scrolls to the latest line while the command is
 * still running — distinct from the generic key/value result block.
 */
function TerminalOutputView({
  text,
  label,
  isRunning,
}: {
  text: string;
  label: string;
  isRunning: boolean;
}) {
  const ref = useRef<HTMLPreElement | null>(null);
  useEffect(() => {
    if (isRunning && ref.current) {
      ref.current.scrollTop = ref.current.scrollHeight;
    }
  }, [text, isRunning]);
  return (
    <div className="run-change-enter overflow-hidden rounded-lg border border-border-subtle bg-[hsl(var(--z6)/0.06)]">
      <div className="border-b border-border-subtle px-2.5 py-1 text-[10px] font-medium uppercase tracking-normal text-text-500">
        {label}
      </div>
      <pre
        ref={ref}
        className="max-h-56 overflow-auto whitespace-pre-wrap break-words px-2.5 py-2 font-mono text-[11px] leading-5 text-text-300"
      >
        {text}
      </pre>
    </div>
  );
}

function RunBlockComponent({
  block,
  language,
  expanded,
  isPendingApproval,
  onApprove,
  onReject,
  approvalContent,
  onSelectDiffFile,
  onOpenChanges,
  onNavigateWorkspace,
  onExpandedChange,
  proposalApplyWorkspaceRoot,
  highlighted,
}: RunBlockProps) {
  const threadDetailLevel = useAppStore((s) => s.settings.threadDetailLevel);
  const status: RunBlockStatus = block.status;
  const defaultExpanded =
    threadDetailLevel === 'full' ||
    status === 'error' ||
    block.kind === 'approval' ||
    Boolean(approvalContent);
  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded);
  const [proposalDecision, setProposalDecision] = useState<ProposalReviewStatus>(() =>
    readProposalDecision(block.id)
  );
  const [proposalLedgerId, setProposalLedgerId] = useState<string | null>(
    block.proposal?.id ?? null
  );
  const [proposalAppliedTarget, setProposalAppliedTarget] = useState<string | null>(null);
  const [proposalApplyError, setProposalApplyError] = useState<string | null>(null);
  const [isApplyingProposal, setIsApplyingProposal] = useState(false);
  const isExpanded = expanded ?? internalExpanded;
  const StatusIcon = statusIcons[block.status] || Circle;
  const t = labels[language === 'zh' ? 'zh' : 'en'];
  const title = displayText(runBlockTitle(block, language));
  const detail = displayText(block.detail);
  const summary = displayText(runBlockSummary(block, language));
  const result = displayText(block.result);
  const error = displayText(block.error);
  const compactCompleteToolSummary = block.kind === 'tool' && status === 'complete' ? summary : '';
  const summaryDetail =
    compactCompleteToolSummary &&
    ![title, detail, result, error].includes(compactCompleteToolSummary)
      ? compactCompleteToolSummary
      : '';
  const diffLines = block.kind === 'diff' && detail ? detail.split('\n').filter(Boolean) : [];
  const hasPatchFiles = Boolean(block.diffSummary?.files.length);
  const hasInlineDiff = Boolean(block.diffText);
  const hasDetails = Boolean(
    block.proposal ||
    detail ||
    block.input ||
    result ||
    error ||
    summaryDetail ||
    diffLines.length ||
    hasPatchFiles ||
    hasInlineDiff ||
    approvalContent
  );

  useEffect(() => {
    if (expanded === undefined && block.status === 'error') {
      setInternalExpanded(true);
    }
  }, [block.status, expanded]);

  useEffect(() => {
    if (expanded === undefined && approvalContent) {
      setInternalExpanded(true);
    }
  }, [approvalContent, expanded]);

  useEffect(() => {
    setProposalDecision(readProposalDecision(block.id));
    setProposalLedgerId(block.proposal?.id ?? null);
    setProposalAppliedTarget(null);
    setProposalApplyError(null);
    setIsApplyingProposal(false);
  }, [block.id, block.proposal?.id]);

  useEffect(() => {
    let cancelled = false;
    if (!block.proposal) return;

    const ledger = proposalLedgerApi();
    if (!ledger) return;

    const existing = block.proposal.id
      ? Promise.resolve({
          id: block.proposal.id,
          status: 'pending' as const,
          appliedTarget: undefined,
        })
      : ledger.record(block.proposal);

    existing
      .then((item) => {
        if (cancelled) return;
        setProposalLedgerId(item.id);
        if (
          item.status === 'approved' ||
          item.status === 'rejected' ||
          item.status === 'archived' ||
          item.status === 'applied'
        ) {
          setProposalDecision(item.status);
          writeProposalDecision(block.id, item.status);
          setProposalAppliedTarget(item.appliedTarget ?? null);
        }
      })
      .catch(() => {
        // Local review fallback remains available when the desktop ledger fails.
      });

    return () => {
      cancelled = true;
    };
  }, [block.id, block.proposal]);

  const toggleExpanded = () => {
    if (!hasDetails) return;
    const nextExpanded = !isExpanded;
    setInternalExpanded(nextExpanded);
    onExpandedChange?.(nextExpanded);
  };

  const isRunning = block.status === 'running';
  const toolSource = block.kind === 'tool' ? inferToolSource(block.title ?? '') : null;
  const webSearchResults = toolSource === 'web-search' ? parseWebSearchResults(block.result) : [];
  const proposal = block.proposal;
  const ProposalIcon = proposal?.kind === 'skill' ? Sparkles : Brain;
  const proposalMeta =
    proposal?.kind === 'skill'
      ? proposal.name
      : proposal?.scope
        ? `${t.proposalScope}: ${proposal.scope}`
        : undefined;
  const proposalApplyAvailability = proposal
    ? getProposalApplyAvailability(proposal, proposalApplyWorkspaceRoot)
    : undefined;
  const proposalReviewLabel =
    proposalDecision === 'approved' && proposalApplyAvailability?.reason === 'needs-workspace'
      ? t.proposalApplyNeedsWorkspace
      : proposalDecision === 'approved' &&
          proposalApplyAvailability?.reason === 'unsupported-target'
        ? t.proposalApplyUnsupported
        : undefined;
  const decisionLabel =
    proposalReviewLabel ??
    (proposalDecision === 'approved'
      ? t.proposalApproved
      : proposalDecision === 'applied'
        ? proposalAppliedTarget
          ? `${t.proposalAppliedTo}: ${proposalAppliedTarget}`
          : t.proposalApplied
        : proposalDecision === 'rejected'
          ? t.proposalRejected
          : proposalDecision === 'archived'
            ? t.proposalArchived
            : undefined);
  const updateProposalDecision = (decision: ProposalDecision) => {
    setProposalDecision(decision);
    setProposalAppliedTarget(null);
    setProposalApplyError(null);
    writeProposalDecision(block.id, decision);
    const ledger = proposalLedgerApi();
    if (!ledger || !proposal) return;

    const ensureLedgerItem = proposalLedgerId
      ? Promise.resolve({ id: proposalLedgerId })
      : ledger.record(proposal);

    ensureLedgerItem
      .then((item) => {
        setProposalLedgerId(item.id);
        return ledger.decide(item.id, decision);
      })
      .then((item) => {
        if (
          item.status === 'approved' ||
          item.status === 'rejected' ||
          item.status === 'archived'
        ) {
          setProposalDecision(item.status);
          writeProposalDecision(block.id, item.status);
        }
      })
      .catch(() => {
        // Keep the optimistic local decision; the ledger can retry on the next render.
      });
  };
  const applyProposal = () => {
    if (!proposal || proposalDecision !== 'approved' || isApplyingProposal) return;

    const applyOptions = getProposalApplyOptions(proposal, proposalApplyWorkspaceRoot);
    const ledger = proposalLedgerApi();
    if (!ledger || !applyOptions) {
      setProposalApplyError(
        proposalApplyAvailability?.reason === 'needs-workspace'
          ? t.proposalApplyNeedsWorkspace
          : proposalApplyAvailability?.reason === 'unsupported-target'
            ? t.proposalApplyUnsupported
            : t.proposalApplyFailed
      );
      return;
    }

    setIsApplyingProposal(true);
    setProposalApplyError(null);
    const ensureLedgerItem = proposalLedgerId
      ? Promise.resolve({ id: proposalLedgerId })
      : ledger.record(proposal);

    ensureLedgerItem
      .then((item) => {
        setProposalLedgerId(item.id);
        return ledger.apply(item.id, applyOptions);
      })
      .then((item) => {
        if (item.status === 'applied') {
          setProposalDecision('applied');
          setProposalAppliedTarget(item.appliedTarget ?? null);
          writeProposalDecision(block.id, 'applied');
        }
      })
      .catch(() => {
        setProposalApplyError(t.proposalApplyFailed);
      })
      .finally(() => {
        setIsApplyingProposal(false);
      });
  };
  const openChangesTarget = (filePath?: string) => {
    if (onNavigateWorkspace) {
      onNavigateWorkspace(
        changesTargetForFile(filePath, {
          source: 'run-block',
        })
      );
      return;
    }
    if (filePath) onSelectDiffFile?.(filePath);
    onOpenChanges?.();
  };

  return (
    <div
      data-run-block
      data-run-block-kind={block.kind}
      data-run-block-status={block.status}
      data-run-step-id={block.id}
      className={`task-canvas-run group overflow-hidden rounded-lg transition-all duration-200 ${
        highlighted ? 'ring-1 ring-accent/40' : ''
      }`}
    >
      <button
        type="button"
        className="flex min-h-[36px] w-full items-center gap-2.5 px-2.5 py-1.5 text-left"
        onClick={toggleExpanded}
        aria-label={isExpanded ? t.expanded : t.collapsed}
      >
        <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
          {isRunning ? (
            <StatusIcon size={16} className={statusClasses[block.status]} />
          ) : (
            <StatusIcon size={16} className={statusClasses[block.status]} />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className={`truncate text-[13px] ${isRunning ? 'font-medium text-text-200' : block.status === 'complete' ? 'text-text-400' : 'text-text-200'}`}
            >
              {title}
            </span>
            <span className="task-canvas-run-status shrink-0 text-[10px]">{t[block.status]}</span>
            {toolSource && sourceLabels[toolSource] && (
              <span
                className={`inline-flex h-5 shrink-0 items-center rounded-full border px-1.5 text-[10px] ${sourceLabels[toolSource].className}`}
              >
                {(t as Record<string, string>)[
                  Object.keys(t).find((k) => k === sourceLabels[toolSource].key) ?? ''
                ] ?? toolSource}
              </span>
            )}
            {block.diffSummary?.hasChanges ? (
              <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[hsl(var(--z6)/0.045)] px-1.5 text-[10px] text-text-500">
                <span>
                  {block.diffSummary.fileCount} {t.filesChanged}
                </span>
                {block.diffSummary.additions > 0 || block.diffSummary.deletions > 0
                  ? ` (+${block.diffSummary.additions}/-${block.diffSummary.deletions})`
                  : ''}
              </span>
            ) : null}
          </div>
          {summary && !isExpanded && !compactCompleteToolSummary && (
            <div className="mt-0.5 truncate text-[11px] leading-4 text-text-500">
              {isRunning ? (
                <div className="flex items-center gap-2">
                  <span className="truncate">{summary}</span>
                  <ShimmerLine width="40px" className="h-2" />
                </div>
              ) : (
                summary
              )}
            </div>
          )}
        </div>

        {hasDetails && (
          <ChevronDown
            size={12}
            className={`shrink-0 text-text-400 transition-transform duration-200 ${isExpanded ? 'rotate-0' : '-rotate-90'}`}
          />
        )}
      </button>

      <div
        className={`grid transition-[grid-template-rows] duration-250 ease-in-out ${isExpanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="task-canvas-run-detail space-y-2 border-t border-border-subtle bg-[hsl(var(--z6)/0.026)] px-9 py-2">
            {hasInlineDiff && block.diffText && (
              <div className="run-change-enter space-y-1">
                <div className="mb-2 text-[11px] font-medium text-text-400">{t.diff}</div>
                <DiffViewer diffText={block.diffText} language={language} maxFiles={10} />
              </div>
            )}

            {hasPatchFiles && !hasInlineDiff && (
              <div className="run-change-enter space-y-1">
                <PatchSummaryList
                  files={(block.diffSummary?.files ?? []).map((file) => ({
                    ...file,
                    // Surface the backend-stamped review decision in the main
                    // output, so accept/revert state is consistent across views.
                    status: file.reviewStatus,
                  }))}
                  language={language}
                  onSelectFile={openChangesTarget}
                />
              </div>
            )}

            {diffLines.length > 0 && !hasPatchFiles && !hasInlineDiff && (
              <div className="space-y-1">
                {diffLines.map((line, index) => (
                  <button
                    key={`${line}-${index}`}
                    type="button"
                    onClick={() => {
                      const filePath = parseDiffFileLine(line);
                      if (filePath) openChangesTarget(filePath);
                    }}
                    disabled={!parseDiffFileLine(line)}
                    className="block w-full truncate rounded-md bg-control px-2 py-1.5 text-left font-mono text-[11px] text-text-300 transition-colors enabled:hover:bg-control-hover enabled:hover:text-text-100 disabled:cursor-default"
                  >
                    {line}
                  </button>
                ))}
              </div>
            )}

            {/* Reasoning and lifecycle steps keep their readable body in
                `detail`; render it explicitly instead of treating it as a
                summary-only value. Diff and proposal steps have dedicated
                renderers above/below, so avoid duplicating their content. */}
            {detail && !proposal && block.kind !== 'diff' && (
              <StructuredValueBlock label={t.details} value={detail} />
            )}

            {summaryDetail && <StructuredValueBlock label={t.summary} value={summaryDetail} />}

            {proposal && (
              <div className="rounded-lg px-3 py-3">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent/10 text-accent">
                    <ProposalIcon size={14} />
                  </span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-text-100">
                        {proposal.kind === 'skill' ? t.proposalSkill : t.proposalMemory}
                      </span>
                      {proposalMeta && (
                        <span className="max-w-full truncate rounded-full bg-control px-2 py-0.5 text-[10px] text-text-500">
                          {proposal.kind === 'skill'
                            ? `${t.proposalName}: ${proposalMeta}`
                            : proposalMeta}
                        </span>
                      )}
                    </div>

                    {proposal.reason && (
                      <div className="space-y-1">
                        <div className="text-[10px] font-medium uppercase tracking-[0.08em] text-text-500">
                          {t.proposalReason}
                        </div>
                        <div className="whitespace-pre-wrap text-xs leading-5 text-text-300">
                          {proposal.reason}
                        </div>
                      </div>
                    )}

                    <div className="space-y-1">
                      <div className="text-[10px] font-medium uppercase tracking-[0.08em] text-text-500">
                        {t.proposalContent}
                      </div>
                      <div className="max-h-40 overflow-auto rounded-md px-2.5 py-2 text-xs leading-5 text-text-200">
                        <pre className="whitespace-pre-wrap break-words font-sans">
                          {proposal.content}
                        </pre>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 border-t border-border-subtle pt-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="text-[11px] leading-4 text-text-500">
                        {proposalApplyError || decisionLabel || t.proposalNoWrite}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                        {proposalDecision === 'approved' && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              applyProposal();
                            }}
                            disabled={isApplyingProposal || !proposalApplyAvailability?.canApply}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-accent/30 bg-accent/10 px-2 text-[11px] font-medium text-accent transition-colors hover:bg-accent/15 disabled:cursor-not-allowed disabled:border-border disabled:bg-control disabled:text-text-500"
                            title={
                              proposalApplyAvailability?.reason === 'needs-workspace'
                                ? t.proposalApplyNeedsWorkspace
                                : proposalApplyAvailability?.reason === 'unsupported-target'
                                  ? t.proposalApplyUnsupported
                                  : undefined
                            }
                          >
                            {isApplyingProposal ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <CheckCircle2 size={12} />
                            )}
                            {isApplyingProposal ? t.proposalApplying : t.proposalApply}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateProposalDecision('approved');
                          }}
                          className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                            proposalDecision === 'approved'
                              ? 'border-success/30 bg-success/10 text-success'
                              : 'border-transparent bg-control text-text-300 hover:bg-control-hover hover:text-text-100'
                          }`}
                        >
                          <CheckCircle2 size={12} />
                          {t.proposalApprove}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateProposalDecision('rejected');
                          }}
                          className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                            proposalDecision === 'rejected'
                              ? 'border-danger/30 bg-danger/10 text-danger'
                              : 'border-transparent bg-control text-text-300 hover:bg-control-hover hover:text-text-100'
                          }`}
                        >
                          <XCircle size={12} />
                          {t.proposalReject}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateProposalDecision('archived');
                          }}
                          className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                            proposalDecision === 'archived'
                              ? 'border-transparent bg-control-hover text-text-100'
                              : 'border-transparent bg-control text-text-300 hover:bg-control-hover hover:text-text-100'
                          }`}
                        >
                          <Archive size={12} />
                          {t.proposalArchive}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {block.input && <StructuredValueBlock label={t.input} value={block.input} />}
            {webSearchResults.length > 0 ? (
              <WebSearchResults results={webSearchResults} language={language} />
            ) : block.kind === 'terminal' && result ? (
              <TerminalOutputView text={result} label={t.result} isRunning={isRunning} />
            ) : (
              result && <StructuredValueBlock label={t.result} value={result} />
            )}
            {error && (
              <StructuredValueBlock
                label={t.error}
                value={error}
                className="border-danger/20 bg-danger/5 text-danger"
              />
            )}

            {approvalContent && <div className="mt-3">{approvalContent}</div>}

            {isPendingApproval && block.kind === 'tool' && (
              <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-3">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onReject?.();
                  }}
                  className="inline-flex h-8 items-center rounded-md bg-control px-3 text-xs font-medium text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                >
                  Reject
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onApprove?.();
                  }}
                  className="inline-flex h-8 items-center rounded-md bg-accent px-4 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-hover"
                >
                  Approve
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function RunBlockRenderer(props: RunBlockProps) {
  const isApproval = props.block.kind === 'approval';
  const hasApprovalContent = Children.toArray(props.approvalContent).length > 0;
  const isResolvedApproval =
    isApproval &&
    (props.block.status === 'complete' ||
      props.block.status === 'error' ||
      props.block.titleKey === 'approval.complete' ||
      props.block.titleKey === 'approval.error');
  useEffect(() => {
    if (
      isApproval &&
      (!isResolvedApproval ||
        (hasApprovalContent &&
          (props.block.status === 'pending' || props.block.status === 'running')))
    ) {
      // A new pending cycle must fold when it resolves, even if a prior receipt
      // using this ID had been opened. Parent expansion state is independent.
      saveApprovalReceiptExpanded(props.block.id, false);
    }
  }, [isApproval, isResolvedApproval, hasApprovalContent, props.block.id, props.block.status]);
  if (isApproval && hasApprovalContent) {
    return (
      <div
        data-run-block
        data-run-block-kind="approval"
        data-run-block-status={props.block.status}
        data-run-step-id={props.block.id}
        className={props.highlighted ? 'rounded-lg ring-1 ring-accent/40' : undefined}
      >
        {props.approvalContent}
      </div>
    );
  }
  if (isResolvedApproval) {
    return <ResolvedApprovalReceipt key={props.block.id} {...props} />;
  }
  if (
    props.block.kind === 'tool' &&
    (props.block.input?.advisoryAgentId === 'codex' ||
      props.block.input?.advisoryAgentId === 'claude-code')
  ) {
    return <AdvisoryRunCard block={props.block} language={props.language} />;
  }
  return <RunBlockComponent {...props} />;
}

export const RunBlock = memo(RunBlockRenderer);
