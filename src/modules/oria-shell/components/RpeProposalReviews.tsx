import { useEffect, useRef, useState } from 'react';
import type { RpeProposalReview, RpeTaskView } from '../../../../electron/shared/rpe-workflow';
import { Button } from '../../../shared/ui';
import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import { ProposalCard } from '../../../shared/ui/ProposalCard';
import { RpeRuleSharingEditor } from './RpeRuleSharingEditor';
import type {
  ProposalDecision,
  ProposalDecisionDetails,
  ProposalStatus,
} from '../../../shared/lib/proposal';

type Language = 'zh' | 'en';

export function useRpeProposalReviews(sessionId: string, language: Language) {
  const [snapshot, setSnapshot] = useState<{
    sessionId: string;
    reviews: RpeProposalReview[];
    error?: string;
  }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const api = window.electronAPI?.rpeWorkflow;
    if (!api?.listReviews || !sessionId) return;
    const list = api.listReviews;
    let active = true;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      void list({ sessionId }).then(
        (items) => {
          if (!active || current !== request) return;
          setSnapshot({ sessionId, reviews: items });
        },
        (cause: unknown) => {
          if (active && current === request) {
            const error = cause instanceof Error ? cause.message : String(cause);
            setSnapshot((previous) => ({
              sessionId,
              reviews: previous?.sessionId === sessionId ? previous.reviews : [],
              error,
            }));
          }
        }
      );
    };
    const unsubscribe = api.onReviewsChanged?.((changedSession) => {
      if (changedSession === sessionId) refresh();
    });
    refresh();
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [sessionId, revision]);

  if (snapshot?.sessionId !== sessionId || (!snapshot.reviews.length && !snapshot.error))
    return null;
  const { reviews, error } = snapshot;
  const zh = language === 'zh';
  return (
    <section
      tabIndex={-1}
      data-rpe-review-session={sessionId}
      className="flex flex-col gap-3"
      aria-label={zh ? 'RPE 工作流提案' : 'RPE workflow proposals'}
    >
      <h3 className="text-xs font-medium text-text-400">
        {zh ? '本会话的工作流提案' : 'Workflow proposals in this conversation'}
      </h3>
      {reviews.map((review) => (
        <Review
          key={JSON.stringify([
            sessionId,
            review.id,
            review.operationId,
            review.hostProposalId,
            review.generation,
            review.digest,
            review.state,
            review.confirmationId,
            review.runId,
          ])}
          sessionId={sessionId}
          review={review}
          language={language}
          refresh={() => setRevision((value) => value + 1)}
        />
      ))}
      {error ? (
        <div role="alert" className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <span className="min-w-0 text-text-300 [overflow-wrap:anywhere]">
            {formatOriaCoreComposerError(error, language)}
          </span>
          <Button onClick={() => setRevision((value) => value + 1)}>
            {zh ? '重新读取提案' : 'Reload proposals'}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function Review({
  sessionId,
  review,
  language,
  refresh,
}: {
  sessionId: string;
  review: RpeProposalReview;
  language: Language;
  refresh: () => void;
}) {
  const zh = language === 'zh';
  const api = window.electronAPI?.rpeWorkflow;
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const [withdrawal, setWithdrawal] = useState<{ runId: string; changed: boolean }>();
  const [sharing, setSharing] = useState<
    'editing' | { review: RpeProposalReview; shared: boolean }
  >();
  const deliveredRun = review.state === 'succeeded' ? review.runId : null;
  const canWithdraw = review.canWithdrawRule === true && !!deliveredRun;
  const feedback =
    withdrawal && withdrawal.runId === deliveredRun
      ? withdrawal.changed
        ? zh
          ? '已停止沿用，交付文件不变'
          : 'Reuse stopped. Files unchanged.'
        : zh
          ? '这次交付没有生效中的规则'
          : 'No active rule for this delivery.'
      : null;
  const canShare =
    !!deliveredRun &&
    !feedback &&
    review.canShareRule === true &&
    !!api?.getRuleSharing &&
    !!api.setRuleSharing;
  const editing = canShare && sharing === 'editing';
  const saved = typeof sharing === 'object' ? sharing : undefined;
  const shared = saved?.review === review ? saved.shared : !!review.sharedRule;
  async function withdrawRule() {
    if (!canWithdraw || !api?.withdrawRule || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const changed = await api.withdrawRule(review.operationId);
      setWithdrawal({ runId: deliveredRun, changed });
      refresh();
    } catch {
      setError(zh ? '未能更新规则，请重试。' : 'Could not update this rule. Try again.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const canDecide =
    review.state === 'awaiting_confirmation' && Boolean(review.digest && review.generation);
  const readyToRun = review.state === 'confirmed';
  const canCancel =
    readyToRun && !review.runId && Boolean(review.generation && review.digest && api?.cancelTask);
  const approvalLabel =
    canDecide || readyToRun
      ? zh
        ? '已确认，待运行'
        : 'Confirmed · ready to run'
      : zh
        ? '已确认'
        : 'Confirmed';

  function describeErrors(errors: string[]) {
    if (errors.includes('review-required'))
      return zh
        ? '引擎已更新，旧提案不能继续执行。请取消旧任务并重新提交。'
        : 'The engine changed. Cancel the old workflow and submit a fresh proposal.';
    if (errors.includes('capability_catalog_changed'))
      return zh
        ? '工作流依赖的能力已变化，原确认已失效。请检查适配器后重新提交方案。'
        : 'The workflow capabilities changed. Check the adapter and submit a new proposal.';
    return errors.join(' · ');
  }

  function receiptError(result: RpeTaskView): Error {
    return new Error(
      describeErrors(result.errors) ||
        (zh ? `RPE 状态 · ${result.status}` : `RPE status · ${result.status}`)
    );
  }

  async function decide(
    decision: ProposalDecision,
    details?: ProposalDecisionDetails
  ): Promise<ProposalStatus> {
    if (!api || review.digest === null || review.generation === null) {
      throw new Error(zh ? '无法读取 RPE 提案版本。' : 'The RPE proposal version is unavailable.');
    }
    if (lock.current) {
      throw new Error(
        zh ? '正在处理此工作流，请稍候。' : 'A workflow action is already in progress.'
      );
    }
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (decision === 'approved') {
        const receipt = await api.confirmTask({
          operationId: review.operationId,
          digest: review.digest,
          generation: review.generation,
        });
        if (receipt.status !== 'confirmed' || !receipt.confirmationId) throw receiptError(receipt);
        return 'approved';
      }
      if (!review.hostProposalId || review.runId)
        throw new Error(zh ? '回执已变化，请重新核对。' : 'Review the current receipt first.');
      const receipt = await api.cancelTask({
        reviewBinding: {
          sessionId,
          reviewId: review.id,
          proposalId: review.hostProposalId,
          digest: review.digest,
          confirmationId: review.confirmationId,
        },
        operationId: review.operationId,
        expectedGeneration: review.generation,
        reason: details?.comments?.trim() || undefined,
      });
      if (receipt.status !== 'cancelled') throw receiptError(receipt);
      return 'rejected';
    } finally {
      lock.current = false;
      setBusy(false);
      refresh();
    }
  }

  async function run(action: 'execute' | 'reconcile') {
    if (!api || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (action === 'execute') {
        const attachment = await api.precheckAttachment?.({
          operationId: review.operationId,
          removedInUi: false,
        });
        if (attachment === 'missing_on_disk' || attachment === 'removed_in_ui') {
          throw new Error(
            zh
              ? '工作流的本地附件缺失或已移除。请恢复附件后重试。'
              : 'A local workflow attachment is missing or was removed. Restore it and try again.'
          );
        }
      }
      const result =
        action === 'execute'
          ? await api.executeOperation?.(review.operationId)
          : await api.reconcileTask({ operationId: review.operationId });
      if (!result) throw new Error(zh ? 'RPE 执行不可用。' : 'RPE execution is unavailable.');
      if (
        (action === 'execute' && (result.status !== 'succeeded' || !result.runId)) ||
        result.status === 'unknown' ||
        result.status === 'forbidden'
      )
        throw receiptError(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      lock.current = false;
      setBusy(false);
      refresh();
    }
  }

  return (
    <div
      tabIndex={-1}
      data-rpe-withdrawable={canDecide || canCancel ? true : undefined}
      className="flex flex-col gap-2"
    >
      <ProposalCard
        proposal={{
          id: review.id,
          kind: 'plan',
          title: review.title,
          summary: review.summary,
          content: review.content,
          format: 'markdown',
          status: review.status,
        }}
        language={language}
        confirmLabel={zh ? '确认方案' : 'Confirm plan'}
        approvedBadgeLabel={approvalLabel}
        disabled={!canDecide || busy}
        onReviewDecision={decide}
      />
      <div className="flex flex-wrap items-center gap-2 px-2 text-xs text-text-400">
        {checking && (
          <span className="break-all">
            {zh ? '请确认撤回这项提案' : 'Confirm withdrawal'} · {review.summary} ·{' '}
            {review.operationId}
          </span>
        )}
        {checking && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setChecking(false)}>
            {zh ? '保留' : 'Keep'}
          </Button>
        )}
        {(canDecide || canCancel) && review.hostProposalId && (
          <Button
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={() => {
              if (!checking) {
                setChecking(true);
                return;
              }
              setChecking(false);
              void decide('rejected').catch((cause: unknown) => {
                setError(cause instanceof Error ? cause.message : String(cause));
              });
            }}
          >
            {checking
              ? zh
                ? '确认撤回'
                : 'Confirm withdrawal'
              : canCancel
                ? zh
                  ? '取消工作流'
                  : 'Cancel workflow'
                : zh
                  ? '拒绝提案'
                  : 'Reject proposal'}
          </Button>
        )}
        {!checking && readyToRun && api?.executeOperation ? (
          <button
            type="button"
            className="h-7 rounded-md bg-accent px-2.5 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
            disabled={busy}
            onClick={() => void run('execute')}
          >
            {zh ? '运行工作流' : 'Run workflow'}
          </button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || editing}
          onClick={() => void run('reconcile')}
        >
          {zh ? '检查回执' : 'Check receipt'}
        </Button>
        {feedback ? (
          <span role="status">{feedback}</span>
        ) : canWithdraw && api?.withdrawRule ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || editing}
            onClick={() => void withdrawRule()}
          >
            {zh ? '不再沿用这次规则' : 'Stop reusing this rule'}
          </Button>
        ) : null}
        {canShare && !editing ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSharing('editing')}>
            {shared ? (zh ? '管理分享' : 'Manage sharing') : zh ? '分享规则' : 'Share rule'}
          </Button>
        ) : null}
        {canShare && saved?.shared === shared && (
          <span role="status">
            {shared ? (zh ? '已分享规则' : 'Rule shared.') : zh ? '已停止分享' : 'Sharing stopped.'}
          </span>
        )}
        {review.confirmationId ? (
          <span>
            {zh ? '确认' : 'Confirmation'} <code>{review.confirmationId}</code>
          </span>
        ) : null}
        {review.runId ? (
          <span>
            {zh ? '运行' : 'Run'} <code>{review.runId}</code>
          </span>
        ) : null}
      </div>
      {editing && api?.getRuleSharing && api.setRuleSharing && (
        <RpeRuleSharingEditor
          zh={zh}
          review={review}
          getRuleSharing={api.getRuleSharing}
          setRuleSharing={api.setRuleSharing}
          onCancel={() => setSharing(undefined)}
          onSaved={(shared) => {
            setSharing({ review, shared });
            refresh();
          }}
        />
      )}
      {error || review.errors.length ? (
        <p role="alert" className="min-w-0 px-2 text-xs text-danger [overflow-wrap:anywhere]">
          {formatOriaCoreComposerError(error || describeErrors(review.errors), language)}
        </p>
      ) : null}
    </div>
  );
}
