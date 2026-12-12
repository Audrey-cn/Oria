import '../../../shared/ui/proposal-card.css';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ExternalLink, Monitor } from 'lucide-react';
import {
  companionScreenOptions,
  DEFAULT_CONFIG,
  isDefaultBotProfile,
  readCompanionConfig,
  resolveEffectiveCompanionConfig,
} from '../hooks/useBotEnvironment';
import type { BotLanguage } from '../model/types';
import './bot-interactive-cards.css';
import './bot-nextgen-cards.css';

export const takeoverReplies = { zh: '我已完成，继续执行', en: 'I’m done, continue' };
const legacyTakeoverVerifyReplies = {
  zh: '我已关闭电脑授权窗口，请核验当前登录/确认状态：若已完成请继续执行；若尚未完成请告知并暂停等待。',
  en: 'I closed the computer window. Please verify whether sign-in/confirmation is complete: continue if done, otherwise pause and let me know.',
};

export const takeoverVerifyReplies = {
  zh: `${legacyTakeoverVerifyReplies.zh} 如果尚未完成，请用 oria-takeover-request 卡片标记 status 为 retry_required。`,
  en: `${legacyTakeoverVerifyReplies.en} If it is incomplete, return an oria-takeover-request card with status set to retry_required.`,
};

export const takeoverStopReplies = {
  zh: '请停止本次任务并确认已停止。',
  en: 'Stop this task and acknowledge that it has stopped.',
};

export function isTakeoverResumeReply(text: string) {
  const reply = text.trim();
  return (
    Object.values(takeoverReplies).some((value) => value === reply) ||
    Object.values(takeoverVerifyReplies).includes(reply) ||
    Object.values(legacyTakeoverVerifyReplies).includes(reply)
  );
}

type TakeoverState =
  | 'idle'
  | 'opening'
  | 'open'
  | 'checking-connection'
  | 'connection-needed'
  | 'verifying'
  | 'stopping'
  | 'stopped'
  | 'resumed'
  | 'retry';

type ComputerWindowState = Parameters<
  Parameters<NonNullable<ElectronAPI['sandbox']>['onComputerWindowState']>[0]
>[0];

// The native viewer is a singleton, so at most one card owns its close event.
let windowOwner: (() => void) | null = null;

async function canVerifyAfterClose(state: ComputerWindowState) {
  if (state.connected !== undefined) return state.connected;
  const sandbox = window.electronAPI?.sandbox;
  try {
    const companion = await sandbox?.companionScreenStatus?.();
    if (companion) return companion.state === 'connected';
    const desktop = await sandbox?.desktopStatus?.();
    return !desktop || desktop.state === 'running';
  } catch {
    return false;
  }
}

async function reconnectCompanion(profile: string | null, isCurrent: () => boolean) {
  const api = window.electronAPI;
  const sandbox = api?.sandbox;
  if (!sandbox?.companionScreenConnect) return;
  const status = await sandbox.companionScreenStatus?.();
  if (status?.state === 'connected' || status?.state === 'connecting' || !isCurrent()) return;
  const ownConfig = await readCompanionConfig(api.oriaCoreRuntime, profile);
  if (!ownConfig || !isCurrent()) return;
  const defaultConfig =
    !isDefaultBotProfile(profile) && !ownConfig.sshHost
      ? ((await readCompanionConfig(api.oriaCoreRuntime, null)) ?? DEFAULT_CONFIG)
      : DEFAULT_CONFIG;
  if (!isCurrent()) return;
  const { config } = resolveEffectiveCompanionConfig(profile, ownConfig, defaultConfig);
  const options = companionScreenOptions(config);
  if (options.host) await sandbox.companionScreenConnect(options);
}

