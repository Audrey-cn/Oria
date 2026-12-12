import type { AppSettings } from '../../../types';

export type SummaryPanelDisplayMode = 'overlay' | 'shift' | 'gutter';

/** Current Codex desktop geometry: a 300 px card held 16 px from the edge. */
export const SUMMARY_PANEL_CARD_WIDTH = 300;
export const SUMMARY_PANEL_EDGE_GAP = 16;
export const SUMMARY_PANEL_RESERVATION_WIDTH = SUMMARY_PANEL_CARD_WIDTH + SUMMARY_PANEL_EDGE_GAP;

/**
 * Codex 浮层顶缘 inset：`--thread-floating-content-top-inset` =
 * `calc(var(--height-toolbar) + var(--spacing) * 3)` = 46 + 12 = **58px**。
 * 量纲 = **窗口顶**：Codex 默认布局下浮层所在 viewport 被
 * `--app-shell-main-content-frame-top-offset: var(--height-toolbar)` 下移 46、
 * 内部 inset 仅为 12；`thread-edge-scroll` 布局 frame offset = 0、inset = 58
 * （含 in-flow 工具行）——两种布局的 document 坐标恒为 58（契约 §2.3 数据
 * token / §3 几何测量表 · 浮层定位行）。浮层（overlay）与 pinned 摘要共用同一
 * 顶缘，overlay 送 document-fixed 坐标系**直接取本值，不叠加窗口行偏移**
 * （host 勘误 2026-08-25 裁定）。
 */
export const SUMMARY_PANEL_FLOATING_TOP_INSET = 58;

/** Codex `--thread-floating-content-bottom-inset` = `calc(var(--spacing) * 3)` = 12px。 */
export const SUMMARY_PANEL_FLOATING_BOTTOM_INSET = 12;

export interface SummaryPanelVisibilityState {
  isPopoverOpen: boolean;
  isPinned: boolean;
}

export interface ProgressProcessSummary {
  id: string;
  name: string;
  cwd?: string;
  lineCount?: number;
  status: 'idle' | 'starting' | 'running' | 'exited' | 'error' | 'unavailable';
}

export interface ProgressUsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  requestCount: number;
  costUsd: number;
  tokenBudget?: number | null;
  tokensUsed?: number;
}

export interface ProgressSubagentSummary {
  id: string;
  displayName: string;
  objective?: string;
  role?: 'coordinator' | 'worker' | 'reviewer';
  status: 'pending' | 'running' | 'complete' | 'error' | 'cancelled' | 'timeout';
  result?: string;
  error?: string;
  startedAt?: string;
  completedAt?: string;
  toolCalls?: Array<{ name: string; preview?: string }>;
}

export function countSessionRadarActivity(
  processes: readonly ProgressProcessSummary[] = [],
  subagents: readonly ProgressSubagentSummary[] = []
): number {
  return (
    new Set(
      processes
        .filter((process) => process.status === 'running' || process.status === 'starting')
        .map((process) => process.id)
    ).size +
    new Set(
      subagents
        .filter((agent) => agent.status === 'running' || agent.status === 'pending')
        .map((agent) => agent.id)
    ).size
  );
}

export type SummaryPanelCollapsedSections = Record<string, boolean>;

export interface SummaryPanelPreferences {
  defaultPinned: boolean;
  pinnedBySession: Record<string, boolean>;
  collapsedSectionsBySession: Record<string, SummaryPanelCollapsedSections>;
}

interface SummaryPanelStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export const SUMMARY_PANEL_STORAGE_KEY = 'new-cc:summary-panel:v2';
const LEGACY_SUMMARY_PANEL_STORAGE_KEY = 'new-cc:summary-panel:v1';

const DEFAULT_PREFERENCES: SummaryPanelPreferences = {
  defaultPinned: true,
  pinnedBySession: {},
  collapsedSectionsBySession: {},
};

/**
 * Match Codex's responsive summary-panel presentation. The thread needs 736 px;
 * each side then receives the remaining width. Under 180 px the summary becomes
 * a popover, between 180 and 400 px it shifts the thread, and above that it uses
 * the right gutter.
 */
export function resolveSummaryPanelDisplayMode(
  mainContentTargetWidth: number
): SummaryPanelDisplayMode {
  const sideSpace = (mainContentTargetWidth - 736) / 2;
  if (sideSpace < 180) return 'overlay';
  if (sideSpace < 400) return 'shift';
  return 'gutter';
}

/**
 * Medium-width layouts reserve the full card-plus-gap width, which moves a
 * centered 736 px thread left by 158 px. Wide layouts already have enough
 * right gutter, while compact layouts float the panel over the content.
 */
export function resolveSummaryPanelContentInset(
  displayMode: SummaryPanelDisplayMode,
  isPinnedOpen: boolean
): number {
  return isPinnedOpen && displayMode === 'shift' ? SUMMARY_PANEL_RESERVATION_WIDTH : 0;
}

export function reduceSummaryPanelToggle(
  state: SummaryPanelVisibilityState,
  displayMode: SummaryPanelDisplayMode
): SummaryPanelVisibilityState {
  if (displayMode === 'overlay') {
    return { ...state, isPopoverOpen: !state.isPopoverOpen };
  }
  return { isPopoverOpen: false, isPinned: !state.isPinned };
}

