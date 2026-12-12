import { useEffect, useRef, useState } from 'react';
import { isTransientBridgeFailure } from '../lib/bridgeRead';
import {
  hasPromptReceiptAccess,
  isUnconfirmedPrompt,
  onPromptReceiptUnknown,
} from '../lib/oria-core/prompt-receipt';
import Button from './Button';

type Receipt = NonNullable<
  Awaited<ReturnType<NonNullable<ElectronAPI['oriaCore']['getPromptReceipt']>>>
>;
type Props = { sessionId: string; language: string; onResolved: () => void };
type Blocked = Receipt & { admissionId: string; status: 'unknown'; canResolve: true };
type Notice = {
  api: ElectronAPI['oriaCore'];
  sessionId: string;
  receipt: Blocked;
  mode: 'ready' | 'confirming' | 'failed' | 'checking' | 'unverified';
};

function canResolve(value: Receipt | null): value is Blocked {
  return (
    value?.status === 'unknown' &&
    value.canResolve === true &&
    value.outcome == null &&
    !!value.admissionId &&
    !!value.submissionId
  );
}

// Only the gateway can say a lost execution is blocking the queue. A missing
// IPC handler, offline status or failed lookup must never offer this action.
export function InterruptedPromptNotice({ sessionId, language, onResolved }: Props) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const revision = useRef({ id: 0, busy: false });
  const api = window.electronAPI?.oriaCore;
  useEffect(() => {
    if (!api?.resolveUnknownPrompt || !api.getPromptReceipt) return;
    const active = revision.current;
    const lookup = api.getPromptReceipt;
    let recheck: ReturnType<typeof setTimeout> | undefined;
    let watch = false;
    const current = (ticket: number) =>
      ticket === active.id && api === window.electronAPI?.oriaCore;
    // The parent mounts only after this window has claimed the session.
    // Gateway readiness alone precedes session.resume and grants no access.
    const read = async (retry = true) => {
      if (active.busy) return;
      clearTimeout(recheck);
      const ticket = ++active.id;
      const inconclusive = () => {
        watch = true;
        setNotice((previous) => previous && { ...previous, mode: 'unverified' });
        if (retry)
          recheck = setTimeout(() => {
            if (current(ticket)) void read(false);
          }, 1000);
      };
      setNotice((previous) =>
        previous?.api === api && previous.sessionId === sessionId
          ? { ...previous, mode: 'checking' }
          : null
      );
      let value;
      try {
        const granted = await hasPromptReceiptAccess(api, true);
        if (!current(ticket)) return;
        if (!granted) {
          watch = false;
          setNotice(null);
          return;
        }
        value = await lookup({ sessionId });
      } catch (cause) {
        if (!current(ticket)) return;
        if (isTransientBridgeFailure(cause) || isUnconfirmedPrompt(cause)) inconclusive();
        else setNotice(null);
        return;
      }
      if (!current(ticket)) return;
      watch = value?.status === 'unknown';
      if (canResolve(value)) setNotice({ api, sessionId, receipt: value, mode: 'ready' });
      else if (watch) inconclusive();
      else setNotice(null);
    };
    const focus = () => {
      if (watch) void read();
    };
    const unsubscribe = onPromptReceiptUnknown(api, (id) => {
      if (id === sessionId) void read();
    });
    window.addEventListener('focus', focus);
    void read();
    return () => {
      active.id++;
      active.busy = false;
      clearTimeout(recheck);
      unsubscribe();
      window.removeEventListener('focus', focus);
    };
  }, [api, sessionId]);

  if (!notice || notice.api !== api || notice.sessionId !== sessionId || !api?.resolveUnknownPrompt)
    return null;
  const zh = language.startsWith('zh');
  const pending = notice.mode === 'confirming' || notice.mode === 'checking';
  const recheck = notice.mode === 'unverified' || notice.mode === 'checking';
  async function resolve() {
    const active = revision.current;
    if (
      active.busy ||
      pending ||
      !notice ||
      !api?.resolveUnknownPrompt ||
      api !== window.electronAPI?.oriaCore
    )
      return;
    const ticket = ++active.id;
    const current = () => ticket === active.id && api === window.electronAPI?.oriaCore;
    active.busy = true;
    setNotice({ ...notice, mode: recheck ? 'checking' : 'confirming' });
    const { submissionId, admissionId } = notice.receipt;
    try {
      // A rejected control may already have committed. Before offering another
      // action, verify the same admission without replaying the write.
      let result;
      if (!recheck) {
        result = await api
          .resolveUnknownPrompt({ sessionId, submissionId, admissionId })
          .catch(() => null);
        if (!current()) return;
      }
      if (!result) {
        const exact = await api.getPromptReceipt?.({ sessionId, submissionId });
        if (!current()) return;
        if (exact?.submissionId !== submissionId || exact.admissionId !== admissionId) {
          setNotice({ ...notice, mode: 'unverified' });
          return;
        }
        if (canResolve(exact)) {
          setNotice({ ...notice, mode: 'failed' });
          return;
        }
        if (exact.status === 'terminal') result = exact;
      }
      if (!result?.outcome || !['interrupted', 'completed', 'failed'].includes(result.outcome)) {
        setNotice({ ...notice, mode: 'unverified' });
        return;
      }
      setNotice(null);
    } catch {
      if (current()) setNotice({ ...notice, mode: 'unverified' });
      return;
    } finally {
      if (current()) active.busy = false;
    }
    onResolved();
  }
  return (
    <div
      data-interrupted-prompt
      role="status"
      className="mx-auto flex w-full max-w-[var(--thread-content-max-width,840px)] flex-wrap items-center gap-2 px-3 py-2 text-xs text-text-200"
    >
      <span className="min-w-0 flex-1">
        {recheck
          ? zh
            ? '暂时无法确认队列状态，请重新核对。'
            : 'The queue status is uncertain. Check again.'
          : notice.mode === 'failed'
            ? zh
              ? '队列仍处于暂停状态。请核对执行记录后重试，或重新打开此对话。'
              : 'The queue is still paused. Check the execution record before retrying or reopen this conversation.'
            : zh
              ? '上次回复中断，队列已暂停。请先核对执行记录。继续时不会重发这条消息。'
              : 'The last reply was interrupted. Check the execution record before resuming the queue. This message will not be resent.'}
      </span>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        loading={pending}
        disabled={pending}
        onClick={resolve}
      >
        {recheck
          ? zh
            ? '重新核对'
            : 'Check again'
          : zh
            ? '确认中断并继续队列'
            : 'Acknowledge and resume queue'}
      </Button>
    </div>
  );
}
