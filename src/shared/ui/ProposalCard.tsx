import { readMigratedStorageItem, writeMigratedStorageItem } from '../lib/oriaStorage';
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { FileTypeIcon } from './FileTypeIcon';
import {
  buildProposalDecisionPrompt,
  proposalProceedLabel,
  recommendedProposalOption,
  selectedProposalOption,
} from '../lib/proposal';
import type {
  Proposal,
  ProposalDecision,
  ProposalDecisionDetails,
  ProposalStatus,
} from '../lib/proposal';
import { ProposalPreviewModal } from './ProposalPreviewModal';
import { useReportProposalReceipt } from './ProposalDecisionPill';
import './proposal-card.css';

export interface ProposalStageControls {
  submitDecision: (
    decision: ProposalDecision,
    comments?: string,
    optionId?: string
  ) => Promise<void>;
  selectOption: (optionId: string) => void;
  readonly disabled: boolean;
  readonly resolvedStatus?: ProposalStatus;
  readonly selectedOptionId?: string;
  confirmLabel?: string;
  sessionId?: string;
  subscribe?: (listener: () => void) => () => void;
}

export type OpenProposalPreview = (
  proposal: Proposal,
  selectedOptionId?: string,
  controls?: ProposalStageControls
) => void | boolean | Promise<void | boolean>;

/** Hosts can route nested Markdown proposal cards to their workspace without renderer coupling. */
export const ProposalPreviewContext = createContext<OpenProposalPreview | null>(null);

interface ProposalCardPresentation {
  proposal: Proposal;
  language?: 'zh' | 'en';
  sessionId?: string;
  /** Durable conversation identity when the stream has no native preview session (hosted groups). */
  conversationId?: string;
  /** Return false when a workspace preview is unavailable to use the modal fallback. */
  onOpenPreview?: OpenProposalPreview;
  confirmLabel?: string;
  approvedBadgeLabel?: string;
  disabled?: boolean;
  superseded?: boolean;
}

export type ProposalCardProps = ProposalCardPresentation &
  (
    | {
        onSubmitDecision: (promptText: string) => void | Promise<void>;
        onReviewDecision?: never;
      }
    | {
        onSubmitDecision?: never;
        onReviewDecision: (
          decision: ProposalDecision,
          details: ProposalDecisionDetails
        ) => Promise<ProposalStatus>;
      }
  );

function proposalIdentity(proposal: Proposal, sessionId?: string): string {
  const source = JSON.stringify([
    sessionId,
    proposal.id,
    proposal.kind,
    proposal.title,
    proposal.summary,
    proposal.format,
    proposal.content,
    proposal.artifactPath,
    proposal.authorBot,
    proposal.reviewerBot,
    proposal.options,
  ]);
  let first = 2166136261;
  let second = 5381;
  for (let i = 0; i < source.length; i++) {
    first = Math.imul(first ^ source.charCodeAt(i), 16777619);
    second = Math.imul(second, 33) ^ source.charCodeAt(i);
  }
  return `${sessionId ?? 'unscoped'}:${(first >>> 0).toString(16)}${(second >>> 0).toString(16)}`;
}
function readStoredReceipt(identity: string): string | null {
  return readMigratedStorageItem(
    `oria:proposal-receipt:${identity}`,
    `newcc:proposal-receipt:${identity}`
  );
}

