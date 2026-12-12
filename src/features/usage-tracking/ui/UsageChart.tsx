import { useUsageTracking } from '../model';

export function UsageChart() {
  const { summary, totalCost, loading } = useUsageTracking();

  if (loading) {
    return <div className="py-4 text-center text-xs text-text-400">Loading usage data...</div>;
  }

  if (summary.length === 0) {
    return (
      <div className="py-4 text-center text-xs text-text-400">
        No usage data yet. Start a conversation to see statistics.
      </div>
    );
  }

  const maxTokens = Math.max(...summary.map((s) => s.totalInputTokens + s.totalOutputTokens), 1);

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-border bg-panel p-3">
        <div className="text-2xl font-semibold text-text-100">${totalCost.toFixed(4)}</div>
        <div className="text-xs text-text-400 mt-1">Total cost this month</div>
      </div>

      <div className="space-y-2">
        {summary.map((item) => {
          const inputPct = maxTokens > 0 ? (item.totalInputTokens / maxTokens) * 100 : 0;
          const outputPct = maxTokens > 0 ? (item.totalOutputTokens / maxTokens) * 100 : 0;

          return (
            <div
              key={`${item.providerId}-${item.modelId}`}
              className="rounded-lg border border-border bg-panel p-3 space-y-2"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-text-100 truncate">{item.modelId}</span>
                <span className="text-sm text-text-400 ml-2 shrink-0">
                  ${item.totalCostUsd.toFixed(4)}
                </span>
              </div>

              <div className="flex h-2 overflow-hidden rounded-full bg-app">
                <div
                  className="bg-accent transition-all"
                  style={{ width: `${inputPct}%` }}
                  title={`Input: ${item.totalInputTokens.toLocaleString()} tokens`}
                />
                <div
                  className="bg-skill transition-all"
                  style={{ width: `${outputPct}%` }}
                  title={`Output: ${item.totalOutputTokens.toLocaleString()} tokens`}
                />
              </div>

              <div className="flex gap-3 text-[10px] text-text-400">
                <span className="flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full bg-accent" />
                  {(item.totalInputTokens / 1000).toFixed(1)}k in
                </span>
                <span className="flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full bg-skill" />
                  {(item.totalOutputTokens / 1000).toFixed(1)}k out
                </span>
                <span>{item.requestCount} req</span>
                <span>{Math.round(item.avgLatencyMs)}ms avg</span>
                {item.errorCount > 0 && (
                  <span className="text-danger">{item.errorCount} errors</span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-4 text-[10px] text-text-400 pt-1">
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full bg-accent" />
          Input tokens
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full bg-skill" />
          Output tokens
        </span>
      </div>
    </div>
  );
}
