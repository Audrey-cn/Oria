/**
 * summary-panel-state 纯机制契约（token/模式/切换减器/持久化）。
 * 勘误口径（2026-08-25 · 波 2 G6）：本文件全部保留——机制未删，仅生产 hermes
 * 不再消费（浮层+置顶退役，摘要已 tab 化）；legacy-dev 路径仍引用。
 */
import { describe, expect, it } from 'vitest';
import {
  SUMMARY_PANEL_CARD_WIDTH,
  SUMMARY_PANEL_EDGE_GAP,
  SUMMARY_PANEL_RESERVATION_WIDTH,
  readSummaryPanelPreferences,
  readSummaryPanelPinned,
  reduceSummaryPanelToggle,
  resolveSummaryPanelContentInset,
  resolveSummaryPanelDisplayMode,
  summaryPanelToggleLabel,
  writeSummaryPanelPreferences,
  writeSummaryPanelPinned,
} from '../../src/widgets/codex-shell/model/summary-panel-state';
import { resolveSummaryDockWidth } from '../../src/modules/chat-shell/components/ChatShell.utils';

describe('summary panel state', () => {
  it('matches the responsive overlay, shift, and gutter thresholds', () => {
    expect(resolveSummaryPanelDisplayMode(1095)).toBe('overlay');
    expect(resolveSummaryPanelDisplayMode(1096)).toBe('shift');
    expect(resolveSummaryPanelDisplayMode(1535)).toBe('shift');
    expect(resolveSummaryPanelDisplayMode(1536)).toBe('gutter');
  });

  it('keeps the pinned summary at the Codex width instead of restoring a resized value', () => {
    expect(resolveSummaryDockWidth(580)).toBe(316);
    expect(resolveSummaryDockWidth(400)).toBe(316);
  });

  it('uses a 300 px card plus a 16 px edge gap and only shifts medium-width content', () => {
    expect({
      card: SUMMARY_PANEL_CARD_WIDTH,
      edgeGap: SUMMARY_PANEL_EDGE_GAP,
      reservation: SUMMARY_PANEL_RESERVATION_WIDTH,
    }).toEqual({ card: 300, edgeGap: 16, reservation: 316 });
    expect(resolveSummaryPanelContentInset('overlay', true)).toBe(0);
    expect(resolveSummaryPanelContentInset('shift', true)).toBe(316);
    expect(resolveSummaryPanelContentInset('shift', false)).toBe(0);
    expect(resolveSummaryPanelContentInset('gutter', true)).toBe(0);
  });

  it('toggles a transient popover in overlay mode without changing the pinned preference', () => {
    expect(reduceSummaryPanelToggle({ isPopoverOpen: false, isPinned: true }, 'overlay')).toEqual({
      isPopoverOpen: true,
      isPinned: true,
    });
  });

  it('toggles pinned layout space outside overlay mode and closes a stale popover', () => {
    expect(reduceSummaryPanelToggle({ isPopoverOpen: true, isPinned: true }, 'shift')).toEqual({
      isPopoverOpen: false,
      isPinned: false,
    });
  });

  it('uses the Codex-compatible toggle labels for each presentation', () => {
    expect(summaryPanelToggleLabel('overlay', 'en')).toBe('Toggle summary');
    expect(summaryPanelToggleLabel('gutter', 'en')).toBe('Toggle pinned summary');
    expect(summaryPanelToggleLabel('overlay', 'zh')).toBe('切换摘要');
    expect(summaryPanelToggleLabel('shift', 'zh')).toBe('切换置顶摘要');
  });

  it('round-trips per-thread pinned and collapse preferences without leaking between tasks', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };

    writeSummaryPanelPreferences(
      {
        defaultPinned: true,
        pinnedBySession: { 'thread-1': true, 'thread-2': false },
        collapsedSectionsBySession: {
          'thread-1': { agents: true, context: false },
        },
      },
      storage
    );

    expect(readSummaryPanelPreferences(storage)).toEqual({
      defaultPinned: true,
      pinnedBySession: { 'thread-1': true, 'thread-2': false },
      collapsedSectionsBySession: {
        'thread-1': { agents: true, context: false },
      },
    });

    writeSummaryPanelPinned('thread-1', false, storage);
    expect(readSummaryPanelPinned('thread-1', storage)).toBe(false);
    expect(readSummaryPanelPinned('thread-2', storage)).toBe(false);
    expect(readSummaryPanelPinned('thread-3', storage)).toBe(true);
  });

  it('uses the legacy global pin as the migration default for unrecorded tasks', () => {
    const values = new Map<string, string>([
      ['new-cc:summary-panel:v1', JSON.stringify({ isPinned: false })],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };

    expect(readSummaryPanelPinned('new-thread', storage)).toBe(false);
  });
});
