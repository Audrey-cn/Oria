import {
  normalizeDreamConsolidationMode,
  type DreamConsolidationMode,
} from '../../shared/desktop-preferences';
export { normalizeDreamConsolidationMode, type DreamConsolidationMode };
import {
  DreamBriefStatusStore,
  enrichSparkWithResearchBrief,
  formatPlayfulCompanionMessage,
  getDreamBriefStatusStore,
  refineSparkWithLightModel,
  type DreamBriefSparkInput,
  type DreamLightModelFn,
  type DreamWebSearchFn,
  type EnrichedDreamBrief,
} from './dream-brief-engine';

const DEFAULT_IDLE_MS = 10 * 60_000;
const DEFAULT_MIN_INTERVAL_MS = 6 * 60 * 60_000;
const DEFAULT_GATE_RETRY_MS = 30 * 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

const MIN_NEW_MEMORIES = 5;
const MIN_COMPANION_IDLE_MINUTES = 5;
const DEFAULT_COMPANION_DAILY_LIMIT = 2;
const MAX_COMPANION_DAILY_LIMIT = 3;
const COMPANION_AUTO_DISMISS_MS = 9_000;

type DreamModePreference = DreamConsolidationMode | 'local-rules';
type ActiveDreamMode = Exclude<DreamConsolidationMode, 'off'>;

export interface DreamSchedulerSettings {
  dreamConsolidationMode?: DreamModePreference;
  dreamLightModelId?: string;
  companionBubbleDailyLimit?: number;
  companionDreamDailyCap?: number;
  doNotDisturb?: boolean;
  companionDoNotDisturb?: boolean;
}

export interface DreamRunContext {
  mode: ActiveDreamMode;
  lightModelId?: string;
}

export type DreamSkipReason = 'daily_once' | 'insufficient_new_memories';

export interface DreamBriefPipelineOptions {
  mode: DreamModePreference;
  sparks: readonly DreamBriefSparkInput[];
  signal?: AbortSignal;
  refineWithLightModel?: DreamLightModelFn;
  searchWeb?: DreamWebSearchFn;
  privateTerms?: readonly string[];
}

export interface DreamBriefPipelineResult {
  mode: DreamConsolidationMode;
  briefs: Array<DreamBriefSparkInput | EnrichedDreamBrief>;
  externalResearchUsed: boolean;
}

export interface DreamSchedulerOptions {
  getEnabled: () => boolean;
  runDream: (signal: AbortSignal, context: DreamRunContext) => unknown;
  idleMs?: number;
  minIntervalMs?: number;
  getSystemIdleMs?: () => number;
  getSettings?: () => DreamSchedulerSettings | undefined;
  /** New vault memories since the last run; light/research modes require 5. */
  countNewMemories?: () => number | Promise<number>;
  now?: () => number;
  gateRetryMs?: number;
  onSkipped?: (reason: DreamSkipReason) => void;
  briefStatus?: DreamBriefStatusStore;
  refineWithLightModel?: DreamLightModelFn;
  searchWeb?: DreamWebSearchFn;
  privateTerms?: readonly string[];
  loadSparks?: () => Promise<readonly DreamBriefSparkInput[]>;
  onBriefsReady?: (result: DreamBriefPipelineResult) => void;
}

export function normalizeCompanionBubbleDailyLimit(limit?: number): number {
  if (!Number.isFinite(limit)) return DEFAULT_COMPANION_DAILY_LIMIT;
  return Math.min(MAX_COMPANION_DAILY_LIMIT, Math.max(1, Math.trunc(limit as number)));
}

function calendarDayKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
}

function millisecondsUntilNextCalendarDay(ms: number): number {
  const date = new Date(ms);
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  return Math.max(1, next.getTime() - ms);
}

function extractSparks(value: unknown): readonly DreamBriefSparkInput[] | undefined {
  if (Array.isArray(value)) return value as DreamBriefSparkInput[];
  if (typeof value === 'object' && value !== null && 'sparks' in value) {
    const sparks = (value as { sparks?: unknown }).sparks;
    if (Array.isArray(sparks)) return sparks as DreamBriefSparkInput[];
  }
  return undefined;
}

