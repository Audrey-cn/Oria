import { useCallback, useEffect, useRef } from 'react';
import { mapOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';

export function transientReadFailure(cause: unknown) {
  const { kind } = mapOriaCoreComposerError(cause);
  return kind === 'starting' || kind === 'connectionLost' || kind === 'requestTimeout';
}

/** A ready event can arrive before the failed IPC settles. Never replay a
 * claim with an uncertain outcome, only a refusal before the gateway started. */
export function useBotReadRecovery() {
  const pending = useRef(new Set<() => void>());
  const wakeReads = useCallback(() => {
    for (const wake of pending.current) wake();
  }, []);
  useEffect(() => wakeReads, [wakeReads]);

  const readSnapshot = useCallback(
    async <T>(read: () => Promise<T>, current: () => boolean, mode: 'read' | 'claim' = 'read') => {
      try {
        return await read();
      } catch (cause) {
        const retryable =
          mode === 'claim'
            ? mapOriaCoreComposerError(cause).kind === 'starting'
            : transientReadFailure(cause);
        if (!current() || !retryable) throw cause;
        await new Promise<void>((resolve) => {
          const wake = () => {
            clearTimeout(timer);
            pending.current.delete(wake);
            resolve();
          };
          const timer = setTimeout(wake, 1000);
          pending.current.add(wake);
        });
        if (!current()) throw cause;
        return read();
      }
    },
    []
  );
  return { readSnapshot, wakeReads };
}

export type BotSnapshotReader = ReturnType<typeof useBotReadRecovery>['readSnapshot'];
