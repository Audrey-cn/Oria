import { Download, FolderOpen, Pause, Play, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Popover } from '../../../shared/ui/Popover';

type DownloadAction = 'pause' | 'resume' | 'cancel' | 'open' | 'show-in-folder';

function isActiveDownload(item: BrowserViewDownloadEvent) {
  return (
    item.done !== true &&
    (item.state === 'progressing' || (item.state === 'interrupted' && item.done === false))
  );
}

export function BrowserDownloads({
  downloads,
  language,
  onAction,
}: {
  downloads: BrowserViewDownloadEvent[];
  language: 'zh' | 'en';
  onAction(downloadId: string, action: DownloadAction): void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  if (!downloads.length) return null;
  const zh = language === 'zh';
  const active = downloads.filter(isActiveDownload);
  const activeCount = active.length;
  const received = active.reduce((sum, item) => sum + item.receivedBytes, 0);
  const total = active.reduce((sum, item) => sum + item.totalBytes, 0);
  const progress = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : undefined;
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={zh ? `下载 (${activeCount} 个进行中)` : `Downloads (${activeCount} active)`}
        className="relative flex h-7 shrink-0 items-center gap-1 overflow-hidden rounded-md px-2 text-[11px] text-text-400 hover:bg-control-hover"
      >
        <Download size={13} />
        <span>{zh ? '下载' : 'Downloads'}</span>
        {activeCount ? (
          <span className="rounded bg-accent/10 px-1 text-accent">{activeCount}</span>
        ) : null}
        {activeCount ? (
          <span
            className={`absolute bottom-0 left-0 h-0.5 bg-accent ${progress === undefined ? 'w-full animate-pulse' : ''}`}
            style={progress === undefined ? undefined : { width: `${progress}%` }}
          />
        ) : null}
      </button>
      <Popover
        isOpen={open}
        anchorRef={buttonRef}
        viewportBoundary="window"
        onClose={() => {
          setOpen(false);
          buttonRef.current?.focus();
        }}
        className="w-80 max-w-[calc(100vw-16px)] p-3"
      >
        <div className="mb-3 pr-7 text-xs font-medium text-text-200">
          {zh ? '下载' : 'Downloads'}
        </div>
        <div className="max-h-80 space-y-3 overflow-y-auto">
          {downloads.map((item) => {
            const percent =
              item.totalBytes > 0
                ? Math.min(100, Math.round((item.receivedBytes / item.totalBytes) * 100))
                : undefined;
            const actions: Array<{ action: DownloadAction; label: string; icon: typeof Pause }> =
              [];
            if (item.state === 'completed') {
              actions.push(
                { action: 'open', label: zh ? '打开' : 'Open', icon: Play },
                {
                  action: 'show-in-folder',
                  label: zh ? '在 Finder 中显示' : 'Show in Finder',
                  icon: FolderOpen,
                }
              );
            } else if (isActiveDownload(item)) {
              if (item.state === 'interrupted') {
                if (item.canResume)
                  actions.push({ action: 'resume', label: zh ? '继续' : 'Resume', icon: Play });
              } else {
                actions.push({
                  action: item.paused ? 'resume' : 'pause',
                  label: item.paused ? (zh ? '继续' : 'Resume') : zh ? '暂停' : 'Pause',
                  icon: item.paused ? Play : Pause,
                });
              }
              actions.push({ action: 'cancel', label: zh ? '取消' : 'Cancel', icon: X });
            }
            return (
              <div
                key={item.downloadId}
                className="space-y-1.5 rounded-md border border-border-subtle bg-control/50 p-2"
              >
                <div className="truncate text-xs text-text-200" title={item.filename}>
                  {item.filename}
                </div>
                <div
                  role="progressbar"
                  aria-label={item.filename}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  className="h-1 overflow-hidden rounded-full bg-control-active"
                >
                  <div
                    className={`h-full rounded-full bg-accent ${percent === undefined && item.state === 'progressing' ? 'w-full animate-pulse' : ''}`}
                    style={percent === undefined ? undefined : { width: `${percent}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1 text-[10px] text-text-500">
                  <span className="mr-auto">
                    {item.state === 'progressing'
                      ? item.paused
                        ? zh
                          ? '已暂停'
                          : 'Paused'
                        : `${percent === undefined ? '…' : `${percent}%`}`
                      : item.state === 'completed'
                        ? zh
                          ? '已完成'
                          : 'Completed'
                        : item.state === 'cancelled'
                          ? zh
                            ? '已取消'
                            : 'Cancelled'
                          : zh
                            ? '已中断'
                            : 'Interrupted'}
                  </span>
                  {actions.map(({ action, label, icon: Icon }) => (
                    <button
                      key={action}
                      type="button"
                      onClick={() => onAction(item.downloadId, action)}
                      aria-label={`${label} ${item.filename}`}
                      className="flex items-center gap-1 rounded px-1.5 py-1 text-text-400 hover:bg-control-hover hover:text-text-100"
                    >
                      <Icon size={11} />
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </Popover>
    </>
  );
}