function writeReceipt(identity: string, decision: string): void {
  writeMigratedStorageItem(
    `oria:proposal-receipt:${identity}`,
    decision,
    `newcc:proposal-receipt:${identity}`
  );
}
function readReceipt(
  identity: string,
  proposal: Pick<Proposal, 'id' | 'status'>,
  sessionId?: string
): ProposalStatus | undefined {
  if (proposal.status && proposal.status !== 'pending') return proposal.status;
  // An unscoped proposal must not share receipts with an unrelated thread.
  if (!proposal.id && !sessionId) return undefined;
  try {
    const value =
      readStoredReceipt(identity) ??
      (proposal.id ? readStoredReceipt(`ledger:${proposal.id}`) : null);
    return value === 'approved' ||
      value === 'rejected' ||
      value === 'archived' ||
      value === 'applied'
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

export function ProposalCard(props: ProposalCardProps) {
  const identity = proposalIdentity(props.proposal, props.conversationId ?? props.sessionId);
  return <ProposalCardState key={identity} {...props} identity={identity} />;
}

function ProposalCardState({
  proposal,
  language = 'zh',
  sessionId,
  conversationId,
  onSubmitDecision,
  onReviewDecision,
  onOpenPreview,
  confirmLabel,
  approvedBadgeLabel,
  disabled = false,
  superseded = false,
  identity,
}: ProposalCardProps & { identity: string }) {
  const zh = language === 'zh';
  const summaryId = useId();
  const recommended = recommendedProposalOption(proposal.options);
  const multiOption = (proposal.options?.length ?? 0) > 1;
  const workspacePreview = useContext(ProposalPreviewContext);
  const [receipt, setReceipt] = useState<ProposalStatus | undefined>(() =>
    onReviewDecision
      ? proposal.status === 'pending'
        ? undefined
        : proposal.status
      : readReceipt(identity, proposal, conversationId ?? sessionId)
  );
  const [selectedOptionId, setSelectedOptionId] = useState(selectedProposalOption(proposal)?.id);
  const [comments, setComments] = useState(proposal.comments ?? '');
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hydrating, setHydrating] = useState(
    !onReviewDecision &&
      !receipt &&
      !!window.electronAPI?.proposalLedger &&
      !!(proposal.id || conversationId || sessionId)
  );
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState<{
    decision: ProposalDecision;
    details: ProposalDecisionDetails;
    prompt: string;
  } | null>(null);
  const locked = useRef(false);
  const ledgerId = useRef(proposal.id);
  useReportProposalReceipt(proposal.title, receipt, ledgerId.current);
  const initial = useRef<Promise<ElectronProposalLedgerItem | null> | null>(null);
  const resolved = useRef(!!receipt);
  const original = useRef({ proposal, sessionId: conversationId ?? sessionId }).current;

  useEffect(() => {
    let active = true;
    const { proposal, sessionId } = original;
    const api = window.electronAPI?.proposalLedger;
    if (onReviewDecision || !api || (!proposal.id && !sessionId) || resolved.current) return;
    initial.current ??= (async () => {
      if (proposal.id) {
        // The Chief may be reviewing an item owned by a different Bot session.
        const existing = (await api.list()).find((item) => item.id === proposal.id);
        if (existing) return existing;
      }
      if (!sessionId) return null;
      return api.record({
        sessionId,
        ...(proposal.id ? { stepId: proposal.id } : {}),
        kind: proposal.kind ?? 'plan',
        title: proposal.title,
        summary: proposal.summary,
        content: proposal.content ?? '',
        format: proposal.format,
        artifactPath: proposal.artifactPath,
        authorBot: proposal.authorBot,
        reviewerBot: proposal.reviewerBot,
        options: proposal.options,
        ...(proposal.selectedOptionId !== undefined
          ? { selectedOptionId: proposal.selectedOptionId }
          : {}),
        ...(proposal.comments !== undefined ? { comments: proposal.comments } : {}),
      });
    })().catch(() => null);
    void initial.current.then((item) => {
      if (!active) return;
      if (item) {
        ledgerId.current = item.id;
        if (item.selectedOptionId) setSelectedOptionId(item.selectedOptionId);
        if (item.comments !== undefined) setComments(item.comments);
        const settled = readReceipt(`ledger:${item.id}`, item, item.sessionId);
        if (settled) {
          resolved.current = true;
          setReceipt(settled);
        }
      }
      setHydrating(false);
    });
    return () => {
      active = false;
    };
  }, [onReviewDecision, original]);

  useEffect(() => {
    if (proposal.status && proposal.status !== 'pending') {
      resolved.current = true;
      setReceipt(proposal.status);
    }
  }, [proposal.status]);

  const inactive = disabled || busy || hydrating || superseded;
  const stageListeners = useRef(new Set<() => void>());
  const stageState = useRef({ inactive, receipt, selectedOptionId, submit });
  stageState.current = { inactive, receipt, selectedOptionId, submit };
  useEffect(() => {
    stageListeners.current.forEach((listener) => listener());
  }, [inactive, receipt, selectedOptionId]);

  async function submit(
    decision: ProposalDecision,
    previous: typeof retry = null,
    detailsOverride?: ProposalDecisionDetails
  ) {
    if (superseded || disabled || locked.current || resolved.current || hydrating) return;
    // Another surface may have delivered this decision since this card hydrated.
    const priorReceipt =
      !onReviewDecision && ledgerId.current
        ? readReceipt(
            `ledger:${ledgerId.current}`,
            { ...proposal, id: ledgerId.current },
            conversationId ?? sessionId
          )
        : undefined;
    if (priorReceipt) {
      resolved.current = true;
      setReceipt(priorReceipt);
      setPreview(false);
      return;
    }
    locked.current = true;
    setBusy(true);
    setError(null);
    const details = previous?.details ??
      detailsOverride ?? { selectedOptionId, comments: comments.trim() };
    const context = previous ?? {
      decision,
      details,
      prompt: buildProposalDecisionPrompt(
        { ...proposal, ...(ledgerId.current ? { id: ledgerId.current } : {}) },
        decision,
        details
      ),
    };
    let nextStatus: ProposalStatus = context.decision;
    if (!onReviewDecision) {
      setReceipt(nextStatus);
      setPreview(false);
    }
    try {
      if (onReviewDecision) nextStatus = await onReviewDecision(decision, context.details);
      else await onSubmitDecision(context.prompt);
    } catch (failure) {
      if (!onReviewDecision) setReceipt(undefined);
      setError(failure instanceof Error ? failure.message : String(failure));
      setRetry(context);
      setBusy(false);
      locked.current = false;
      if (detailsOverride) throw failure;
      return;
    }
    resolved.current = true;
    setReceipt(nextStatus);
    setPreview(false);
    if (onReviewDecision) {
      setBusy(false);
      return;
    }
    if (proposal.id || conversationId || sessionId) {
      try {
        writeReceipt(identity, context.decision);
        if (ledgerId.current) writeReceipt(`ledger:${ledgerId.current}`, context.decision);
      } catch {
        /* Ledger remains the primary durable receipt. */
      }
    }
    if (ledgerId.current) {
      try {
        await window.electronAPI?.proposalLedger?.decide(
          ledgerId.current,
          context.decision,
          context.details
        );
      } catch {
        /* Review delivery succeeds even when receipt IPC is unavailable. */
      }
    }
    setBusy(false);
  }

  async function openPreview() {
    const openInWorkspace = onOpenPreview ?? workspacePreview;
    if (openInWorkspace) {
      try {
        // Explicit handlers retain the existing two-argument callback contract.
        const opened = onOpenPreview
          ? await onOpenPreview(proposal, selectedOptionId)
          : await openInWorkspace(proposal, selectedOptionId, {
              sessionId,
              confirmLabel,
              get disabled() {
                return stageState.current.inactive;
              },
              get resolvedStatus() {
                return stageState.current.receipt;
              },
              get selectedOptionId() {
                return stageState.current.selectedOptionId;
              },
              submitDecision: (decision, comments, optionId) =>
                stageState.current.submit(decision, null, {
                  selectedOptionId:
                    optionId ??
                    (decision === 'approved' ? stageState.current.selectedOptionId : undefined),
                  comments: comments?.trim() ?? '',
                }),
              selectOption: setSelectedOptionId,
              subscribe: (listener) => {
                stageListeners.current.add(listener);
                return () => stageListeners.current.delete(listener);
              },
            });
        if (opened !== false) return;
      } catch {
        // Keep the reviewed proposal readable when the workspace cannot open it.
      }
    }
    setPreview(true);
  }

  const subtitle =
    multiOption && recommended
      ? zh
        ? `默认执行：${recommended.label} · 点击展开审阅或切换`
        : `Default: ${recommended.label} · Click to review or switch`
      : proposal.summary?.trim() ||
        (proposal.kind === 'skill'
          ? zh
            ? '技能提案 · 点击展开审阅'
            : 'Skill proposal · Click to review'
          : zh
            ? '实施方案 · 点击展开审阅'
            : 'Implementation plan · Click to review');
  const modal = preview ? (
    <ProposalPreviewModal
      proposal={proposal}
      language={language}
      sessionId={sessionId}
      selectedOptionId={selectedOptionId}
      onSelectOption={setSelectedOptionId}
      onClose={() => setPreview(false)}
      onProceed={() => void submit('approved')}
      confirmLabel={confirmLabel}
      onRequestChanges={
        !receipt && !superseded
          ? (review, optionId) =>
              submit('rejected', null, { selectedOptionId: optionId, comments: review })
          : undefined
      }
      disabled={disabled || hydrating || superseded || !!receipt}
      busy={busy}
      error={error}
    />
  ) : null;

  if (receipt) {
    const label =
      receipt === 'rejected'
        ? zh
          ? '已退回修改'
          : 'Changes requested'
        : receipt === 'archived'
          ? zh
            ? '已归档'
            : 'Archived'
          : receipt === 'applied'
            ? zh
              ? '已应用'
              : 'Applied'
            : (approvedBadgeLabel ?? (zh ? '已批准执行' : 'Proceeded with'));
    return (
      <>
        <div role="status" className="ncc-proposal-receipt" title={proposal.title}>
          <span aria-hidden="true">{receipt === 'rejected' ? '↺' : '✓'}</span>
          <span>{label}</span>{' '}
          <button type="button" onClick={() => void openPreview()}>
            <FileTypeIcon kind="plan" size={13} />
            <span>{proposal.title}</span>
          </button>
        </div>
        {modal}
      </>
    );
  }
  if (superseded && !busy) {
    return (
      <>
        <div
          role="status"
          className="ncc-proposal-receipt ncc-proposal-receipt-skipped"
          data-proposal-skipped="true"
          title={proposal.title}
        >
          <span aria-hidden="true">−</span>
          <span id={summaryId}>{zh ? '已跳过' : 'Skipped'}</span>{' '}
          <button
            type="button"
            aria-label={zh ? `审阅方案：${proposal.title}` : `Review proposal: ${proposal.title}`}
            aria-describedby={summaryId}
            onClick={() => void openPreview()}
          >
            <FileTypeIcon kind="plan" size={13} />
            <span>{proposal.title}</span>
          </button>
        </div>
        {modal}
      </>
    );
  }
  return (
    <section
      className="ncc-proposal-card"
      aria-label={proposal.title}
      aria-busy={busy || hydrating}
      onClick={(event) => {
        if (
          event.target instanceof Element &&
          event.currentTarget.contains(event.target) &&
          !event.target.closest('button')
        )
          void openPreview();
      }}
    >
      <button
        type="button"
        className="ncc-proposal-preview-trigger"
        aria-label={zh ? `审阅方案：${proposal.title}` : `Review proposal: ${proposal.title}`}
        onClick={() => void openPreview()}
      >
        <span className="ncc-card-icon-badge" aria-hidden="true">
          <FileTypeIcon kind="plan" />
        </span>
        <span className="ncc-proposal-description">
          <span className="ncc-proposal-title">{proposal.title}</span>
          <span id={summaryId} className="ncc-proposal-summary" title={subtitle}>
            {subtitle}
          </span>
        </span>
      </button>
      <button
        type="button"
        className="ncc-proposal-primary"
        aria-describedby={multiOption ? summaryId : undefined}
        disabled={inactive || !!retry}
        onClick={(event) => {
          event.stopPropagation();
          void submit(
            'approved',
            null,
            multiOption
              ? {
                  selectedOptionId: recommended?.id,
                  comments: comments.trim(),
                }
              : undefined
          ).catch(() => {
            // The stream card exposes the failure and retry action.
          });
        }}
      >
        {busy
          ? proposal.kind === 'skill'
            ? zh
              ? '应用中…'
              : 'Applying…'
            : zh
              ? '发送中…'
              : 'Sending…'
          : (confirmLabel ?? proposalProceedLabel(language, undefined, proposal.kind))}
      </button>
      {error && retry && !preview && (
        <div role="alert" className="ncc-proposal-error">
          {proposal.kind === 'skill'
            ? zh
              ? '技能提案处理失败：'
              : 'Could not process skill proposal: '
            : zh
              ? '发送失败：'
              : 'Could not send: '}
          {error}
          <button
            type="button"
            disabled={inactive}
            onClick={(event) => {
              event.stopPropagation();
              void submit(retry.decision, retry);
            }}
          >
            {zh ? '重试' : 'Retry'}
          </button>
        </div>
      )}
      {modal}
    </section>
  );
}
