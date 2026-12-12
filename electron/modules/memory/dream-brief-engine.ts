/**
 * dream-brief-engine — Dream v2 sanitized web cross-research & Companion
 * playful reminder scheduler.
 *
 * Enforces strict privacy & anti-interruption guardrails:
 *   1. `extractSanitizedTopicKeywords` strips local paths, URLs, tokens, and
 *      private repo identifiers before any opt-in web query.
 *   2. `CompanionDreamScheduler` enforces daily cap (1-3), unified Do Not
 *      Disturb silence, idle-only emission, and 8-10s auto-dismiss metadata.
 *   3. `enrichSparkWithResearchBrief` merges sanitized external leads with the
 *      local Dream spark into a structured Morning Brief.
 */

export interface DreamBriefSource {
  title: string;
  url: string;
  domain: string;
  snippet?: string;
}

export interface DreamBriefSparkInput {
  id: string;
  title: string;
  insight: string;
  linkedNodeIds?: string[];
  actionPrompt: string;
}

export interface EnrichedDreamBrief extends DreamBriefSparkInput {
  sanitizedQuery: string;
  externalSources: DreamBriefSource[];
  crossSynthesis: string;
}

export interface CompanionDreamPolicy {
  enabled: boolean;
  doNotDisturb: boolean;
  dailyCap: 1 | 2 | 3;
  minIdleMs?: number;
  cooldownMs?: number;
}

export interface CompanionDreamBubble {
  sparkId: string;
  message: string;
  autoDismissMs: number;
  actionPrompt: string;
}

export type CompanionDreamDecision =
  | { shouldShow: true; bubble: CompanionDreamBubble }
  | {
      shouldShow: false;
      reason:
        'disabled' | 'do_not_disturb' | 'not_idle' | 'daily_cap_reached' | 'cooldown' | 'no_spark';
    };

export type DreamBriefStatus = 'unread' | 'read' | 'adopted';

export interface DreamBriefStatusSnapshot {
  read: string[];
  adopted: string[];
}

export interface SanitizedKeywordOptions {
  /** Extra private identifiers (repo names, codenames) that must never reach a web query. */
  privateTerms?: readonly string[];
}

export interface DreamLightModelRefinement {
  title?: string;
  insight?: string;
  actionPrompt?: string;
}

export type DreamLightModelFn = (
  input: DreamBriefSparkInput,
  instructions: string
) => Promise<DreamLightModelRefinement | string | null | undefined>;

export interface RefinedDreamBrief extends DreamBriefSparkInput {
  refined: boolean;
}

/**
 * Persistable adoption/read ledger. Delivered or adopted briefs must never
 * resurface as Companion bubbles.
 */
export class DreamBriefStatusStore {
  private readonly readIds = new Set<string>();
  private readonly adoptedIds = new Set<string>();
  private readonly onChange?: (snapshot: DreamBriefStatusSnapshot) => void;

  constructor(
    snapshot?: Partial<DreamBriefStatusSnapshot>,
    onChange?: (snapshot: DreamBriefStatusSnapshot) => void
  ) {
    for (const id of snapshot?.read ?? []) if (id) this.readIds.add(id);
    for (const id of snapshot?.adopted ?? []) {
      if (!id) continue;
      this.adoptedIds.add(id);
      this.readIds.add(id);
    }
    this.onChange = onChange;
  }

  markRead(id: string): DreamBriefStatus {
    if (!id) return 'unread';
    this.readIds.add(id);
    this.notify();
    return this.status(id);
  }

  markAdopted(id: string): DreamBriefStatus {
    if (!id) return 'unread';
    this.adoptedIds.add(id);
    this.readIds.add(id);
    this.notify();
    return 'adopted';
  }

  status(id: string): DreamBriefStatus {
    if (this.adoptedIds.has(id)) return 'adopted';
    return this.readIds.has(id) ? 'read' : 'unread';
  }

  isRead(id: string): boolean {
    return this.status(id) !== 'unread';
  }

  isAdopted(id: string): boolean {
    return this.adoptedIds.has(id);
  }

  snapshot(): DreamBriefStatusSnapshot {
    return { read: [...this.readIds], adopted: [...this.adoptedIds] };
  }

  toJSON(): DreamBriefStatusSnapshot {
    return this.snapshot();
  }

  private notify() {
    this.onChange?.(this.snapshot());
  }
}

let defaultDreamBriefStatus = new DreamBriefStatusStore();

export function getDreamBriefStatusStore(): DreamBriefStatusStore {
  return defaultDreamBriefStatus;
}

