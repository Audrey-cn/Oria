import { useSyncExternalStore } from 'react';
import { isMainWorkspaceWindow } from '../lib/workspaceWindow';

type Updater = NonNullable<ElectronAPI['autoUpdater']>;
type CheckResult = Awaited<ReturnType<Updater['checkForUpdates']>>;
type Update =
  | { status: 'idle' | 'checking' | 'current' | 'error' | 'unavailable' }
  | { status: 'available'; version: string; canInstall: boolean }
  | { status: 'downloading'; version: string; percent: number }
  | { status: 'ready' | 'installing' | 'download-error' | 'install-error'; version: string };

const idle: Update = { status: 'idle' };
const progress = (value = 0) =>
  Number.isFinite(value) ? Math.max(0, Math.min(100, Math.floor(value))) : 0;

// One session per preload bridge. Closing Settings never resets an in-flight transfer.
function createSession(api?: Updater) {
  let update: Update = idle;
  let dismissed = '';
  let transfer = 0;
  const listeners = new Set<() => void>();
  const publish = (next: Update) => {
    update = next;
    listeners.forEach((listener) => listener());
  };

  function applyResult(result: CheckResult) {
    if (result.status === 'error' || result.status === 'unavailable') {
      publish({ status: result.status });
      return;
    }
    if (result.status === 'current') {
      publish({ status: 'current' });
      return;
    }
    const version = result.version?.trim().replace(/^v/i, '');
    if (!version || !result.available) {
      // Older bridges cannot distinguish a failed check from a current version.
      publish({ status: 'error' });
      return;
    }
    const canInstall = result.canInstall === true && isMainWorkspaceWindow();
    if (canInstall && result.status === 'downloading') {
      publish({ status: 'downloading', version, percent: progress(result.percent) });
    } else if (canInstall && result.status === 'ready') {
      publish({ status: 'ready', version });
    } else {
      publish({ status: 'available', version, canInstall });
    }
  }

  function bindEvents() {
    const dispose = [
      api?.onUpdateAvailable?.((info) => {
        if (
          update.status === 'idle' ||
          update.status === 'current' ||
          update.status === 'available'
        ) {
          applyResult({ ...info, available: true });
        }
      }),
      api?.onUpdateNotAvailable?.(() => {
        if (update.status === 'idle' || update.status === 'available')
          publish({ status: 'current' });
      }),
      api?.onDownloadProgress?.(({ percent }) => {
        if (update.status === 'downloading') publish({ ...update, percent: progress(percent) });
      }),
      api?.onUpdateDownloaded?.(() => {
        if (update.status === 'downloading') publish({ status: 'ready', version: update.version });
      }),
      api?.onError?.(() => {
        // A failed provider check can still recover through the main-process fallback.
        if (update.status === 'downloading')
          publish({ status: 'download-error', version: update.version });
        if (update.status === 'installing')
          publish({ status: 'install-error', version: update.version });
      }),
    ];
    return () => dispose.forEach((remove) => remove?.());
  }

  let unbind: (() => void) | undefined;
  const subscribe = (listener: () => void) => {
    if (!listeners.size) unbind = bindEvents();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) unbind?.();
    };
  };

  async function check() {
    if (['checking', 'downloading', 'ready', 'installing'].includes(update.status)) return;
    if (!isMainWorkspaceWindow() || !api?.checkForUpdates)
      return publish({ status: 'unavailable' });
    const checking = { status: 'checking' } as const;
    publish(checking);
    try {
      const result = await api.checkForUpdates();
      if (update === checking) applyResult(result);
    } catch {
      if (update === checking) publish({ status: 'error' });
    }
  }

  async function download() {
    if (!api || update.status !== 'available' || !update.canInstall) return;
    const { version } = update;
    const attempt = ++transfer;
    publish({ status: 'downloading', version, percent: 0 });
    const ok = await api.downloadUpdate().catch(() => false);
    const latest = snapshot();
    if (attempt === transfer && latest.status === 'downloading' && latest.version === version) {
      publish({ status: ok ? 'ready' : 'download-error', version });
    }
  }

  async function install(version: string) {
    if (!api || update.status !== 'ready' || update.version !== version) return;
    publish({ status: 'installing', version });
    const ok = await api.quitAndInstall().catch(() => false);
    if (!ok && snapshot().status === 'installing') publish({ status: 'install-error', version });
  }

  const snapshot = () => update;
  const noticeKey = () => ('version' in update ? update.status + ':' + update.version : '');
  return {
    subscribe,
    snapshot,
    check,
    download,
    install,
    async checkOnLaunch() {
      if (!isMainWorkspaceWindow() || update.status !== 'idle' || !api?.isEnabled) return;
      const enabled = await api.isEnabled().catch(() => false);
      if (enabled && snapshot().status === 'idle' && listeners.size) await check();
    },
    dismiss() {
      dismissed = noticeKey();
      publish({ ...update });
    },
    isDismissed: () => dismissed === noticeKey(),
  };
}

const sessions = new WeakMap<Updater, ReturnType<typeof createSession>>();
const unavailable = createSession();

export function useAppUpdate() {
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.autoUpdater;
  if (api && !sessions.has(api)) sessions.set(api, createSession(api));
  const session = api ? sessions.get(api)! : unavailable;
  const update = useSyncExternalStore(session.subscribe, session.snapshot, () => idle);
  return { update, session };
}
