import { useLayoutEffect, useRef, useState } from 'react';
import {
  RPE_SCOPED_JSON_RECOVERY_OFFERED,
  type RpeScopedJsonRecoveryOffer as Offer,
  type RpeScopedJsonRecoveryResult as Result,
} from '../../../../electron/shared/rpe-workflow';
import { Button } from '../../../shared/ui';

function reference({ sessionId, recoveryId }: Offer) {
  return { sessionId, recoveryId };
}

export function ScopedJsonRecoveryCard({
  sessionId,
  language,
}: {
  sessionId: string;
  language: 'zh' | 'en';
}) {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const active = useRef<Offer | null>(null);
  const locked = useRef(false);
  const zh = language === 'zh';
  useLayoutEffect(() => {
    const api = window.electronAPI?.oriaCore;
    if (
      !api?.getScopedJsonRecovery ||
      !api.continueScopedJsonRecovery ||
      !api.discardScopedJsonRecovery ||
      !api.onEvent
    )
      return;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const clear = () => {
      revision.current++;
      clearTimeout(expiry);
      active.current = null;
      locked.current = false;
      setOffer(null);
      setResult(null);
      setBusy(false);
    };
    const invalidate = () => {
      const prior = active.current;
      clear();
      if (prior) void api.discardScopedJsonRecovery?.(reference(prior)).catch(() => undefined);
    };
    const refresh = async () => {
      if (locked.current) return;
      const version = ++revision.current;
      const next = await api.getScopedJsonRecovery?.(sessionId).catch(() => null);
      if (version !== revision.current) return;
      if (!next || next.sessionId !== sessionId || !(next.expiresAt > Date.now())) {
        if (active.current) clear();
        return;
      }
      clear();
      active.current = next;
      setOffer(next);
      expiry = setTimeout(invalidate, next.expiresAt - Date.now());
    };
    clear();
    const off = api.onEvent((event) => {
      if (
        event.type === 'host.runtime-exit' &&
        (!event.session_id || event.session_id === sessionId)
      )
        return invalidate();
      if (event.session_id !== sessionId) return;
      if (
        ['turn.start', 'message.start', 'turn.interrupted', 'session.replay_gap'].includes(
          event.type
        )
      )
        invalidate();
      else if (event.type === RPE_SCOPED_JSON_RECOVERY_OFFERED || event.type === 'message.complete')
        void refresh();
    });
    void refresh();
    return () => {
      off();
      invalidate();
    };
  }, [sessionId]);

  const decide = async (resume: boolean) => {
    const api = window.electronAPI?.oriaCore;
    if (!offer || offer !== active.current || locked.current || !api) return;
    const version = ++revision.current;
    locked.current = true;
    setBusy(true);
    let receipt: Result | null = null;
    try {
      if (resume && offer.expiresAt > Date.now()) {
        receipt = (await api.continueScopedJsonRecovery?.(reference(offer))) ?? {
          kind: 'unavailable',
        };
      } else await api.discardScopedJsonRecovery?.(reference(offer));
    } catch {
      receipt = { kind: resume ? 'unconfirmed' : 'unavailable' };
    }
    if (version !== revision.current) return;
    active.current = null;
    locked.current = false;
    setBusy(false);
    setOffer(null);
    setResult(receipt);
  };
  if (!offer && !result) return null;
  return (
    <section
      className="pointer-events-auto mx-auto mb-2 max-h-[min(14rem,35vh)] w-full max-w-[var(--thread-content-max-width)] overflow-auto rounded-xl border border-border-subtle bg-bg-200 p-3 text-sm"
      aria-live="polite"
      aria-busy={busy}
    >
      {offer && (
        <>
          <strong>
            {zh
              ? '本轮没有调用工具。要继续原始请求吗？'
              : 'No tool was called. Continue the original request?'}
          </strong>
          <p className="whitespace-pre-wrap break-words">{offer.originalPrompt}</p>
          <p className="break-all">
            <bdi>{offer.plan.source}</bdi>
            {offer.plan.kind === 'copy' && (
              <>
                {' '}
                → <bdi>{offer.plan.target}</bdi> ({offer.plan.style})
              </>
            )}
          </p>
          {offer.plan.kind === 'copy' && (
            <p>
              {zh
                ? '确认和执行仍需分开操作。'
                : 'Confirmation and execution remain separate steps.'}
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => void decide(true)}>
              {offer.plan.kind === 'read'
                ? zh
                  ? '只读预览'
                  : 'Read-only preview'
                : zh
                  ? '仅创建待审核提案'
                  : 'Create proposal only'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide(false)}>
              {zh ? '放弃' : 'Discard'}
            </Button>
          </div>
        </>
      )}
      {result && (
        <>
          {result.kind === 'preview' ? (
            <>
              <strong>{zh ? '只读预览' : 'Read-only preview'}</strong>
              <pre dir="auto" className="whitespace-pre-wrap break-all">
                {result.text}
              </pre>
            </>
          ) : result.kind === 'pending-review' ? (
            zh ? (
              '提案等待审核，尚未执行。'
            ) : (
              'Proposal awaiting review. Nothing executed.'
            )
          ) : result.kind === 'unconfirmed' ? (
            zh ? (
              '结果未确认，请先核对最新回执，勿重复操作。'
            ) : (
              'Outcome unknown. Check the latest receipt before trying again.'
            )
          ) : zh ? (
            '恢复已失效，请核对当前任务。'
          ) : (
            'Recovery unavailable. Check the current task.'
          )}
          <Button size="sm" variant="ghost" onClick={() => setResult(null)}>
            {zh ? '关闭' : 'Dismiss'}
          </Button>
        </>
      )}
    </section>
  );
}