export function summaryPanelToggleLabel(
  displayMode: SummaryPanelDisplayMode,
  language: AppSettings['language']
): string {
  const zh = language === 'zh';
  if (displayMode === 'overlay') return zh ? '切换摘要' : 'Toggle summary';
  // R1 逐字：codex.command.togglePinnedSummary / localConversation.summaryPanel.togglePinned
  return zh ? '切换置顶摘要' : 'Toggle pinned summary';
}

function defaultStorage(): SummaryPanelStorage | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.localStorage;
}

export function readSummaryPanelPreferences(
  storage: SummaryPanelStorage | undefined = defaultStorage()
): SummaryPanelPreferences {
  if (!storage) return DEFAULT_PREFERENCES;
  try {
    const raw =
      storage.getItem(SUMMARY_PANEL_STORAGE_KEY) ??
      storage.getItem(LEGACY_SUMMARY_PANEL_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<SummaryPanelPreferences> & { isPinned?: unknown };
    const pinnedBySession = readBooleanRecord(parsed.pinnedBySession);
    const collapsedSectionsBySession: Record<string, SummaryPanelCollapsedSections> = {};
    if (
      parsed.collapsedSectionsBySession &&
      typeof parsed.collapsedSectionsBySession === 'object' &&
      !Array.isArray(parsed.collapsedSectionsBySession)
    ) {
      Object.entries(parsed.collapsedSectionsBySession).forEach(([sessionId, value]) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const sections = Object.fromEntries(
          Object.entries(value).filter((entry): entry is [string, boolean] => {
            return typeof entry[1] === 'boolean';
          })
        );
        collapsedSectionsBySession[sessionId] = sections;
      });
    }
    return {
      defaultPinned:
        typeof parsed.defaultPinned === 'boolean'
          ? parsed.defaultPinned
          : typeof parsed.isPinned === 'boolean'
            ? parsed.isPinned
            : DEFAULT_PREFERENCES.defaultPinned,
      pinnedBySession,
      collapsedSectionsBySession,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function writeSummaryPanelPreferences(
  preferences: SummaryPanelPreferences,
  storage: SummaryPanelStorage | undefined = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(SUMMARY_PANEL_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // UI preferences are best effort; the active state remains usable in memory.
  }
}

export function writeSummaryPanelPinned(
  sessionId: string,
  isPinned: boolean,
  storage: SummaryPanelStorage | undefined = defaultStorage()
): void {
  if (!sessionId) return;
  const current = readSummaryPanelPreferences(storage);
  writeSummaryPanelPreferences(
    {
      ...current,
      pinnedBySession: capBooleanRecord({ ...current.pinnedBySession, [sessionId]: isPinned }),
    },
    storage
  );
}

export function readSummaryPanelPinned(
  sessionId: string,
  storage: SummaryPanelStorage | undefined = defaultStorage()
): boolean {
  const preferences = readSummaryPanelPreferences(storage);
  return preferences.pinnedBySession[sessionId] ?? preferences.defaultPinned;
}

export function readSummaryPanelCollapsedSections(
  sessionId: string,
  storage: SummaryPanelStorage | undefined = defaultStorage()
): SummaryPanelCollapsedSections {
  if (!sessionId) return {};
  return readSummaryPanelPreferences(storage).collapsedSectionsBySession[sessionId] ?? {};
}

export function writeSummaryPanelCollapsedSections(
  sessionId: string,
  sections: SummaryPanelCollapsedSections,
  storage: SummaryPanelStorage | undefined = defaultStorage()
): void {
  if (!sessionId) return;
  const current = readSummaryPanelPreferences(storage);
  const collapsedSectionsBySession = {
    ...current.collapsedSectionsBySession,
    [sessionId]: sections,
  };
  const sessionIds = Object.keys(collapsedSectionsBySession);
  if (sessionIds.length > 40) {
    sessionIds.slice(0, sessionIds.length - 40).forEach((id) => {
      delete collapsedSectionsBySession[id];
    });
  }
  writeSummaryPanelPreferences({ ...current, collapsedSectionsBySession }, storage);
}

export function readEnvironmentSummaryCollapsed(
  sessionId: string,
  storage: SummaryPanelStorage | undefined = defaultStorage()
): boolean {
  if (!sessionId) return false;
  return readSummaryPanelCollapsedSections(sessionId, storage).env === true;
}

export function writeEnvironmentSummaryCollapsed(
  sessionId: string,
  collapsed: boolean,
  storage: SummaryPanelStorage | undefined = defaultStorage()
): void {
  if (!sessionId) return;
  const sections = readSummaryPanelCollapsedSections(sessionId, storage);
  writeSummaryPanelCollapsedSections(sessionId, { ...sections, env: collapsed }, storage);
}

function readBooleanRecord(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, boolean] => {
      return typeof entry[1] === 'boolean';
    })
  );
}

function capBooleanRecord(value: Record<string, boolean>): Record<string, boolean> {
  const entries = Object.entries(value);
  return Object.fromEntries(entries.slice(Math.max(0, entries.length - 40)));
}