export function HumanTakeoverCard({
  reason,
  status,
  language,
  profile,
  openDisabled = false,
  resumeDisabled = false,
  superseded = false,
  onResume,
}: {
  reason?: string;
  status?: string;
  language: BotLanguage;
  profile?: string | null;
  openDisabled?: boolean;
  resumeDisabled?: boolean;
  superseded?: boolean;
  onResume: (reply: string) => Promise<boolean>;
}) {
  const zh = language === 'zh';
  const [state, setState] = useState<TakeoverState>('idle');
  const [error, setError] = useState('');
  const releaseWindow = useRef<(() => void) | null>(null);
  const sending = useRef(false);
  const mounted = useRef(false);
  const complete =
    state === 'resumed' || /^(?:completed?|resolved|resumed|done)$/i.test(status ?? '');
  const cancelled = /^(?:cancelled|canceled|expired)$/i.test(status ?? '');
  const stopped = state === 'stopped' || status === 'stopped';
  const connectionNeeded = state === 'connection-needed';
  const verificationQueued = state === 'verifying' && resumeDisabled && !sending.current;
  const paused =
    connectionNeeded ||
    verificationQueued ||
    state === 'retry' ||
    /^(?:paused|incomplete|retry|retry_required|unverified)$/i.test(status ?? '');
  const busy = ['opening', 'open', 'checking-connection', 'verifying', 'stopping'].includes(state);
  const canOpen = (!busy || verificationQueued) && !openDisabled;
  const title = zh
    ? '需要你在画面中完成登录或人工确认'
    : 'Sign in or confirm in the computer window';

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      releaseWindow.current?.();
    };
  }, []);

  useLayoutEffect(() => {
    if (cancelled || complete || superseded) releaseWindow.current?.();
  }, [cancelled, complete, superseded]);

  useEffect(() => {
    if (
      state !== 'verifying' ||
      resumeDisabled ||
      complete ||
      cancelled ||
      superseded ||
      sending.current
    )
      return;
    sending.current = true;
    async function send() {
      try {
        const reply = takeoverVerifyReplies[language];
        if (!(await onResume(reply))) throw new Error();
        if (mounted.current) setState('resumed');
      } catch {
        if (!mounted.current) return;
        setError(zh ? '继续指令发送失败，请重试。' : 'Could not send your reply. Try again.');
        setState('retry');
      } finally {
        sending.current = false;
      }
    }
    void send();
  }, [cancelled, complete, language, onResume, resumeDisabled, state, superseded, zh]);

  async function openAuthorization() {
    if (!canOpen || releaseWindow.current) return;
    if (windowOwner) {
      setError(zh ? '请先关闭当前授权窗口。' : 'Close the current authorization window first.');
      return;
    }
    setError('');
    setState('opening');
    const sandbox = window.electronAPI?.sandbox;
    let unsubscribe: (() => void) | undefined;
    let opened = false;
    let closeState: ComputerWindowState | undefined;
    function release() {
      unsubscribe?.();
      unsubscribe = undefined;
      if (windowOwner === release) windowOwner = null;
      if (releaseWindow.current === release) releaseWindow.current = null;
    }
    async function handleClose() {
      if (!opened || !closeState || releaseWindow.current !== release) return;
      unsubscribe?.();
      unsubscribe = undefined;
      windowOwner = null;
      setState('checking-connection');
      const connected = await canVerifyAfterClose(closeState);
      if (releaseWindow.current !== release) return;
      release();
      setState(connected ? 'verifying' : 'connection-needed');
    }
    releaseWindow.current = release;
    windowOwner = release;
    try {
      if (connectionNeeded && profile !== undefined) {
        await reconnectCompanion(profile, () => releaseWindow.current === release);
      }
      if (releaseWindow.current !== release) return;
      unsubscribe = sandbox?.onComputerWindowState?.((next) => {
        if (next.open || closeState || releaseWindow.current !== release) return;
        closeState = next;
        void handleClose();
      });
      const result = await sandbox?.computerWindowOpen?.({ takeover: true, language });
      if (!result?.open || !unsubscribe) throw new Error();
      if (releaseWindow.current !== release) return;
      opened = true;
      setState('open');
      void handleClose();
    } catch {
      if (releaseWindow.current !== release) return;
      release();
      setState('connection-needed');
    }
  }

  async function stopTask() {
    if (sending.current || resumeDisabled || busy) return;
    sending.current = true;
    setError('');
    setState('stopping');
    try {
      if (!(await onResume(takeoverStopReplies[language]))) throw new Error();
      if (mounted.current) setState('stopped');
    } catch {
      if (!mounted.current) return;
      setError(zh ? '停止指令发送失败，请重试。' : 'Could not send the stop request. Try again.');
      setState(state);
    } finally {
      sending.current = false;
    }
  }

  if (complete || cancelled || stopped) {
    const label = complete
      ? zh
        ? '已交回核验并继续执行'
        : 'Resumed'
      : stopped
        ? zh
          ? '已请求停止'
          : 'Stop requested'
        : zh
          ? '请求已结束'
          : 'Request closed';
    return (
      <p role="status" className="ncc-proposal-receipt" data-bot-takeover-card>
        <span aria-hidden="true">{complete ? '✓' : '−'}</span>
        <span>{label}</span>
      </p>
    );
  }

  if (superseded) {
    return (
      <p className="bot-takeover-skipped" data-bot-takeover-card role="status">
        {zh ? '已跳过' : 'Skipped'}
      </p>
    );
  }

  return (
    <section
      className="bot-interactive-card bot-takeover-card"
      data-bot-takeover-card
      aria-label={title}
    >
      <header className="bot-interactive-heading">
        <span className="ncc-card-icon-badge" aria-hidden="true">
          <Monitor size={16} strokeWidth={1.75} />
        </span>
        <div>
          <h3>{title}</h3>
          {reason && !paused && <p className="bot-takeover-reason">{reason}</p>}
        </div>
      </header>
      {state === 'checking-connection' || (state === 'verifying' && !verificationQueued) ? (
        <p role="status" className="bot-takeover-outcome">
          {zh ? '正在核验授权状态…' : 'Verifying status…'}
        </p>
      ) : paused && (!busy || verificationQueued) ? (
        <p role="status" className="bot-takeover-hint">
          {zh ? '授权尚未核验' : 'Authorization unverified'}
        </p>
      ) : state === 'open' ? (
        <p role="status" className="bot-takeover-hint">
          {zh ? '完成后请关闭电脑窗口。' : 'Close the computer window when finished.'}
        </p>
      ) : null}
      <div className="bot-interactive-actions">
        <button
          type="button"
          className="bot-interactive-primary"
          disabled={!canOpen}
          onClick={() => void openAuthorization()}
        >
          {paused ? (zh ? '重新授权' : 'Authorize again') : zh ? '前往授权' : 'Authorize in window'}
          <ExternalLink size={13} aria-hidden="true" />
        </button>
        {((paused && (!busy || verificationQueued)) || state === 'stopping') && (
          <button
            type="button"
            className="bot-takeover-text-action"
            disabled={resumeDisabled || busy}
            onClick={() => void stopTask()}
          >
            {zh ? '停止本次任务' : 'Stop this task'}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="bot-interactive-error">
          {error}
        </p>
      )}
    </section>
  );
}
