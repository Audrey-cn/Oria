/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgressInspectorContent } from '../../src/widgets/codex-shell/ui/ProgressInspectorContent';

describe('summary panel source navigation', () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('opens the complete source list inside the same summary surface and returns to summary', async () => {
    await act(async () => {
      root.render(
        <ProgressInspectorContent
          language="en"
          sessionId="session-sources"
          statusDigest={{
            tone: 'complete',
            title: 'Complete',
            highlights: [],
            hiddenCount: 0,
            hasActivity: true,
            hasActionRequired: false,
          }}
          runEvents={[
            {
              id: 'sources-loaded',
              sessionId: 'session-sources',
              kind: 'thinking',
              status: 'complete',
              title: 'Sources loaded',
              timestamp: new Date('2026-08-23T00:00:00Z'),
              contextPack: {
                version: 1,
                createdAt: '2026-08-23T00:00:00Z',
                summary: 'Loaded sources.',
                budget: {
                  budgetTokens: 8000,
                  estimatedTokens: 400,
                  remainingTokens: 7600,
                  usageRatio: 0.05,
                  warningThreshold: 0.7,
                  compactThreshold: 0.85,
                  pressure: 'normal',
                  itemCount: 4,
                  truncatedItemCount: 0,
                  byKind: { attachment: 400 },
                  byBucket: {},
                },
                items: ['App.tsx', 'Shell.tsx', 'README.md', 'package.json'].map((title) => ({
                  id: `file:${title}`,
                  kind: 'attachment',
                  title,
                  source: 'explicit-path',
                  target: { type: 'file' as const, relativePath: title },
                  estimatedTokens: 100,
                })),
              },
            },
          ]}
        />
      );
    });

    expect(host.textContent).toContain('Sources');
    const viewAll = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'View all'
    );
    expect(viewAll).toBeDefined();

    await act(async () => viewAll?.click());
    expect(host.querySelector('[data-summary-sources-detail]')).not.toBeNull();
    expect(host.textContent).toContain('package.json');

    const back = host.querySelector<HTMLButtonElement>('[data-summary-sources-back]');
    await act(async () => back?.click());
    expect(host.querySelector('[data-summary-sources-detail]')).toBeNull();
    expect(host.textContent).toContain('View all');
  });
});
