import { useEffect, useId, useMemo, useState } from 'react';
import { SegmentedControl, SettingsCard } from '../../../shared/ui';
import {
  EMPTY_DAY,
  formatCompact,
  type UsageAnalytics,
  type UsageDailyEntry,
} from '../model/usageAnalyticsShared';

type Language = 'zh' | 'en';

export function UsageHeatmapDashboard({ language = 'en' }: { language?: Language }) {
  const zh = language === 'zh';
  const rangeLabelId = useId();
  const [range, setRange] = useState(30);
  const [analytics, setAnalytics] = useState<UsageAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [hovered, setHovered] = useState<UsageDailyEntry | null>(null);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setHovered(null);
    const api = window.electronAPI?.oriaCore;
    if (!api?.getHubUsageAnalytics) {
      setAnalytics(null);
      setLoading(false);
      return;
    }
    void api
      .getHubUsageAnalytics({ profile: null, days: range || 365 })
      .then((data) => {
        if (live) setAnalytics(data);
      })
      .catch(() => {
        if (live) setAnalytics(null);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [range]);
  const days = useMemo(() => {
    const map = new Map((analytics?.daily ?? []).map((day) => [day.day, day]));
    const today = new Date();
    return Array.from({ length: range || 365 }, (_, index) => {
      const date = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() - ((range || 365) - 1 - index)
      );
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      return map.get(key) ?? { ...EMPTY_DAY, day: key };
    });
  }, [analytics, range]);
  const chartDays = range ? days : days.slice(-60);
  const totals = analytics?.totals;
  const input = totals?.totalInput ?? 0;
  const output = totals?.totalOutput ?? 0;
  const cache = totals?.totalCacheRead ?? 0;
  const activeDays = days.filter(
    (d) => d.sessions > 0 || d.inputTokens + d.outputTokens + d.cacheReadTokens > 0
  ).length;
  const max = Math.max(
    1,
    ...chartDays.map((d) => d.inputTokens + d.outputTokens + d.cacheReadTokens)
  );
  const models = [...(analytics?.byModel ?? [])].sort(
    (a, b) => b.inputTokens + b.outputTokens - a.inputTokens - a.outputTokens
  );
  const modelTotal = models.reduce((sum, m) => sum + m.inputTokens + m.outputTokens, 0);
  const exact = (n: number) => new Intl.NumberFormat(zh ? 'zh-CN' : 'en-US').format(n);
  const money = (n: number) => `$${n.toFixed(n < 0.01 && n > 0 ? 4 : 2)}`;
  const colors = [
    'var(--oria-accent)',
    'var(--oria-text-primary)',
    'var(--oria-text-secondary)',
    'var(--oria-text-muted)',
  ];
  const hasData =
    !!analytics &&
    (input + output + cache > 0 ||
      (totals?.totalSessions ?? 0) > 0 ||
      analytics.daily.some((d) => d.sessions > 0));
  return (
    <div data-usage-dashboard className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-text-100">
          {zh ? '用量与统计' : 'Usage & Analytics'}
        </h2>
        <span id={rangeLabelId} className="sr-only">
          {zh ? '时间范围' : 'Time range'}
        </span>
        <SegmentedControl
          aria-labelledby={rangeLabelId}
          size="sm"
          value={String(range)}
          options={[7, 30, 0].map((value) => ({
            value: String(value),
            label: value ? `${value}${zh ? ' 天' : 'd'}` : zh ? '全部' : 'All',
          }))}
          onChange={(value) => setRange(Number(value))}
        />
      </div>
      {loading ? (
        <SettingsCard role="status" className="p-5 text-sm text-text-400">
          {zh ? '正在加载用量记录…' : 'Loading usage records…'}
        </SettingsCard>
      ) : !analytics ? (
        <SettingsCard role="alert" className="p-5 text-sm text-text-400">
          {zh ? '无法加载用量记录' : 'Could not load usage records'}
        </SettingsCard>
      ) : !hasData ? (
        <SettingsCard className="p-5 text-sm text-text-400">
          {zh
            ? '暂无用量记录。开始对话后，用量将显示在这里。'
            : 'No usage records yet. Usage will appear here after you start a conversation.'}
        </SettingsCard>
      ) : (
        <>
          <SettingsCard data-usage-summary className="grid grid-cols-2 sm:grid-cols-4">
            {[
              [
                zh ? '总 Token' : 'Total tokens',
                formatCompact(input + output + cache, language),
                '',
              ],
              [zh ? '缓存读取' : 'Cached tokens', formatCompact(cache, language), ''],
              [zh ? '预估消耗' : 'Estimated spend', money(totals?.totalEstimatedCost ?? 0), ''],
              [
                zh ? '活跃会话' : 'Sessions',
                exact(totals?.totalSessions ?? 0),
                `${activeDays} ${zh ? '个活跃日' : 'active days'}`,
              ],
            ].map(([label, value, detail], i) => (
              <div
                key={label}
                className={`min-w-0 px-4 py-4 ${i % 2 ? 'border-l border-border-subtle' : ''} ${i >= 2 ? 'border-t border-border-subtle sm:border-t-0 sm:border-l' : ''}`}
              >
                <div className="text-xs text-text-400">{label}</div>
                <div className="mt-2 truncate text-xl font-medium tabular-nums text-text-100">
                  {value}
                </div>
                {detail && <div className="mt-1 text-xs text-text-400">{detail}</div>}
              </div>
            ))}
          </SettingsCard>
          <SettingsCard className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">
                {zh ? '每日 Token 趋势' : 'Daily token trend'}
              </h3>
              <div className="flex gap-3 text-xs text-text-400">
                <span>● {zh ? '输入' : 'Input'}</span>
                <span>◐ {zh ? '输出' : 'Output'}</span>
                <span>○ {zh ? '缓存' : 'Cache'}</span>
              </div>
            </div>
            <div className="relative mt-4" onMouseLeave={() => setHovered(null)}>
              <svg
                viewBox="0 0 600 160"
                preserveAspectRatio="none"
                className="h-40 w-full"
                role="img"
                aria-label={zh ? '每日 Token 堆叠柱状图' : 'Daily stacked token bar chart'}
              >
                {[0, 1, 2, 3].map((i) => (
                  <line
                    key={i}
                    x1="0"
                    x2="600"
                    y1={i * 50 + 8}
                    y2={i * 50 + 8}
                    stroke="var(--oria-border-hairline)"
                    strokeWidth="1"
                  />
                ))}
                {chartDays.map((day, i) => {
                  const step = 600 / chartDays.length;
                  const width = Math.min(16, step * 0.6);
                  let y = 158;
                  return (
                    <g
                      key={day.day}
                      onMouseEnter={() => setHovered(day)}
                      onFocus={() => setHovered(day)}
                      tabIndex={0}
                      aria-label={`${day.day}: ${exact(day.inputTokens)} input, ${exact(day.outputTokens)} output, ${exact(day.cacheReadTokens)} cache, ${exact(day.sessions)} sessions`}
                    >
                      <rect x={i * step} y="0" width={step} height="160" fill="transparent" />
                      {[day.inputTokens, day.outputTokens, day.cacheReadTokens].map((value, j) => {
                        const height = (value / max) * 145;
                        y -= height;
                        return (
                          <rect
                            key={j}
                            x={i * step + (step - width) / 2}
                            y={y}
                            width={width}
                            height={height}
                            fill="var(--oria-accent)"
                            opacity={[1, 0.6, 0.3][j]}
                          />
                        );
                      })}
                    </g>
                  );
                })}
              </svg>
              <div className="mt-2 flex justify-between text-xs text-text-400">
                <span>{chartDays[0]?.day}</span>
                <span>{chartDays.at(-1)?.day}</span>
              </div>
              {hovered && (
                <div
                  role="tooltip"
                  className="pointer-events-none absolute right-2 top-1 rounded-lg border border-border-subtle bg-panel px-3 py-2 text-xs leading-5 text-text-200 shadow-modal"
                >
                  <div className="font-medium text-text-100">{hovered.day}</div>
                  <div>
                    {zh ? '输入' : 'Input'}: {exact(hovered.inputTokens)}
                  </div>
                  <div>
                    {zh ? '输出' : 'Output'}: {exact(hovered.outputTokens)}
                  </div>
                  <div>
                    {zh ? '缓存' : 'Cache'}: {exact(hovered.cacheReadTokens)}
                  </div>
                  <div>
                    {zh ? '会话' : 'Sessions'}: {exact(hovered.sessions)}
                  </div>
                </div>
              )}
            </div>
            {!range && (
              <p className="mt-2 text-xs text-text-400">
                {zh
                  ? '图表显示最近 60 天；汇总涵盖最近 365 天。'
                  : 'Chart shows the last 60 days; totals cover the last 365 days.'}
              </p>
            )}
          </SettingsCard>
          <SettingsCard data-usage-models className="p-4">
            <h3 className="text-sm font-medium">{zh ? '模型分布' : 'Model breakdown'}</h3>
            <div className="mt-4 flex h-2 overflow-hidden rounded-full bg-control">
              {models.map((m, i) => (
                <div
                  key={m.model}
                  style={{
                    width: `${modelTotal ? ((m.inputTokens + m.outputTokens) / modelTotal) * 100 : 0}%`,
                    background: colors[i % colors.length],
                    opacity: i >= colors.length ? 0.5 : 1,
                  }}
                />
              ))}
            </div>
            <div className="mt-3">
              {models.map((m, i) => {
                const share = modelTotal
                  ? ((m.inputTokens + m.outputTokens) / modelTotal) * 100
                  : 0;
                return (
                  <div
                    key={m.model}
                    data-usage-model={m.model}
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle py-3 last:border-b-0"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm text-text-100">
                        <span
                          className="mr-2 inline-block h-2 w-2 rounded-full"
                          style={{ background: colors[i % colors.length] }}
                        />
                        {m.model}
                      </div>
                      <div className="mt-1 text-xs text-text-400">
                        {exact(m.apiCalls)} {zh ? '次调用' : 'calls'} · {zh ? '输入' : 'in'}{' '}
                        {formatCompact(m.inputTokens, language)} · {zh ? '输出' : 'out'}{' '}
                        {formatCompact(m.outputTokens, language)} · {zh ? '缓存' : 'cache'} —
                      </div>
                    </div>
                    <div className="text-right text-xs tabular-nums text-text-400">
                      <div className="text-text-100">{money(m.estimatedCost)}</div>
                      <div className="mt-1">{share.toFixed(1)}%</div>
                      <div className="mt-1 h-1 w-20 rounded-full bg-control">
                        <div
                          className="h-full rounded-full bg-accent"
                          style={{ width: `${share}%` }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-xs leading-5 text-text-400">
              {zh
                ? '模型缓存明细不可用。预估消耗由网关按模型定价计算，实际扣费以账单为准。统计范围：当前 Bot。'
                : 'Per-model cache data is unavailable. Spend is estimated by the gateway; actual charges depend on your bill. Scope: current Bot.'}
            </p>
          </SettingsCard>
        </>
      )}
    </div>
  );
}