export function markDreamBriefRead(id: string): DreamBriefStatus {
  return defaultDreamBriefStatus.markRead(id);
}

export function markDreamBriefAdopted(id: string): DreamBriefStatus {
  return defaultDreamBriefStatus.markAdopted(id);
}

export function getDreamBriefStatus(id: string): DreamBriefStatus {
  return defaultDreamBriefStatus.status(id);
}

export function isDreamBriefAdopted(id: string): boolean {
  return defaultDreamBriefStatus.isAdopted(id);
}

export function exportDreamBriefStatus(): DreamBriefStatusSnapshot {
  return defaultDreamBriefStatus.toJSON();
}

export function hydrateDreamBriefStatus(
  snapshot: Partial<DreamBriefStatusSnapshot>,
  onChange?: (next: DreamBriefStatusSnapshot) => void
): void {
  defaultDreamBriefStatus = new DreamBriefStatusStore(snapshot, onChange);
}

/** Test seam: restore the module-level ledger to an empty state. */
export function resetDreamBriefStatus(): void {
  defaultDreamBriefStatus = new DreamBriefStatusStore();
}

const DEFAULT_MIN_IDLE_MS = 5 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 90 * 60 * 1000;
const DEFAULT_AUTO_DISMISS_MS = 9_000;

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'have',
  'your',
  'about',
  'project',
  'local',
  'oria',
  'newcc',
  '用户',
  '项目',
  '本地',
  '当前',
  '以及',
  '相关',
]);

/**
 * Extract generic, privacy-safe domain keywords from local Dream text.
 * Strips filesystem paths, URLs, owner/repo slugs, hex tokens, and secrets.
 */
export function extractSanitizedTopicKeywords(
  title: string,
  insight: string,
  options?: SanitizedKeywordOptions
): string[] {
  const combined = `${title} ${insight}`
    // Strip Unix/Windows absolute paths
    .replace(/(?:\/[A-Za-z0-9._-]+){2,}/g, ' ')
    .replace(/[A-Za-z]:\\[^\s]+/g, ' ')
    // Strip URLs and emails
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\S+@\S+\.\S+/g, ' ')
    // Strip GitHub-like owner/repo slugs
    .replace(/\b[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+\b/g, ' ')
    // Strip long hex/API-key-like tokens
    .replace(/\b(?:sk|tvly|ghp|gho|pat)[-_][A-Za-z0-9_-]{6,}\b/gi, ' ')
    .replace(/\b[0-9a-f]{12,}\b/gi, ' ');

  const tokens = combined.match(/[A-Za-z][A-Za-z0-9-]{2,24}|[\u4e00-\u9fff]{2,8}/g) ?? [];
  const privateTerms = new Set(
    (options?.privateTerms ?? []).map((term) => term.trim().toLowerCase()).filter(Boolean)
  );
  const seen = new Set<string>();
  const keywords: string[] = [];

  for (const raw of tokens) {
    const key = raw.toLowerCase();
    if (STOP_WORDS.has(key) || privateTerms.has(key) || seen.has(key)) continue;
    if (/[/\\:@]/.test(raw)) continue;
    seen.add(key);
    keywords.push(raw);
    if (keywords.length >= 4) break;
  }

  return keywords;
}

export function formatPlayfulCompanionMessage(
  spark: Pick<DreamBriefSparkInput, 'title' | 'linkedNodeIds'>,
  language: 'zh' | 'en' = 'zh'
): string {
  const links = spark.linkedNodeIds?.length ?? 0;
  if (language === 'en') {
    return links >= 2
      ? `Hey! I spotted a spark connecting ${links} of your notes around "${spark.title}" — want a quick peek?`
      : `Psst — a fresh thought on "${spark.title}" just clicked. Want to take a quick look?`;
  }
  return links >= 2
    ? `嘿，我发现你星图里 ${links} 条脉络在「${spark.title}」上有点共鸣 ✨ 要不要瞄一眼？`
    : `嗨，刚整理出一条关于「${spark.title}」的小灵感 ✨ 闲下来时要不要看看？`;
}

/**
 * Optional light-model pass. Falls back to the local spark on any model error
 * so Dream never loses a brief just because the refinement failed.
 */
