import { lazy, Suspense, useRef, useState } from 'react';
import { loadRpeProposalReviews } from '../../oria-shell';
import type { BotLanguage } from '../model/types';

const BotTaskReview = lazy(async () => {
  const { useRpeProposalReviews } = await loadRpeProposalReviews();
  function ClaimedReview({ sessionId, language }: { sessionId: string; language: BotLanguage }) {
    const review = useRpeProposalReviews(sessionId, language);
    return (
      review ?? (
        <span className="bot-task-muted" role="status">
          {language === 'zh'
            ? '正在读取方案。如未显示，请收起后重新打开。'
            : 'Loading the review. If it does not appear, close and reopen it.'}
        </span>
      )
    );
  }
  return { default: ClaimedReview };
});

export function BotTaskProposalAction({
  taskId,
  operationId,
  claimed,
  summary,
  language,
}: {
  taskId: string;
  operationId: string;
  claimed: boolean;
  summary?: string;
  language: BotLanguage;
}) {
  const [session, setSession] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const lock = useRef(false);
  const zh = language === 'zh';
  const api = window.electronAPI?.rpeWorkflow;
  if (!api?.claimBotProposal || !api.listReviews)
    return (
      <span className="bot-task-muted">
        {zh
          ? '请在支持工作流审阅的桌面主窗口中打开此任务。'
          : 'Open this task in a desktop main window with workflow review.'}
      </span>
    );
  const claim = api.claimBotProposal;
  async function open() {
    if (lock.current) return;
    if (session) {
      setSession(undefined);
      return;
    }
    lock.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const result = await claim({ taskId, operationId });
      setSession(result.sessionId);
    } catch {
      setFailed(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <div className="bot-task-actions">
        <button
          type="button"
          className="bot-task-review-action"
          aria-expanded={!!session}
          disabled={busy}
          onClick={() => void open()}
        >
          {session
            ? zh
              ? '收起方案'
              : 'Close review'
            : busy
              ? zh
                ? '正在核对…'
                : 'Checking…'
              : claimed
                ? zh
                  ? '查看方案'
                  : 'Open review'
                : zh
                  ? '接手并审阅'
                  : 'Take over and review'}
        </button>
        {summary && <span className="bot-task-meta">{summary}</span>}
      </div>
      {failed && (
        <p className="bot-task-warning" role="alert">
          {zh
            ? '暂时无法读取方案。请检查工作流开关和原工作区，再点此处核对原请求。'
            : 'Review unavailable. Check workflow settings and the original workspace, then reopen to check the existing request.'}
        </p>
      )}
      {session && (
        <div className="bot-turn--assistant">
          <Suspense
            fallback={<span role="status">{zh ? '正在读取方案…' : 'Loading review…'}</span>}
          >
            <BotTaskReview sessionId={session} language={language} />
          </Suspense>
        </div>
      )}
    </>
  );
}

export function BotTaskReceiptCheck({
  taskId,
  language,
}: {
  taskId: string;
  language: BotLanguage;
}) {
  const check = window.electronAPI?.rpeWorkflow?.checkBotReceipt;
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle');
  const zh = language === 'zh';
  if (!check) return null;
  return (
    <div className="bot-task-actions">
      <button
        type="button"
        className="bot-task-review-action"
        disabled={state === 'pending'}
        onClick={() => {
          setState('pending');
          void check({ taskId }).catch(() => setState('failed'));
        }}
      >
        {state === 'pending' ? (zh ? '正在核对…' : 'Checking…') : zh ? '检查回执' : 'Check receipt'}
      </button>
      {state === 'failed' && (
        <span className="bot-task-warning" role="alert">
          {zh ? '暂时无法检查，请稍后重试。' : 'Could not check the receipt. Try again shortly.'}
        </span>
      )}
    </div>
  );
}
