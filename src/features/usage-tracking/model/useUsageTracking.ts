import { useState, useEffect, useCallback } from 'react';
import type { UsageRecord, UsageSummary } from './types';

const api = () => window.electronAPI?.usageTracker;

export function useUsageTracking() {
  const [records, setRecords] = useState<UsageRecord[]>([]);
  const [summary, setSummary] = useState<UsageSummary[]>([]);
  const [totalCost, setTotalCost] = useState(0);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async (period: 'today' | 'week' | 'month' | 'all' = 'month') => {
    setLoading(true);
    try {
      const [r, s, c] = await Promise.all([
        api()?.getRecords(undefined, 50) ?? [],
        api()?.getSummary(period) ?? [],
        api()?.getTotalCost(period) ?? 0,
      ]);
      setRecords(r);
      setSummary(s);
      setTotalCost(c);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { records, summary, totalCost, loading, refresh };
}
