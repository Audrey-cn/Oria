export interface UsageRecord {
  id: string;
  sessionId: string;
  runId: string | null;
  providerId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
  latencyMs: number;
  status: 'success' | 'error' | 'timeout' | 'cancelled';
  error: string | null;
  createdAt: string;
}

export interface UsageSummary {
  providerId: string;
  modelId: string;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  requestCount: number;
  errorCount: number;
  avgLatencyMs: number;
  period: 'today' | 'week' | 'month' | 'all';
}

export interface ModelPricing {
  inputPer1k: number;
  outputPer1k: number;
  cacheReadPer1k?: number;
  cacheWritePer1k?: number;
}
