export type SshLatencyBand = 'healthy' | 'degraded' | 'poor' | 'offline';
export type SshReconnectPhase = 'connected' | 'reconnecting' | 'disconnected';

export function classifySshLatencyUi(rttMs: number | null | undefined): SshLatencyBand {
  if (typeof rttMs !== 'number' || !Number.isFinite(rttMs) || rttMs < 0) return 'offline';
  if (rttMs < 120) return 'healthy';
  if (rttMs <= 450) return 'degraded';
  return 'poor';
}

export interface SshLatencyBadgeProps {
  rttMs?: number | null;
  phase?: SshReconnectPhase;
  language?: 'zh' | 'en';
}

const BAND_STYLES: Record<SshLatencyBand, { dot: string; pill: string; zh: string; en: string }> = {
  healthy: {
    dot: 'bg-success',
    pill: 'border-success/30 bg-success/10 text-success',
    zh: '流畅',
    en: 'Healthy',
  },
  degraded: {
    dot: 'bg-warning',
    pill: 'border-warning/30 bg-warning/10 text-warning',
    zh: '偏慢',
    en: 'Degraded',
  },
  poor: {
    dot: 'bg-danger',
    pill: 'border-danger/30 bg-danger/10 text-danger',
    zh: '高延迟',
    en: 'High RTT',
  },
  offline: {
    dot: 'bg-text-500',
    pill: 'border-border-subtle bg-control text-text-400',
    zh: '离线',
    en: 'Offline',
  },
};

export function SshLatencyBadge({
  rttMs = null,
  phase = 'connected',
  language = 'zh',
}: SshLatencyBadgeProps) {
  const zh = language === 'zh';
  if (phase === 'reconnecting') {
    return (
      <span
        data-ssh-latency-badge="reconnecting"
        className="inline-flex items-center gap-1.5 rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-[10px] font-medium text-warning"
      >
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-warning" aria-hidden="true" />
        <span>{zh ? '重连中' : 'Reconnecting'}</span>
      </span>
    );
  }
  const band: SshLatencyBand = phase === 'disconnected' ? 'offline' : classifySshLatencyUi(rttMs);
  const style = BAND_STYLES[band];
  const label =
    band === 'offline' || rttMs === null ? (zh ? style.zh : style.en) : `${Math.round(rttMs)} ms`;

  return (
    <span
      data-ssh-latency-badge={band}
      title={zh ? style.zh : style.en}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium tabular-nums ${style.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
