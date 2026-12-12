// This module also runs before the workbench, translations and styles load.
// Keep log data to a closed vocabulary. Never serialize an event or exception.
type Context =
  'window' | 'promise' | 'bundle' | 'startup' | 'render' | 'catalog' | 'approvals' | 'action';
const knownCodes = [
  'sessionScopeContract',
  'connectionLost',
  'requestTimeout',
  'ERR_IPC_CHANNEL_CLOSED',
  'SQLITE_BUSY',
  'ENOSPC',
  'ETIMEDOUT',
  'ECONNRESET',
] as const;

export function rendererFailureCode(reason: unknown) {
  try {
    const message =
      typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : '';
    if (typeof message === 'string') {
      const prefix = message.slice(0, 160);
      if (/^Unable to preload CSS for /i.test(prefix)) return 'stylesheet';
      if (
        /^(Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module)(?:[:. ]|$)/i.test(
          prefix
        )
      )
        return 'module';
    }
    if (reason && typeof reason === 'object' && 'code' in reason) {
      const code = reason.code;
      const known = knownCodes.find((candidate) => candidate === code);
      if (known) return known;
    }
    if (reason instanceof TypeError) return 'type';
    if (reason instanceof SyntaxError) return 'syntax';
    if (reason instanceof ReferenceError) return 'reference';
    if (reason instanceof RangeError) return 'range';
  } catch {
    // Even inspecting a rejection reason can throw (e.g. a revoked proxy).
  }
  return 'unknown';
}

const recent = new Map<string, number>();
function record(context: Context, code: ReturnType<typeof rendererFailureCode>) {
  try {
    const logger = window.electronAPI?.logger;
    if (!logger?.writeLog) return;
    const now = performance.now();
    for (const [key, time] of recent) {
      if (now - time >= 30_000) recent.delete(key);
    }
    const key = `${context}/${code}`;
    if (recent.has(key) || recent.size >= 8) return;
    recent.set(key, now);
    void logger
      .writeLog('error', 'renderer', 'Renderer failure', { context, code })
      .catch(() => {});
  } catch {
    // A torn-down preload bridge must never trigger another global error.
  }
}

export function reportRendererFailure(context: Context, reason: unknown) {
  record(context, rendererFailureCode(reason));
}

function onError(event: ErrorEvent) {
  const target = event.target;
  if (
    target instanceof HTMLScriptElement ||
    (target instanceof HTMLLinkElement && target.relList.contains('modulepreload'))
  ) {
    record('bundle', 'module');
  } else if (target instanceof HTMLLinkElement && target.relList.contains('stylesheet')) {
    record('bundle', 'stylesheet');
  } else if (event instanceof ErrorEvent) {
    reportRendererFailure('window', event.error ?? event.message);
  }
}
function onRejection(event: PromiseRejectionEvent) {
  reportRendererFailure('promise', event.reason);
}
function onPreload(event: Event) {
  reportRendererFailure('bundle', (event as Event & { payload?: unknown }).payload);
}

// Main installs before the first import. Other windows can share these listeners
// through their root boundary, including during React StrictMode remounts.
let subscribers = 0;
export function installRendererDiagnostics() {
  if (++subscribers === 1) {
    window.addEventListener('error', onError, true);
    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('vite:preloadError', onPreload);
  }
  return () => {
    if (--subscribers !== 0) return;
    window.removeEventListener('error', onError, true);
    window.removeEventListener('unhandledrejection', onRejection);
    window.removeEventListener('vite:preloadError', onPreload);
  };
}
