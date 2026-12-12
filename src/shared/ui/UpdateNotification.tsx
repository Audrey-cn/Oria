import { Download, RefreshCw, X } from 'lucide-react';
import type { AppSettings } from '../types/app-settings';
import { resolveLocale } from '../i18n';

interface UpdateNotificationProps {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'error';
  updateInfo: { version: string; releaseNotes?: string } | null;
  downloadProgress: {
    percent: number;
    bytesPerSecond: number;
    transferred: number;
    total: number;
  } | null;
  errorMessage: string | null;
  language: AppSettings['language'];
  onDownload: () => void;
  onInstall: () => void;
  onDismiss: () => void;
}

const t = {
  en: {
    updateAvailable: 'Update available',
    version: 'v{version}',
    download: 'Download',
    downloading: 'Downloading...',
    installNow: 'Restart & Install',
    installLater: 'Later',
    checking: 'Checking for updates...',
    error: 'Update error',
    speed: '{mbps} MB/s',
  },
  zh: {
    updateAvailable: '有可用更新',
    version: 'v{version}',
    download: '下载',
    downloading: '下载中...',
    installNow: '重启并安装',
    installLater: '稍后',
    checking: '正在检查更新...',
    error: '更新出错',
    speed: '{mbps} MB/s',
  },
} as const;

function formatSpeed(bytesPerSecond: number, lang: 'en' | 'zh'): string {
  const mbps = (bytesPerSecond / 1024 / 1024).toFixed(1);
  return t[lang].speed.replace('{mbps}', mbps);
}

export function UpdateNotification({
  status,
  updateInfo,
  downloadProgress,
  errorMessage,
  language,
  onDownload,
  onInstall,
  onDismiss,
}: UpdateNotificationProps) {
  if (status === 'idle' || status === 'checking') return null;

  const label = t[resolveLocale(language)];

  return (
    <div className="pointer-events-auto fixed bottom-4 left-1/2 z-50 -translate-x-1/2 animate-in slide-in-from-bottom-4 fade-in duration-300">
      <div className="flex items-center gap-3 rounded-xl border border-border bg-panel px-4 py-3 shadow-lg">
        {status === 'available' && (
          <>
            <RefreshCw size={16} className="shrink-0 text-accent" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-text-100">{label.updateAvailable}</div>
              {updateInfo && (
                <div className="text-xs text-text-400">
                  {label.version.replace('{version}', updateInfo.version)}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onDownload}
              className="ml-2 inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-hover"
            >
              <Download size={12} />
              {label.download}
            </button>
            <button
              type="button"
              onClick={onDismiss}
              aria-label={label.installLater}
              className="ml-1 flex h-6 w-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
            >
              <X size={14} />
            </button>
          </>
        )}

        {status === 'downloading' && (
          <>
            <Download size={16} className="shrink-0 animate-pulse text-accent" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-text-100">{label.downloading}</div>
              <div className="mt-1 h-1.5 w-40 overflow-hidden rounded-full bg-control">
                <div
                  className="h-full rounded-full bg-accent transition-all duration-300"
                  style={{ width: `${downloadProgress?.percent ?? 0}%` }}
                />
              </div>
              {downloadProgress && (
                <div className="mt-0.5 text-[10px] text-text-500">
                  {Math.round(downloadProgress.percent)}% ·{' '}
                  {formatSpeed(downloadProgress.bytesPerSecond, resolveLocale(language))}
                </div>
              )}
            </div>
          </>
        )}

        {status === 'downloaded' && (
          <>
            <RefreshCw size={16} className="shrink-0 text-success" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-text-100">{label.installNow}</div>
              {updateInfo && (
                <div className="text-xs text-text-400">
                  {label.version.replace('{version}', updateInfo.version)}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onInstall}
              className="ml-2 inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-hover"
            >
              {label.installNow}
            </button>
            <button
              type="button"
              onClick={onDismiss}
              aria-label={label.installLater}
              className="ml-1 flex h-6 w-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
            >
              <X size={14} />
            </button>
          </>
        )}

        {status === 'error' && (
          <>
            <X size={16} className="shrink-0 text-danger" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-text-100">{label.error}</div>
              {errorMessage && <div className="text-xs text-text-400">{errorMessage}</div>}
            </div>
            <button
              type="button"
              onClick={onDismiss}
              aria-label={label.installLater}
              className="ml-1 flex h-6 w-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
            >
              <X size={14} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
