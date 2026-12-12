import { useEffect, useState } from 'react';
import { getBrowserSubagentApi } from '../../shared/types/browser-subagent';
import type { HarnessBrowserClaimAuditView, HarnessBrowserHostFactsView } from './types';

export const BROWSER_TAKEOVER_EVENT = 'oria:open-browser-takeover';

export interface BrowserTakeoverIntent {
  browserSessionId: string;
  url?: string;
}

export interface BrowserHostFactsBadgeProps {
  browserSessionId?: string;
  hostFacts: HarnessBrowserHostFactsView;
  claimAudit?: HarnessBrowserClaimAuditView;
  language?: 'zh' | 'en';
  onTakeOver?: (browserSessionId: string) => void | Promise<void>;
  onResume?: (browserSessionId: string) => void | Promise<void>;
}

export function BrowserHostFactsBadge({
  browserSessionId,
  hostFacts,
  claimAudit,
  language = 'zh',
  onTakeOver,
  onResume,
}: BrowserHostFactsBadgeProps) {
  const [livePause, setLivePause] = useState<{ id: string; reason: string; url?: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const chinese = language === 'zh';
  const unverifiedCount = claimAudit?.unverifiedOrigins.length ?? 0;
  const currentPause = livePause?.id === browserSessionId ? livePause : undefined;
  const pauseReason = currentPause?.reason ?? hostFacts.pauseReason;
  const paused = Boolean(pauseReason && pauseReason !== 'NONE');

  useEffect(() => {
    if (!browserSessionId || hostFacts.pauseReason === 'NONE') return;
    const api = getBrowserSubagentApi();
    let active = true;
    let receivedEvent = false;
    const unsubscribe = api?.onSubagentStateChanged?.((session) => {
      if (session.browserSessionId !== browserSessionId) return;
      receivedEvent = true;
      setLivePause({
        id: browserSessionId,
        reason: session.status === 'paused_for_user' ? session.pauseReason : 'NONE',
        url: session.finalUrl,
      });
    });
    void api
      ?.getSubagentSessions?.()
      .then((sessions) => {
        if (!active || receivedEvent) return;
        const session = sessions.find((item) => item.browserSessionId === browserSessionId);
        setLivePause({
          id: browserSessionId,
          reason: session?.status === 'paused_for_user' ? session.pauseReason : 'NONE',
          url: session?.finalUrl,
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [browserSessionId, hostFacts.pauseReason]);

  async function act(action: 'takeOver' | 'resume') {
    if (!browserSessionId || pending) return;
    setPending(true);
    setError('');
    try {
      if (action === 'takeOver') {
        window.dispatchEvent(
          new CustomEvent<BrowserTakeoverIntent>(BROWSER_TAKEOVER_EVENT, {
            detail: { browserSessionId, url: currentPause?.url ?? hostFacts.finalUrl },
          })
        );
      }
      const callback = action === 'takeOver' ? onTakeOver : onResume;
      if (callback) {
        await callback(browserSessionId);
        if (action === 'resume') setLivePause({ id: browserSessionId, reason: 'NONE' });
        return;
      }
      const api = getBrowserSubagentApi();
      const result = await (action === 'takeOver'
        ? api?.takeOver?.({ browserSessionId })
        : api?.resumeSubagent?.({ browserSessionId }));
      if (!result?.ok)
        throw new Error(
          result?.error || (chinese ? '浏览器操作不可用' : 'Browser action unavailable.')
        );
      if (action === 'resume' && 'status' in result && result.status !== 'paused_for_user') {
        setLivePause({ id: browserSessionId, reason: 'NONE' });
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      data-testid="browser-host-facts-badge"
      className="mt-2 rounded-lg border border-black/10 bg-zinc-50/90 px-3 py-2 text-[11px] text-zinc-700 dark:border-white/10 dark:bg-zinc-900/70 dark:text-zinc-300"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-zinc-900 dark:text-zinc-100">
          {chinese ? '浏览器核验' : 'Browser verification'}
        </span>
        {browserSessionId ? (
          <code className="break-all text-text-500">{browserSessionId}</code>
        ) : null}
        <span>
          {chinese ? '取证截图' : 'Screenshots'} · {hostFacts.evidenceScreenshots.length}
        </span>
        {unverifiedCount > 0 ? (
          <span
            data-testid="unverified-origin-warning"
            className="rounded bg-red-500/15 px-1.5 py-0.5 font-medium text-red-700 dark:text-red-300"
          >
            {chinese
              ? `发现 ${unverifiedCount} 个未核验站点声明`
              : `Unverified origin claims · ${unverifiedCount}`}
          </span>
        ) : null}
      </div>

      {hostFacts.visitedOrigins.length > 0 ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-2">
          <span>{chinese ? '已核验站点' : 'Verified origins'}</span>
          {hostFacts.visitedOrigins.map((origin) => (
            <span key={origin} className="break-all">
              {origin}
            </span>
          ))}
        </div>
      ) : null}
      {hostFacts.blockedOrigins.length > 0 ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 text-amber-700 dark:text-amber-300">
          <span>{chinese ? '已拦截站点' : 'Blocked origins'}</span>
          {[...new Set(hostFacts.blockedOrigins.map(({ origin }) => origin))].map((origin) => (
            <span key={origin} className="break-all">
              {origin}
            </span>
          ))}
        </div>
      ) : null}
      {paused ? (
        <div
          data-testid="browser-pause-banner"
          className="mt-1.5 rounded bg-amber-500/10 px-2 py-1 text-amber-800 dark:text-amber-200"
        >
          <div>
            {chinese ? '已暂停等待用户操作' : 'Paused for user action'} · {pauseReason}
          </div>
          {browserSessionId ? (
            <div className="mt-1 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => void act('takeOver')}
                className="rounded border border-current/25 px-2 py-1 hover:bg-amber-500/10 disabled:opacity-50"
              >
                {chinese ? '在浏览器接管' : 'Take over in browser'}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => void act('resume')}
                className="rounded bg-amber-500/20 px-2 py-1 font-medium hover:bg-amber-500/30 disabled:opacity-50"
              >
                {chinese ? '已完成，继续执行' : 'Done, resume'}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="mt-1 text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}
    </div>
  );
}
