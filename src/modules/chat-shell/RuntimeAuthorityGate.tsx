import { useEffect, useState, type ReactNode } from 'react';
import { useAppStore } from '../../stores/useAppStore';
import { resolveLocale } from '../../shared/i18n';
import {
  resolveRuntimeShellAuthority,
  type RuntimeShellAuthority,
} from './model/resolveRuntimeShellAuthority';

const AUTHORITY_ATTEMPTS = 3;
const AUTHORITY_TIMEOUT_MS = 2500;
const AUTHORITY_RETRY_DELAY_MS = 350;

// The preload exposes Core methods in both modes. Only getAuthority is registered
// in both, so even the first-run and gateway status reads must wait for this gate.
export function RuntimeAuthorityGate({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback: ReactNode;
}) {
  const language = resolveLocale(useAppStore((state) => state.settings.language));
  const [authority, setAuthority] = useState<'loading' | RuntimeShellAuthority>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;

    const connect = async (remaining: number) => {
      let resolved: RuntimeShellAuthority = 'unavailable';
      let retryable = true;
      try {
        const api = window.electronAPI?.oriaCore;
        if (api?.getAuthority) {
          const value = await Promise.race([
            api.getAuthority(),
            new Promise<null>((resolve) => {
              timer = window.setTimeout(() => resolve(null), AUTHORITY_TIMEOUT_MS);
            }),
          ]);
          resolved = resolveRuntimeShellAuthority(true, value);
          // The main process fixes its authority for the lifetime of the app.
          retryable = value !== 'legacy-dev';
        }
      } catch {
        // The bridge can still be starting. Retry the read-only handshake.
      } finally {
        window.clearTimeout(timer);
      }

      if (signal.aborted) return;
      if (retryable && resolved === 'unavailable' && remaining > 1) {
        timer = window.setTimeout(() => void connect(remaining - 1), AUTHORITY_RETRY_DELAY_MS);
      } else {
        setAuthority(resolved);
      }
    };

    void connect(AUTHORITY_ATTEMPTS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [attempt]);

  if (authority === 'loading') {
    return <>{fallback}</>;
  }
  if (authority === 'unavailable') {
    return (
      <div
        data-oria-core-runtime-unavailable
        role="alert"
        className="flex h-full items-center justify-center bg-app px-6 text-center text-sm text-text-300"
      >
        <div className="max-w-sm rounded-xl border border-border-subtle bg-panel p-5">
          <p className="font-medium text-text-100">
            {language === 'zh' ? '暂时无法连接到对话' : 'Chat is temporarily unavailable'}
          </p>
          <button
            type="button"
            className="mt-3 rounded-md bg-control px-3 py-1.5 text-text-100 hover:bg-control-hover"
            onClick={() => {
              setAuthority('loading');
              setAttempt((current) => current + 1);
            }}
          >
            {language === 'zh' ? '重新连接' : 'Reconnect'}
          </button>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
