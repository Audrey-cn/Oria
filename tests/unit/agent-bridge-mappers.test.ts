import { describe, it, expect } from 'vitest';
import {
  contextPackToRunMetadata,
  changeSummaryToRunDiffSummary,
} from '@electron/modules/agent-bridge/mappers';

// ── contextPackToRunMetadata ──────────────────────────────────────────

describe('contextPackToRunMetadata', () => {
  it('maps basic fields correctly', () => {
    const pack = {
      version: '1.0',
      createdAt: '2025-01-01T00:00:00Z',
      summary: 'Test summary',
      budget: {
        budgetTokens: 100000,
        estimatedTokens: 50000,
        remainingTokens: 50000,
        usageRatio: 0.5,
        warningThreshold: 0.8,
        compactThreshold: 0.9,
        pressure: 'low' as const,
        itemCount: 10,
        truncatedItemCount: 0,
        byKind: { file: 20000, message: 30000 },
        byBucket: {},
      },
      items: [
        {
          id: 'item-1',
          kind: 'file',
          title: 'test.ts',
          source: 'local',
          target: undefined,
          estimatedTokens: 1000,
          truncated: false,
          control: undefined,
        },
      ],
      compaction: undefined,
    };
    const result = contextPackToRunMetadata(pack as any);
    expect(result.version).toBe('1.0');
    expect(result.createdAt).toBe('2025-01-01T00:00:00Z');
    expect(result.summary).toBe('Test summary');
    expect(result.budget.budgetTokens).toBe(100000);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe('item-1');
  });

  it('filters non-numeric byKind values', () => {
    const pack = {
      version: '1.0',
      createdAt: '',
      summary: '',
      budget: {
        budgetTokens: 0,
        estimatedTokens: 0,
        remainingTokens: 0,
        usageRatio: 0,
        warningThreshold: 0.8,
        compactThreshold: 0.9,
        pressure: 'low' as const,
        itemCount: 0,
        truncatedItemCount: 0,
        byKind: { file: 100, invalid: 'not-a-number' as any },
        byBucket: {},
      },
      items: [],
      compaction: undefined,
    };
    const result = contextPackToRunMetadata(pack as any);
    expect(result.budget.byKind).toEqual({ file: 100 });
  });
});

// ── changeSummaryToRunDiffSummary ─────────────────────────────────────

describe('changeSummaryToRunDiffSummary', () => {
  it('maps basic change summary', () => {
    const summary = {
      rootPath: '/tmp/project',
      backend: 'git' as const,
      changedFiles: [
        { path: 'a.ts', kind: 'modified' as const, additions: 5, deletions: 2 },
        { path: 'b.ts', kind: 'added' as const, additions: 10, deletions: 0 },
      ],
      summaryText: '2 files changed',
    };
    const result = changeSummaryToRunDiffSummary(summary as any);
    expect(result.rootPath).toBe('/tmp/project');
    expect(result.backend).toBe('git');
    expect(result.fileCount).toBe(2);
    expect(result.additions).toBe(15);
    expect(result.deletions).toBe(2);
    expect(result.hasChanges).toBe(true);
    expect(result.files).toHaveLength(2);
  });

  it('handles empty changes', () => {
    const summary = {
      rootPath: '/tmp',
      backend: 'git' as const,
      changedFiles: [],
      summaryText: 'No changes',
    };
    const result = changeSummaryToRunDiffSummary(summary as any);
    expect(result.fileCount).toBe(0);
    expect(result.additions).toBe(0);
    expect(result.deletions).toBe(0);
    expect(result.hasChanges).toBe(false);
  });

  it('handles files without addition/deletion counts', () => {
    const summary = {
      rootPath: '/tmp',
      backend: 'filesystem' as const,
      changedFiles: [{ path: 'a.ts', kind: 'modified' as const }],
      summaryText: '1 file',
    };
    const result = changeSummaryToRunDiffSummary(summary as any);
    expect(result.additions).toBe(0);
    expect(result.deletions).toBe(0);
    expect(result.hasChanges).toBe(true);
  });
});
