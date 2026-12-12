import { tLang } from '../../../shared/i18n';
import type { CapabilityActionAccess } from '../../../entities/thread-runtime';

export function ChatShellCapabilityLoadingFallback({ language }: { language: string }) {
  return (
    <div
      data-capability-loading-fallback
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="flex h-full min-h-0 items-center justify-center bg-app px-6 text-sm text-text-400"
    >
      {tLang(language, 'chat.loading')}
    </div>
  );
}

export function ChatShellCapabilityState({
  access,
  error,
  language,
  onRetry,
  children,
}: {
  access: CapabilityActionAccess;
  error?: string;
  language: string;
  onRetry: () => void;
  children: React.ReactNode;
}) {
  const isZh = language === 'zh';
  if (access.status === 'loading')
    return <ChatShellCapabilityLoadingFallback language={language} />;
  if (!access.enabled) {
    return (
      <div
        data-capability-read-state={access.status}
        role="status"
        className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-app px-6 text-center text-sm text-text-400"
      >
        <p>
          {error ??
            access.summary ??
            (isZh ? '此功能当前不可用。' : 'This capability is currently unavailable.')}
        </p>
        {access.status === 'error' ? (
          <button type="button" onClick={onRetry} className="rounded-md bg-control px-3 py-1.5">
            {isZh ? '重试' : 'Retry'}
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div data-capability-read-state={access.status} className="flex h-full min-h-0 flex-col">
      {access.status === 'stale' ? (
        <div className="flex items-center justify-between gap-3 border-b border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning">
          <span>
            {error ?? (isZh ? '功能状态可能已过期。' : 'Capability status may be stale.')}
          </span>
          <button type="button" onClick={onRetry}>
            {isZh ? '重试' : 'Retry'}
          </button>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 overflow-hidden">{children}</div>
    </div>
  );
}
