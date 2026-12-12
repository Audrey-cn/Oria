import { useEffect, useState } from 'react';
import type { UsageRecord } from '../../../features/usage-tracking';
import { selectThreadGoal, useThreadRuntimeSnapshot } from '../../../entities/thread-runtime';
import type { ProgressUsageSummary } from './summary-panel-state';

interface GoalUsage {
  tokenBudget: number | null;
  tokensUsed: number;
}

export function summarizeTaskUsage(
  records: UsageRecord[],
  goal: GoalUsage | null
): ProgressUsageSummary | null {
  if (records.length === 0 && !goal?.tokensUsed && !goal?.tokenBudget) return null;
  return records.reduce<ProgressUsageSummary>(
    (summary, record) => ({
      ...summary,
      inputTokens: summary.inputTokens + record.inputTokens,
      outputTokens: summary.outputTokens + record.outputTokens,
      cacheReadTokens: summary.cacheReadTokens + record.cacheReadTokens,
      requestCount: summary.requestCount + 1,
      costUsd: summary.costUsd + (record.costUsd ?? 0),
    }),
    {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      requestCount: 0,
      costUsd: 0,
      tokenBudget: goal?.tokenBudget,
      tokensUsed: goal?.tokensUsed,
    }
  );
}

/** Poll only while the summary UI is mounted. This keeps token totals live without
 * adding a permanent background query to every conversation. */
export function useSummaryPanelRuntime(sessionId?: string): ProgressUsageSummary | null {
  const [usage, setUsage] = useState<ProgressUsageSummary | null>(null);
  const goal = selectThreadGoal(useThreadRuntimeSnapshot(sessionId ?? ''));
  const hasGoal = Boolean(goal);
  const goalTokenBudget = goal?.tokenBudget;
  const goalTokensUsed = goal?.tokensUsed;

  useEffect(() => {
    if (!sessionId) {
      setUsage(null);
      return;
    }
    let cancelled = false;
    let interval: number | undefined;
    const publish = (records: UsageRecord[]) => {
      if (cancelled) return;
      setUsage(
        summarizeTaskUsage(
          records,
          hasGoal ? { tokenBudget: goalTokenBudget ?? null, tokensUsed: goalTokensUsed ?? 0 } : null
        )
      );
    };
    const refresh = async () => {
      let records: UsageRecord[] = [];
      try {
        records = (await window.electronAPI?.usageTracker?.getRecords(sessionId, 50)) ?? [];
      } catch {
        // Keep the last authoritative goal snapshot visible even if usage history is unavailable.
      }
      publish(records);
    };

    publish([]);
    void (async () => {
      const api = window.electronAPI;
      const runtime = api?.oriaCoreRuntime ?? api?.oriaCore;
      if (runtime?.getAuthority) {
        const authority = await runtime.getAuthority().catch(() => undefined);
        if (authority !== 'legacy-dev') return;
      } else if (api?.oriaCoreRuntime) {
        return;
      }
      if (cancelled || !api?.usageTracker) return;
      void refresh();
      interval = window.setInterval(() => void refresh(), 2000);
    })();
    return () => {
      cancelled = true;
      if (interval !== undefined) window.clearInterval(interval);
    };
  }, [goalTokenBudget, goalTokensUsed, hasGoal, sessionId]);

  return usage;
}
