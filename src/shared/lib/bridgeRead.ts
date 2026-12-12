// Only for read-side recovery. A timeout cannot cancel work in the main process
// and is never evidence that a command is safe to send again.
export function desktopBridgeFailureKind(text: string) {
  if (
    /^(?:(?:read |write )?(?:ERR_IPC_CHANNEL_CLOSED|ECONNRESET|EPIPE)(?: [A-Za-z]?:?[\\/].*)?|WebSocket closed \(\d+\))$/i.test(
      text
    )
  ) {
    return 'connectionLost';
  }
  if (/^ETIMEDOUT$/i.test(text)) return 'requestTimeout';
  if (
    /^No handler registered for 'oria-(?:engine:(?:get-status|list-sessions|list-profiles|get-profile-catalog|get-history|get-history-window|list-approvals|get-hub-action-status)|core-initialization:status)'$/i.test(
      text
    )
  ) {
    return 'starting';
  }
  return null;
}

export function isTransientBridgeFailure(reason: unknown): boolean {
  try {
    const code = typeof reason === 'object' && reason && 'code' in reason ? reason.code : '';
    const message =
      reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '';
    const text = message.replace(/^(?:Error invoking remote method '[^']+': )?(?:Error: )?/, '');
    const transient =
      /^(?:SQLITE_BUSY|connectionLost|requestTimeout|ORIA_CORE_TRANSPORT_CLOSED|Gateway socket is closed|Oria Core JSON-RPC client is closed|Oria Engine WebSocket closed(?: \(code \d+\))?)(?::|$)/i;
    return [code, text].some(
      (value) =>
        typeof value === 'string' &&
        (desktopBridgeFailureKind(value) !== null || transient.test(value))
    );
  } catch {
    return false;
  }
}

export function readBridgeStatus<T>(
  read: () => Promise<T>,
  timeoutMs: number,
  signal: AbortSignal
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('ETIMEDOUT'));
    }, timeoutMs);
    const cancel = () => {
      cleanup();
      reject(signal.reason);
    };
    const cleanup = () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      read().then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (error) => {
          cleanup();
          reject(error);
        }
      );
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
