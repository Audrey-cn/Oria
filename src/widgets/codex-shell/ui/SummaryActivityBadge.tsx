export function SummaryActivityBadge({
  count,
  language,
  needsAttention = false,
}: {
  count: number;
  language: string;
  needsAttention?: boolean;
}) {
  const value = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (value === 0 && !needsAttention) return null;
  return (
    <span
      data-summary-activity-badge
      data-summary-needs-attention={needsAttention || undefined}
      role="status"
      aria-label={
        needsAttention
          ? language === 'zh'
            ? '后台活动需要关注'
            : 'Background activity needs attention'
          : language === 'zh'
            ? `${value} 项后台活动运行中`
            : `${value} active background activities`
      }
      className={`pointer-events-none absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full border border-border-subtle bg-accent px-1 text-[9px] font-medium leading-none tabular-nums text-accent-fg ${needsAttention ? 'motion-safe:animate-pulse motion-reduce:animate-none' : ''}`}
    >
      {value === 0 ? '!' : value > 99 ? '99+' : value}
    </span>
  );
}
