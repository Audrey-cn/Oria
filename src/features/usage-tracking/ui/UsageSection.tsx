import React from 'react';
import { useUsageTracking } from '../model';

export function UsageSection() {
  const { summary, totalCost, loading, refresh } = useUsageTracking();

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-text-100">Usage & Costs</h3>
        <button
          onClick={() => refresh()}
          className="text-xs text-text-400 hover:text-text-100 transition-colors"
          disabled={loading}
        >
          {loading ? 'Loading...' : 'Refresh'}
        </button>
      </div>

      <div className="rounded-lg border border-border bg-panel p-3">
        <div className="text-2xl font-semibold text-text-100">${totalCost.toFixed(4)}</div>
        <div className="text-xs text-text-400 mt-1">Total cost this month</div>
      </div>

      {summary.length > 0 && (
        <div className="space-y-2">
          {summary.map((item) => (
            <div
              key={`${item.providerId}-${item.modelId}`}
              className="rounded-lg border border-border bg-panel p-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-text-100">{item.modelId}</span>
                <span className="text-sm text-text-400">${item.totalCostUsd.toFixed(4)}</span>
              </div>
              <div className="mt-1 flex gap-3 text-xs text-text-400">
                <span>{item.requestCount} requests</span>
                <span>{(item.totalInputTokens / 1000).toFixed(1)}k in</span>
                <span>{(item.totalOutputTokens / 1000).toFixed(1)}k out</span>
                <span>{Math.round(item.avgLatencyMs)}ms avg</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {summary.length === 0 && !loading && (
        <div className="text-center py-6 text-sm text-text-400">
          No usage data yet. Start a conversation to see your usage statistics.
        </div>
      )}
    </div>
  );
}