export async function refineSparkWithLightModel(
  spark: DreamBriefSparkInput,
  refine: DreamLightModelFn
): Promise<RefinedDreamBrief> {
  try {
    const result = await refine(
      spark,
      'Write title as a single, actionable headline that tells the user what they can do or learn at a glance. ' +
        'Use the language of the input. Aim for 10–22 Chinese characters or a short English headline of at most 64 characters. ' +
        'Skip introductory labels and surrounding quotes. Keep the supporting context in insight.'
    );
    if (!result) return { ...spark, refined: false };
    if (typeof result === 'string') {
      const insight = result.trim();
      return insight ? { ...spark, insight, refined: true } : { ...spark, refined: false };
    }
    return {
      ...spark,
      ...(result.title?.trim() ? { title: result.title.trim() } : {}),
      ...(result.insight?.trim() ? { insight: result.insight.trim() } : {}),
      ...(result.actionPrompt?.trim() ? { actionPrompt: result.actionPrompt.trim() } : {}),
      refined: true,
    };
  } catch {
    return { ...spark, refined: false };
  }
}

export class CompanionDreamScheduler {
  private shownDayKey = '';
  private shownToday = 0;
  private lastShownAt = 0;
  private readonly shownSparkIds = new Set<string>();

  evaluate(params: {
    policy: CompanionDreamPolicy;
    idleMs: number;
    nowMs?: number;
    sparks: readonly DreamBriefSparkInput[];
    language?: 'zh' | 'en';
  }): CompanionDreamDecision {
    const { policy, idleMs, sparks } = params;
    const now = params.nowMs ?? Date.now();

    if (!policy.enabled) return { shouldShow: false, reason: 'disabled' };
    if (policy.doNotDisturb) return { shouldShow: false, reason: 'do_not_disturb' };

    const minIdle = policy.minIdleMs ?? DEFAULT_MIN_IDLE_MS;
    if (idleMs < minIdle) return { shouldShow: false, reason: 'not_idle' };

    const dayKey = new Date(now).toISOString().slice(0, 10);
    if (dayKey !== this.shownDayKey) {
      this.shownDayKey = dayKey;
      this.shownToday = 0;
    }

    const cap = Math.min(3, Math.max(1, policy.dailyCap));
    if (this.shownToday >= cap) return { shouldShow: false, reason: 'daily_cap_reached' };

    const cooldown = policy.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    if (this.lastShownAt > 0 && now - this.lastShownAt < cooldown) {
      return { shouldShow: false, reason: 'cooldown' };
    }

    const candidate = sparks.find((s) => !this.shownSparkIds.has(s.id));
    if (!candidate) return { shouldShow: false, reason: 'no_spark' };

    this.shownToday += 1;
    this.lastShownAt = now;
    this.shownSparkIds.add(candidate.id);

    return {
      shouldShow: true,
      bubble: {
        sparkId: candidate.id,
        message: formatPlayfulCompanionMessage(candidate, params.language ?? 'zh'),
        autoDismissMs: DEFAULT_AUTO_DISMISS_MS,
        actionPrompt: candidate.actionPrompt,
      },
    };
  }
}

export type DreamWebSearchFn = (query: string) => Promise<
  Array<{
    title: string;
    url: string;
    snippet?: string;
  }>
>;

export async function enrichSparkWithResearchBrief(
  spark: DreamBriefSparkInput,
  searchFn: DreamWebSearchFn,
  options?: SanitizedKeywordOptions
): Promise<EnrichedDreamBrief> {
  const keywords = extractSanitizedTopicKeywords(spark.title, spark.insight, options);
  const sanitizedQuery = keywords.join(' ').trim();
  if (!sanitizedQuery) {
    return {
      ...spark,
      sanitizedQuery: '',
      externalSources: [],
      crossSynthesis: spark.insight,
    };
  }

  const rawResults = await searchFn(sanitizedQuery).catch(() => []);
  const externalSources: DreamBriefSource[] = [];
  const seenUrls = new Set<string>();

  for (const item of rawResults) {
    if (externalSources.length >= 3) break;
    if (!item.url || seenUrls.has(item.url)) continue;
    try {
      const parsed = new URL(item.url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      seenUrls.add(item.url);
      externalSources.push({
        title: item.title.trim(),
        url: item.url,
        domain: parsed.hostname.replace(/^www\./i, ''),
        ...(item.snippet ? { snippet: item.snippet.trim() } : {}),
      });
    } catch {
      /* Skip invalid URLs */
    }
  }

  const crossSynthesis =
    externalSources.length > 0
      ? `${spark.insight}（已交叉参考 ${externalSources.length} 条外部来源：${externalSources.map((s) => s.domain).join(' / ')}）`
      : spark.insight;

  return {
    ...spark,
    sanitizedQuery,
    externalSources,
    crossSynthesis,
  };
}
