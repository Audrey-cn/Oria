import { app } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { ensureParentDir } from '../../shared/fs-utils';
import type { UsageRecord, UsageSummary, ModelPricing } from './types';

const PRICING_TABLE: Record<string, ModelPricing> = {
  'claude-opus-4': {
    inputPer1k: 0.015,
    outputPer1k: 0.075,
    cacheReadPer1k: 0.0015,
    cacheWritePer1k: 0.01875,
  },
  'claude-sonnet-4': {
    inputPer1k: 0.003,
    outputPer1k: 0.015,
    cacheReadPer1k: 0.0003,
    cacheWritePer1k: 0.00375,
  },
  'claude-3-7-sonnet': {
    inputPer1k: 0.003,
    outputPer1k: 0.015,
    cacheReadPer1k: 0.0003,
    cacheWritePer1k: 0.00375,
  },
  'claude-3-5-sonnet': {
    inputPer1k: 0.003,
    outputPer1k: 0.015,
    cacheReadPer1k: 0.0003,
    cacheWritePer1k: 0.00375,
  },
  'claude-3-opus': {
    inputPer1k: 0.015,
    outputPer1k: 0.075,
    cacheReadPer1k: 0.0015,
    cacheWritePer1k: 0.01875,
  },
  'claude-3-haiku': {
    inputPer1k: 0.00025,
    outputPer1k: 0.00125,
    cacheReadPer1k: 0.00003,
    cacheWritePer1k: 0.0003,
  },
  'gpt-4o': { inputPer1k: 0.0025, outputPer1k: 0.01, cacheReadPer1k: 0.00125 },
  'gpt-4o-mini': { inputPer1k: 0.00015, outputPer1k: 0.0006, cacheReadPer1k: 0.000075 },
  'gpt-4.1': { inputPer1k: 0.002, outputPer1k: 0.008, cacheReadPer1k: 0.0005 },
  'gpt-4.1-mini': { inputPer1k: 0.0004, outputPer1k: 0.0016, cacheReadPer1k: 0.0001 },
  'gpt-5': { inputPer1k: 0.00125, outputPer1k: 0.01, cacheReadPer1k: 0.000125 },
  'gpt-6': { inputPer1k: 0.002, outputPer1k: 0.012, cacheReadPer1k: 0.0002 },
  o3: { inputPer1k: 0.002, outputPer1k: 0.008, cacheReadPer1k: 0.0005 },
  'o4-mini': { inputPer1k: 0.0011, outputPer1k: 0.0044, cacheReadPer1k: 0.000275 },
  'gemini-2.5-pro': { inputPer1k: 0.00125, outputPer1k: 0.01, cacheReadPer1k: 0.0003125 },
  'gemini-2.5-flash': { inputPer1k: 0.00015, outputPer1k: 0.0006, cacheReadPer1k: 0.0000375 },
  'gemini-3': { inputPer1k: 0.00125, outputPer1k: 0.01, cacheReadPer1k: 0.0003125 },
  'deepseek-v3': { inputPer1k: 0.00027, outputPer1k: 0.0011, cacheReadPer1k: 0.00007 },
  'deepseek-r1': { inputPer1k: 0.00055, outputPer1k: 0.00219, cacheReadPer1k: 0.00014 },
  'deepseek-v4-flash': { inputPer1k: 0.00014, outputPer1k: 0.00028, cacheReadPer1k: 0.000014 },
  'deepseek-v4-pro': { inputPer1k: 0.00055, outputPer1k: 0.00219, cacheReadPer1k: 0.00014 },
  'mimo-v2': { inputPer1k: 0.0001, outputPer1k: 0.0003, cacheReadPer1k: 0.00002 },
};

function getStorePath(): string {
  return join(app.getPath('userData'), 'usage-records.json');
}

function readRecords(): UsageRecord[] {
  const storePath = getStorePath();
  if (!existsSync(storePath)) return [];
  try {
    return JSON.parse(readFileSync(storePath, 'utf-8')) as UsageRecord[];
  } catch {
    return [];
  }
}

