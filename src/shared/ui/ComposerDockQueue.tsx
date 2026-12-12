export function ComposerDockQueue({ count, language }: { count: number; language?: string }) {
  if (count === 0) return null;
  return (
    <p
      data-composer-dock-queue
      role="status"
      className="mx-auto w-full max-w-[var(--thread-content-max-width)] px-2 text-end text-[11px] text-text-muted"
    >
      {language === 'zh' ? `另有 ${count} 项待处理` : `${count} more queued`}
    </p>
  );
}
