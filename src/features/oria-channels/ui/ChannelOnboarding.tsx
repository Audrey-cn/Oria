import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button, SettingsCard } from '../../../shared/ui';
import type { ChannelsCopy } from './copy';

type Invoke = NonNullable<typeof window.electronAPI.oriaCore.messagingOnboarding>;
type Result = Awaited<ReturnType<Invoke>>;
type Target = Pick<Parameters<Invoke>[0], 'platformId' | 'profile'>;

export function ChannelOnboarding({
  invoke,
  platformId,
  profile,
  copy,
  disabled,
  hasDraft,
  onActive,
  onSaved,
}: Target & {
  invoke: Invoke;
  copy: ChannelsCopy;
  disabled: boolean;
  hasDraft(): boolean;
  onActive(active: boolean): void;
  onSaved(): void;
}) {
  const [result, setResult] = useState<Result>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const current = useRef<string | null>(null);
  const starting = useRef(false);
  const bot = platformId === 'wecom' || platformId === 'dingtalk' || platformId === 'qqbot';
  const intro = copy[`${platformId}Login`];
  const failure = bot
    ? copy.botFailed
    : platformId === 'whatsapp'
      ? copy.whatsappError
      : copy.loginError;
  const startLabel = bot
    ? copy.botStart
    : platformId === 'feishu'
      ? copy.feishuStart
      : copy.loginStart;
  const whatsapp = platformId === 'whatsapp';
  const telegram = platformId === 'telegram';
  const active = result && ['starting', 'waiting', 'scanned', 'ready'].includes(result.status);

  useEffect(() => {
    return () => {
      const attempt = current.current;
      current.current = null;
      if (attempt) {
        onActive(false);
        void invoke({ profile, platformId, attempt, action: 'cancel' }).catch(() => {});
      }
    };
  }, [invoke, profile, platformId, onActive]);

  function finish(attempt: string, reason = '') {
    if (current.current !== attempt) return;
    current.current = null;
    onActive(false);
    setSaving(false);
    setResult(undefined);
    setError(reason);
    void invoke({ profile, platformId, attempt, action: 'cancel' }).catch(() => {});
  }

  async function request(attempt: string, action: 'start' | 'status' | 'apply') {
    try {
      const next = await invoke({ profile, platformId, attempt, action });
      if (current.current !== attempt) return;
      if (next.attempt !== attempt) throw new Error();
      if (action === 'start') starting.current = false;
      if (next.status === 'ready') setError('');
      if (next.status === 'saved' && action === 'apply') {
        current.current = null;
        onActive(false);
        setSaving(false);
        setResult(next);
        onSaved();
      } else if (next.status === 'expired' || next.status === 'cancelled') {
        finish(attempt, copy.loginExpired);
      } else if (next.status === 'bridge_missing') {
        finish(attempt, copy.whatsappMissing);
      } else if (next.status === 'failed' || action === 'apply') {
        finish(attempt, failure);
      } else {
        setResult(next);
      }
    } catch {
      finish(attempt, failure);
    }
  }

  const expireLogin = useEffectEvent((attempt: string) => finish(attempt, copy.loginExpired));
  const pollLogin = useEffectEvent((attempt: string) => void request(attempt, 'status'));

  useEffect(() => {
    if (!active || !result || saving) return;
    const expire = setTimeout(
      () => expireLogin(result.attempt),
      Math.max(0, result.expiresAt - Date.now())
    );
    const poll =
      result.status === 'ready' || starting.current
        ? undefined
        : setTimeout(() => pollLogin(result.attempt), result.status === 'starting' ? 550 : 1500);
    return () => {
      clearTimeout(expire);
      clearTimeout(poll);
    };
  }, [active, result, saving]);

  function begin() {
    if (current.current) return;
    if (hasDraft()) {
      setError(copy.loginDraft);
      return;
    }
    const attempt = crypto.randomUUID().replaceAll('-', '');
    current.current = attempt;
    starting.current = true;
    onActive(true);
    setResult({
      attempt,
      status: 'starting',
      qr: '',
      identity: '',
      expiresAt: Date.now() + 180000,
    });
    setError('');
    void request(attempt, 'start');
  }

  return (
    <SettingsCard
      className="space-y-2 px-4 py-3 text-xs text-text-300"
      data-channel-login={platformId}
    >
      <p>{intro}</p>
      {active && result ? (
        <>
          <p role="status" className="break-words" data-sensitive>
            {result.status === 'starting'
              ? copy.loginPreparing
              : result.status === 'ready'
                ? bot
                  ? copy.botConfirm(result.identity, platformId)
                  : platformId === 'feishu'
                    ? copy.feishuConfirm(result.identity)
                    : whatsapp
                      ? copy.whatsappConfirm(result.identity)
                      : copy.loginConfirm(result.identity, telegram)
                : result.status === 'scanned'
                  ? whatsapp
                    ? copy.whatsappVerifying
                    : copy.loginScanned
                  : copy.loginScan}
          </p>
          {result.status === 'waiting' && result.qr && (
            <img
              data-sensitive
              alt={copy.loginQr}
              className="w-56 max-w-full [image-rendering:pixelated]"
              src={result.qr}
              draggable={false}
            />
          )}
          <div className="flex flex-wrap gap-2">
            {result.status === 'waiting' && telegram && (
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  try {
                    await invoke({ profile, platformId, attempt: result.attempt, action: 'open' });
                  } catch {
                    if (current.current === result.attempt) setError(copy.loginOpenError);
                  }
                }}
              >
                {copy.loginOpen}
              </Button>
            )}
            {result.status === 'ready' && (
              <Button
                size="sm"
                variant="primary"
                disabled={disabled || saving}
                onClick={() => {
                  if (current.current !== result.attempt) return;
                  setSaving(true);
                  void request(result.attempt, 'apply');
                }}
              >
                {copy.loginSave}
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              onClick={() => finish(result.attempt)}
            >
              {copy.loginCancel}
            </Button>
          </div>
        </>
      ) : result?.status === 'saved' ? (
        <p role="status">{copy.loginSaved}</p>
      ) : (
        <Button size="sm" variant="primary" disabled={disabled} onClick={begin}>
          {error && !bot && platformId !== 'feishu' ? copy.loginRetry : startLabel}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </SettingsCard>
  );
}