function writeRecords(records: UsageRecord[]): void {
  const storePath = getStorePath();
  ensureParentDir(storePath);
  writeFileSync(storePath, JSON.stringify(records, null, 2), 'utf-8');
}

// Longest key first so `gpt-4o-mini` wins over its shorter `gpt-4o` prefix.
const PRICING_KEYS_LONGEST_FIRST = Object.keys(PRICING_TABLE).sort((a, b) => b.length - a.length);

export function findPricing(modelId: string): ModelPricing | undefined {
  const lower = modelId.toLowerCase();
  const key = PRICING_KEYS_LONGEST_FIRST.find((candidate) => lower.includes(candidate));
  return key ? PRICING_TABLE[key] : undefined;
}

function estimateCost(record: Omit<UsageRecord, 'id' | 'costUsd' | 'createdAt'>): number | null {
  const pricing = findPricing(record.modelId);
  if (!pricing) return null;
  const inputCost = (record.inputTokens / 1000) * pricing.inputPer1k;
  const outputCost = (record.outputTokens / 1000) * pricing.outputPer1k;
  const cacheReadCost = pricing.cacheReadPer1k
    ? (record.cacheReadTokens / 1000) * pricing.cacheReadPer1k
    : 0;
  const cacheWriteCost = pricing.cacheWritePer1k
    ? (record.cacheWriteTokens / 1000) * pricing.cacheWritePer1k
    : 0;
  return inputCost + outputCost + cacheReadCost + cacheWriteCost;
}

class UsageTrackerService {
  record(partial: Omit<UsageRecord, 'id' | 'costUsd' | 'createdAt'>): UsageRecord {
    const record: UsageRecord = {
      ...partial,
      id: `usage-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      costUsd: estimateCost(partial),
      createdAt: new Date().toISOString(),
    };
    const records = readRecords();
    records.push(record);
    if (records.length > 5000) {
      writeRecords(records.slice(-3000));
    } else {
      writeRecords(records);
    }
    return record;
  }

  getRecords(sessionId?: string, limit = 100): UsageRecord[] {
    const records = readRecords();
    const filtered = sessionId ? records.filter((r) => r.sessionId === sessionId) : records;
    return filtered.slice(-limit);
  }

  getSummary(period: 'today' | 'week' | 'month' | 'all' = 'month'): UsageSummary[] {
    const records = readRecords();
    const now = new Date();
    const cutoff =
      period === 'today'
        ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
        : period === 'week'
          ? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
          : period === 'month'
            ? new Date(now.getFullYear(), now.getMonth(), 1)
            : new Date(0);
    const filtered = records.filter((r) => new Date(r.createdAt) >= cutoff);
    const groups = new Map<string, UsageSummary>();
    for (const record of filtered) {
      const key = `${record.providerId}:${record.modelId}`;
      const existing = groups.get(key) ?? {
        providerId: record.providerId,
        modelId: record.modelId,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalCostUsd: 0,
        requestCount: 0,
        errorCount: 0,
        avgLatencyMs: 0,
        period,
      };
      existing.totalInputTokens += record.inputTokens;
      existing.totalOutputTokens += record.outputTokens;
      existing.totalCostUsd += record.costUsd ?? 0;
      existing.requestCount += 1;
      if (record.status === 'error') existing.errorCount += 1;
      existing.avgLatencyMs =
        (existing.avgLatencyMs * (existing.requestCount - 1) + record.latencyMs) /
        existing.requestCount;
      groups.set(key, existing);
    }
    return Array.from(groups.values());
  }

  getTotalCost(period: 'today' | 'week' | 'month' | 'all' = 'month'): number {
    return this.getSummary(period).reduce((sum, s) => sum + s.totalCostUsd, 0);
  }
}

export const usageTrackerService = new UsageTrackerService();
