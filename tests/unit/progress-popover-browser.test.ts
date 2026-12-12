import { describe, expect, it } from 'vitest';
import {
  buildBrowserTabRows,
  buildProgressPopoverSections,
} from '../../src/widgets/codex-shell/ui/ProgressSteps';
import type { SummaryBrowserTab } from '../../src/widgets/codex-shell/model/summary-browser-tabs';
import type { ProgressUsageSummary } from '../../src/widgets/codex-shell/model/summary-panel-state';

/**
 * D/E 批纯函数单测：buildBrowserTabRows + browser 段构建（契约 §5）。
 * 派生规则 §3.4：行 id = workspace tab id；无标题 fallback 新标签页；
 * 空数组 → 不 push（section 隐藏）。
 */

function tab(id: string, title?: string): SummaryBrowserTab {
  return { id, title: title ?? `Tab ${id}`, url: `https://example.com/${id}` };
}

const NONZERO_USAGE: ProgressUsageSummary = {
  inputTokens: 1000,
  outputTokens: 500,
  cacheReadTokens: 100,
  requestCount: 1,
  costUsd: 0.01,
};

function buildSections(browserTabs: SummaryBrowserTab[]) {
  return buildProgressPopoverSections({
    language: 'zh',
    statusDigest: {
      tone: 'idle',
      title: 'idle',
      highlights: [],
      hiddenCount: 0,
      hasActivity: false,
      hasActionRequired: false,
    },
    browserTabs,
  });
}

describe('buildBrowserTabRows', () => {
  it('returns rows with the workspace tab id and browser icon', () => {
    const rows = buildBrowserTabRows([tab('browser:https://a.example')], 'zh');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'browser:https://a.example',
      title: 'Tab browser:https://a.example',
      icon: 'browser',
      browserTabId: 'browser:https://a.example',
    });
  });

  it('falls back to 新标签页 for an untitled tab', () => {
    const rows = buildBrowserTabRows([{ id: 'preview', title: '' }], 'zh');
    expect(rows[0]?.title).toBe('新标签页');
  });

  it('mirrors in en under the non-zh path', () => {
    const rows = buildBrowserTabRows([tab('preview', 'Example')], 'en');
    expect(rows[0]?.title).toBe('Example');
    expect(buildBrowserTabRows([{ id: 'preview', title: '' }], 'en')[0]?.title).toBe('New tab');
  });
});

describe('browser section push', () => {
  it('pushes the browser section with 标题/计数 when tabs exist', () => {
    const sections = buildSections([tab('browser:https://a.example'), tab('preview', '')]);
    const browser = sections.find((section) => section.id === 'browser');
    expect(browser).toBeDefined();
    expect(browser?.title).toBe('浏览器');
    expect(browser?.rows).toHaveLength(2);
    expect(browser?.rows[1]?.title).toBe('新标签页');
  });

  it('hides the browser section when there are no tabs', () => {
    expect(buildSections([]).find((section) => section.id === 'browser')).toBeUndefined();
  });

  it('sorts the browser section last per the codex primary order', () => {
    const sections = buildSections([tab('preview')]);
    expect(sections.at(-1)?.id).toBe('browser');
  });

  it('does not disturb other sections when tabs are absent', () => {
    const withUsage = buildProgressPopoverSections({
      language: 'zh',
      statusDigest: {
        tone: 'idle',
        title: 'idle',
        highlights: [],
        hiddenCount: 0,
        hasActivity: false,
        hasActionRequired: false,
      },
      usage: NONZERO_USAGE,
    });
    expect(withUsage.find((section) => section.id === 'usage')).toBeDefined();
    expect(withUsage.find((section) => section.id === 'browser')).toBeUndefined();
  });
});