/**
 * Mode-aware brief post-processing:
 * - off (including legacy local-rules): produces no briefs.
 * - light-model: optional light-model refinement, never web research.
 * - research-brief: opt-in sanitized cross-research (plus refinement when supplied).
 */
export async function runDreamBriefPipeline({
  mode: preference,
  sparks,
  signal,
  refineWithLightModel,
  searchWeb,
  privateTerms,
}: DreamBriefPipelineOptions): Promise<DreamBriefPipelineResult> {
  signal?.throwIfAborted();
  const mode = normalizeDreamConsolidationMode(preference);
  if (mode === 'off') {
    return { mode, briefs: [], externalResearchUsed: false };
  }

  let briefs: Array<DreamBriefSparkInput | EnrichedDreamBrief> = [...sparks];
  if (refineWithLightModel) {
    briefs = await Promise.all(
      briefs.map((spark) => refineSparkWithLightModel(spark, refineWithLightModel))
    );
  }
  signal?.throwIfAborted();

  if (mode !== 'research-brief' || !searchWeb) {
    return { mode, briefs, externalResearchUsed: false };
  }

  let externalResearchUsed = false;
  const researched: Array<DreamBriefSparkInput | EnrichedDreamBrief> = [];
  for (const spark of briefs) {
    signal?.throwIfAborted();
    const enriched = await enrichSparkWithResearchBrief(spark, searchWeb, { privateTerms });
    if (enriched.externalSources.length > 0) externalResearchUsed = true;
    researched.push(enriched);
  }
  return { mode, briefs: researched, externalResearchUsed };
}

/** One unref'ed timer while enabled and idle, with no polling during turns or Dream. */
export function createDreamScheduler({
  getEnabled,
  runDream,
  idleMs = DEFAULT_IDLE_MS,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  getSystemIdleMs,
  getSettings,
  countNewMemories,
  now = () => Date.now(),
  gateRetryMs = DEFAULT_GATE_RETRY_MS,
  onSkipped,
  briefStatus,
  refineWithLightModel,
  searchWeb,
  privateTerms,
  loadSparks,
  onBriefsReady,
}: DreamSchedulerOptions) {
  let disposed = false;
  let activeTurns = 0;
  let idleSince = now();
  let lastStarted = -Infinity;
  let lastModeRunDayKey = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: AbortController | undefined;
  let refreshRevision = 0;

  function clearTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function enabled() {
    try {
      return (
        getEnabled() && normalizeDreamConsolidationMode(settings().dreamConsolidationMode) !== 'off'
      );
    } catch {
      return false;
    }
  }

  function settings(): DreamSchedulerSettings {
    try {
      return getSettings?.() ?? {};
    } catch {
      return {};
    }
  }

  function dueIn() {
    const current = now();
    return Math.max(idleSince + idleMs - current, lastStarted + minIntervalMs - current);
  }

  function arm(delay: number) {
    timer = setTimeout(() => void runIfIdle(), Math.max(1, Math.min(delay, MAX_TIMER_MS)));
    timer.unref?.();
  }

  function refresh() {
    refreshRevision++;
    clearTimer();
    if (disposed) return;
    if (!enabled()) {
      running?.abort();
      return;
    }
    if (!activeTurns && !running) arm(dueIn());
  }

  async function newMemoryCount(): Promise<number> {
    try {
      const count = await countNewMemories?.();
      return typeof count === 'number' && Number.isFinite(count) ? count : 0;
    } catch {
      return 0;
    }
  }

  async function emitBriefs(
    mode: DreamConsolidationMode,
    result: unknown,
    signal: AbortSignal
  ): Promise<void> {
    const sparks = extractSparks(result) ?? (await loadSparks?.().catch(() => [])) ?? [];
    if (!sparks.length) return;
    const pipeline = await runDreamBriefPipeline({
      mode,
      sparks,
      signal,
      refineWithLightModel,
      searchWeb,
      privateTerms,
    });
    const status = briefStatus ?? getDreamBriefStatusStore();
    for (const brief of pipeline.briefs) status.markRead(brief.id);
    onBriefsReady?.(pipeline);
  }

  async function runIfIdle() {
    timer = undefined;
    if (disposed || activeTurns || running || !enabled()) return;

    let remaining = dueIn();
    try {
      if (getSystemIdleMs) remaining = Math.max(remaining, idleMs - getSystemIdleMs());
    } catch {
      arm(idleMs);
      return;
    }
    if (remaining > 0) {
      arm(remaining);
      return;
    }

    const currentSettings = settings();
    const mode = normalizeDreamConsolidationMode(currentSettings.dreamConsolidationMode);

    if (mode === 'off') return;
    const current = now();
    if (lastModeRunDayKey === calendarDayKey(current)) {
      onSkipped?.('daily_once');
      arm(millisecondsUntilNextCalendarDay(current));
      return;
    }
    const revision = refreshRevision;
    const memoryCount = await newMemoryCount();
    if (disposed || activeTurns || running || revision !== refreshRevision || !enabled()) return;
    if (memoryCount < MIN_NEW_MEMORIES) {
      onSkipped?.('insufficient_new_memories');
      arm(gateRetryMs);
      return;
    }

    running = new AbortController();
    lastStarted = now();
    lastModeRunDayKey = calendarDayKey(lastStarted);
    try {
      const result = await runDream(running.signal, {
        mode,
        ...(currentSettings.dreamLightModelId
          ? { lightModelId: currentSettings.dreamLightModelId }
          : {}),
      });
      if (!running.signal.aborted) {
        await emitBriefs(mode, result, running.signal);
      }
    } catch {
      // Background consolidation is best-effort.
    } finally {
      running = undefined;
      refresh();
    }
  }

  refresh();
  return {
    refresh,
    companionPolicy() {
      const current = settings();
      return {
        dailyLimit: normalizeCompanionBubbleDailyLimit(
          current.companionBubbleDailyLimit ?? current.companionDreamDailyCap
        ),
        doNotDisturb: current.doNotDisturb ?? current.companionDoNotDisturb ?? false,
      };
    },
    beginTurn(): () => void {
      if (disposed) return () => {};
      activeTurns++;
      refreshRevision++;
      clearTimer();
      running?.abort();
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        if (--activeTurns === 0) {
          idleSince = now();
          refresh();
        }
      };
    },
    dispose() {
      disposed = true;
      clearTimer();
      running?.abort();
    },
  };
}

