import {
  isOriaCoreLifecycleErrorKind,
  mapOriaCoreComposerError,
} from '../../../shared/lib/oria-core/composer-errors';

export function isBackgroundGatewayFailure(cause: unknown): boolean {
  const { kind } = mapOriaCoreComposerError(cause);
  return isOriaCoreLifecycleErrorKind(kind) || kind === 'requestTimeout';
}

// Only the exact owner check for this read can race a claim. Profile mismatches,
// missing sessions and window authorization denials are not transient.
export function isPendingSessionOwner(cause: unknown, sessionId: string): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return (
    /^(?:Error invoking remote method 'oria-engine:[\w-]+': (?:Error: )?)?Renderer \d+ does not own Oria(?: Core)? session (.+)$/u.exec(
      message
    )?.[1] === sessionId
  );
}

export function isTransientSessionRead(cause: unknown, sessionId?: string): boolean {
  return (
    isBackgroundGatewayFailure(cause) || (!!sessionId && isPendingSessionOwner(cause, sessionId))
  );
}

// Restrict this helper to side-effect-free reads. Re-check authority before
// dispatching a single retry, including when a newer event supplied the data.
export async function readWorkbenchSnapshot<T>(
  read: () => Promise<T>,
  isCurrent: () => boolean,
  sessionId?: string
): Promise<T> {
  try {
    return await read();
  } catch (cause) {
    if (!isCurrent() || !isTransientSessionRead(cause, sessionId)) throw cause;
    await new Promise<void>((resolve) => setTimeout(resolve, 500));
    if (!isCurrent()) throw cause;
    return read();
  }
}

export function isUnsupportedHistoryPage(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return /^(?:Error invoking remote method 'oria-engine:get-history-window': (?:Error: )?)?(?:No handler registered for 'oria-engine:get-history-window'|Oria Core returned an invalid history window|(?:OriaCoreJsonRpcError: )?(?:\[4008\] )?history (?:has no supported page boundary|cursor is no longer in the transcript))$/iu.test(
    message
  );
}
