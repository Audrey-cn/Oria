import { describe, expect, it } from 'vitest';
import { deriveThreadSnapshot } from '@electron/modules/app-protocol/thread-snapshot';
import { projectThreadRuntimeStatus } from '../../src/entities/thread-runtime';
import { resolveContextBudgetDisplay } from '../../src/features/run-activity/model/context-view';
import { updatePluginSourceError } from '../../src/features/plugin-management/model/plugin-source-errors';
import {
  suggestAllPreviewUrls,
  suggestPreviewUrlFromWorkspace,
} from '../../src/modules/chat-shell/components/ChatShell.utils';

describe('backend-driven UI invariants', () => {
  it('projects one terminal backend fact to one non-running sidebar state', () => {
    const timestamp = '2026-07-23T07:14:46.010Z';
    const snapshot = deriveThreadSnapshot({
      session: {
        id: 'thread-completed',
        title: 'Completed',
        description: '',
        mode: 'code',
        updated_at: timestamp,
      },
      runtimeEvents: [
        {
          id: 'completed',
          session_id: 'thread-completed',
          event_json: JSON.stringify({ type: 'turn.completed', turnId: 'turn-1' }),
          timestamp,
          created_at: timestamp,
        },
      ],
      pendingApprovals: [],
      subagents: [],
    });

    expect(snapshot.status.type).toBe('idle');
    expect(projectThreadRuntimeStatus(snapshot)).toBe('completed');
  });

  it('uses the active backend model profile as the sole context denominator', () => {
    const budget = resolveContextBudgetDisplay(
      {
        version: 1,
        createdAt: '2026-07-23T07:14:46.010Z',
        model: {
          providerId: 'deepseek',
          modelId: 'deepseek-v4-flash',
          contextWindowTokens: 78_643,
          contextWindowSource: 'fallback',
        },
        summary: 'Historical snapshot',
        budget: {
          budgetTokens: 78_643,
          estimatedTokens: 700,
          remainingTokens: 77_943,
          usageRatio: 700 / 78_643,
          warningThreshold: 0.7,
          compactThreshold: 0.9,
          pressure: 'normal',
          itemCount: 0,
          truncatedItemCount: 0,
          byKind: {},
          byBucket: {},
        },
        items: [],
      },
      {
        providerId: 'deepseek',
        modelId: 'deepseek-v4-flash',
        contextWindowTokens: 1_000_000,
        budgetTokens: 950_000,
        contextWindowSource: 'built-in-catalog',
      }
    );

    expect(budget).toMatchObject({
      budgetTokens: 950_000,
      remainingTokens: 949_300,
      isHistoricalSnapshot: true,
    });
  });

  it('isolates extension failures and excludes renderer file URLs from workspace cues', () => {
    const errors = updatePluginSourceError(
      { registry: 'Installed list offline' },
      'marketplace',
      'Marketplace offline'
    );
    const rendererUrl =
      'file:///Applications/New CC.app/Contents/Resources/app.asar/out/renderer/index.html';

    expect(errors).toEqual({
      registry: 'Installed list offline',
      marketplace: 'Marketplace offline',
    });
    expect(suggestPreviewUrlFromWorkspace({ fallbackUrl: rendererUrl })).toBe('');
    expect(suggestAllPreviewUrls({ fallbackUrl: rendererUrl })).toEqual([]);
  });
});
