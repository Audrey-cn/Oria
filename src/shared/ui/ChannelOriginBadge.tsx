const labels: Record<Exclude<DaemonOriginChannel, 'desktop'>, { zh: string; en: string }> = {
  feishu: { zh: '飞书', en: 'Feishu' },
  telegram: { zh: 'Telegram', en: 'Telegram' },
  wechat: { zh: '微信', en: 'WeChat' },
  dingtalk: { zh: '钉钉', en: 'DingTalk' },
  cron: { zh: '定时', en: 'Cron' },
  cli: { zh: 'CLI', en: 'CLI' },
};

export function ChannelOriginBadge({
  channel,
  language,
  unreadCount = 0,
}: {
  channel?: Exclude<DaemonOriginChannel, 'desktop'>;
  language: 'zh' | 'en';
  unreadCount?: number;
}) {
  if (!channel && unreadCount <= 0) return null;
  return (
    <span
      style={{
        display: 'inline-flex',
        flexShrink: 0,
        alignItems: 'center',
        gap: 4,
        border: '1px solid var(--oria-border-subtle)',
        borderRadius: 4,
        padding: '1px 5px',
        color: 'var(--oria-text-secondary)',
        background: 'var(--oria-surface-floating)',
        fontSize: 'var(--oria-text-caption)',
      }}
    >
      {channel && <span>{labels[channel][language]}</span>}
      {unreadCount > 0 && (
        <span
          aria-label={language === 'zh' ? `${unreadCount} 条未读` : `${unreadCount} unread`}
          style={{
            borderRadius: 10,
            padding: '0 5px',
            background: 'var(--oria-text-secondary)',
            color: 'var(--oria-surface-floating)',
          }}
        >
          {unreadCount}
        </span>
      )}
    </span>
  );
}