export interface CompanionBubbleSelectionInput {
  sparks?: readonly DreamBriefSparkInput[];
  enabled?: boolean;
  doNotDisturb?: boolean;
  isFullscreen?: boolean;
  isUserTyping?: boolean;
  idleMinutes?: number;
  idleMs?: number;
  shownToday?: number;
  dailyLimit?: number;
  companionBubbleDailyLimit?: number;
  dismissedForToday?: boolean;
  adoptedBriefIds?: Iterable<string>;
  excludeSparkIds?: Iterable<string>;
  briefStatus?: DreamBriefStatusStore;
  language?: 'zh' | 'en';
  policy?: {
    enabled?: boolean;
    doNotDisturb?: boolean;
    dailyLimit?: number;
    companionBubbleDailyLimit?: number;
    minIdleMs?: number;
  };
}

/**
 * Pure, deterministic Companion bubble selector. Returns `null` whenever any
 * RFC-DREAM-V2 guardrail is active.
 */
export function selectCompanionBubbleCandidate(input: CompanionBubbleSelectionInput): {
  sparkId: string;
  message: string;
  autoDismissMs: number;
  actionPrompt: string;
} | null {
  const policy = input.policy ?? {};
  const enabled = input.enabled ?? policy.enabled ?? true;
  if (!enabled) return null;

  const doNotDisturb = input.doNotDisturb ?? policy.doNotDisturb ?? false;
  if (doNotDisturb) return null;
  if (input.isFullscreen === true) return null;
  if (input.isUserTyping === true) return null;

  const idleMinutes =
    input.idleMinutes ?? (typeof input.idleMs === 'number' ? input.idleMs / 60_000 : 0);
  const minimumIdleMinutes = Math.max(
    MIN_COMPANION_IDLE_MINUTES,
    typeof policy.minIdleMs === 'number' ? policy.minIdleMs / 60_000 : 0
  );
  if (idleMinutes < minimumIdleMinutes) return null;

  if (input.dismissedForToday === true) return null;

  const dailyLimit = normalizeCompanionBubbleDailyLimit(
    input.companionBubbleDailyLimit ??
      input.dailyLimit ??
      policy.companionBubbleDailyLimit ??
      policy.dailyLimit
  );
  if ((input.shownToday ?? 0) >= dailyLimit) return null;

  const excluded = new Set<string>();
  for (const id of input.adoptedBriefIds ?? []) excluded.add(id);
  for (const id of input.excludeSparkIds ?? []) excluded.add(id);
  const sparks = input.sparks ?? [];
  if (input.briefStatus) {
    for (const spark of sparks) {
      if (input.briefStatus.isRead(spark.id)) excluded.add(spark.id);
    }
  }

  const candidate = sparks.find((spark) => !excluded.has(spark.id));
  if (!candidate) return null;

  return {
    sparkId: candidate.id,
    message: formatPlayfulCompanionMessage(candidate, input.language ?? 'zh'),
    autoDismissMs: COMPANION_AUTO_DISMISS_MS,
    actionPrompt: candidate.actionPrompt,
  };
}

export interface CompanionBubbleSchedulerSnapshot {
  dayKey: string;
  shownToday: number;
  shownSparkIds: string[];
  dismissedDayKey: string;
}

export interface CompanionBubbleSchedulerOptions {
  initial?: Partial<CompanionBubbleSchedulerSnapshot>;
  now?: () => number;
  onChange?: (snapshot: CompanionBubbleSchedulerSnapshot) => void;
}

/** Stateful daily-cap/dismiss ledger around the pure selector. */
export function createCompanionBubbleScheduler({
  initial,
  now = () => Date.now(),
  onChange,
}: CompanionBubbleSchedulerOptions = {}) {
  let dayKey = initial?.dayKey ?? '';
  let shownToday = initial?.shownToday ?? 0;
  let dismissedDayKey = initial?.dismissedDayKey ?? '';
  const shownSparkIds = new Set(initial?.shownSparkIds ?? []);

  function snapshot(): CompanionBubbleSchedulerSnapshot {
    return { dayKey, shownToday, shownSparkIds: [...shownSparkIds], dismissedDayKey };
  }

  function rollDay(currentMs: number): string {
    const current = calendarDayKey(currentMs);
    if (current !== dayKey) {
      dayKey = current;
      shownToday = 0;
      shownSparkIds.clear();
    }
    return current;
  }

  return {
    select(input: CompanionBubbleSelectionInput) {
      const current = rollDay(now());
      const bubble = selectCompanionBubbleCandidate({
        ...input,
        shownToday,
        dismissedForToday: dismissedDayKey === current,
        excludeSparkIds: [...(input.excludeSparkIds ?? []), ...shownSparkIds],
      });
      if (bubble) {
        shownToday += 1;
        shownSparkIds.add(bubble.sparkId);
        onChange?.(snapshot());
      }
      return bubble;
    },
    dismissForToday(currentMs: number = now()) {
      dismissedDayKey = rollDay(currentMs);
      onChange?.(snapshot());
    },
    snapshot,
    hydrate(next: Partial<CompanionBubbleSchedulerSnapshot>) {
      dayKey = next.dayKey ?? dayKey;
      shownToday = next.shownToday ?? shownToday;
      dismissedDayKey = next.dismissedDayKey ?? dismissedDayKey;
      shownSparkIds.clear();
      for (const id of next.shownSparkIds ?? []) shownSparkIds.add(id);
    },
  };
}

const desktopCompanionScheduler = createCompanionBubbleScheduler();

export function selectDesktopCompanionBubble(input: CompanionBubbleSelectionInput) {
  return desktopCompanionScheduler.select(input);
}

/** "Dismiss for today": Companion stays silent until the next calendar day. */
export function dismissCompanionBubblesForToday(currentMs: number = Date.now()): void {
  desktopCompanionScheduler.dismissForToday(currentMs);
}

let desktopScheduler: ReturnType<typeof createDreamScheduler> | undefined;

export function startDesktopDreamScheduler(options: DreamSchedulerOptions) {
  desktopScheduler?.dispose();
  const scheduler = createDreamScheduler(options);
  desktopScheduler = scheduler;
  return {
    refresh: scheduler.refresh,
    dispose() {
      if (desktopScheduler === scheduler) desktopScheduler = undefined;
      scheduler.dispose();
    },
  };
}

export function beginDreamSensitiveTurn(): () => void {
  return desktopScheduler?.beginTurn() ?? (() => {});
}
