/** Routing metadata only. Never store generated LLM answers in this cache. */
export interface IntentRouteDecision {
  targetSlot: string;
  recommendedSkills: string[];
  rpeContractHint?: string;
}

export interface IntentRouteCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export interface IntentRouteCacheStats {
  hits: number;
  misses: number;
  coalesced: number;
  entries: number;
}

/** Conservative heuristic: uncertain code/log-shaped prompts should pay for routing. */
function looksLikeCodeOrLogs(text: string): boolean {
  return (
    /```|~~~|[{};]|=>|===|!==|\$\(|<\/?[a-z][^>]*>/i.test(text) ||
    /^\s*(?:(?:export\s+)?(?:const|let|var|function|class|interface|import)\b|(?:async\s+)?def\s|(?:from\s+\S+\s+import)\b|(?:if|for|while)\s*\(|(?:return|throw)\s+|(?:Traceback|Error|TypeError|SyntaxError|ReferenceError):|at\s+\S+\s*\(|(?:\[?(?:DEBUG|INFO|WARN|ERROR|FATAL)\]?)(?:\s|:)|\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}|\$\s|>\s)/im.test(
      text
    ) ||
    /^\s*[\w.$]+\s*(?:=(?!=)|\+=|-=)/m.test(text) ||
    /^\s*[\w.$]+\([^\n]*\)\s*$/m.test(text)
  );
}

/**
 * Fingerprints short routing intents, not answers. Callers must bypass the cache
 * on null. Context is encoded as a tuple to avoid delimiter collisions.
 */
export function normalizeIntentFingerprint(input: {
  text: string;
  workspaceMode?: string;
  hasAttachments?: boolean;
}): string | null {
  if (input.text.length > 240 || looksLikeCodeOrLogs(input.text)) return null;
  const text = input.text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{P}+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!text || looksLikeCodeOrLogs(input.text.normalize('NFKC'))) return null;
  // Mode is an opaque routing context identifier; preserve its exact identity.
  return JSON.stringify([text, input.workspaceMode ?? '', input.hasAttachments ?? false]);
}

interface CacheEntry {
  decision: IntentRouteDecision;
  expiresAt: number;
}

interface PendingRoute {
  promise: Promise<IntentRouteDecision>;
  cacheable: boolean;
}

function copyDecision(decision: IntentRouteDecision): IntentRouteDecision {
  // Explicit projection prevents accidental storage of answer fields at runtime.
  return {
    targetSlot: decision.targetSlot,
    recommendedSkills: [...decision.recommendedSkills],
    ...(decision.rpeContractHint === undefined
      ? {}
      : { rpeContractHint: decision.rpeContractHint }),
  };
}

/** Bounded LRU of routing decisions with fixed TTL measured from each set. */
export class IntentRouteCache {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, CacheEntry>();
  private readonly pending = new Map<string, PendingRoute>();
  private hits = 0;
  private misses = 0;
  private coalesced = 0;

  constructor(options: IntentRouteCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000;
    this.maxEntries = options.maxEntries ?? 256;
    this.now = options.now ?? Date.now;
    if (!Number.isFinite(this.ttlMs) || this.ttlMs < 0) {
      throw new RangeError('ttlMs must be a finite non-negative number');
    }
    if (!Number.isSafeInteger(this.maxEntries) || this.maxEntries < 0) {
      throw new RangeError('maxEntries must be a non-negative safe integer');
    }
  }

  get(key: string): IntentRouteDecision | undefined {
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      this.misses++;
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits++;
    return copyDecision(entry.decision);
  }

  set(key: string, decision: IntentRouteDecision): void {
    this.invalidate(key);
    this.pruneExpired();
    if (this.maxEntries === 0 || this.ttlMs === 0) return;
    this.entries.set(key, { decision: copyDecision(decision), expiresAt: this.now() + this.ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
  }

  /** Pending callers still share their promise, but its result cannot repopulate the cache. */
  invalidate(key: string): void {
    this.entries.delete(key);
    const pending = this.pending.get(key);
    if (pending) pending.cacheable = false;
  }

  /** Clears stored decisions; lifetime counters and active single-flights are retained. */
  clear(): void {
    this.entries.clear();
    for (const pending of this.pending.values()) pending.cacheable = false;
  }

  /** Coalesced callers count separately and do not increment misses. */
  resolve(key: string, fetcher: () => Promise<IntentRouteDecision>): Promise<IntentRouteDecision> {
    // A newer explicit set takes precedence over an older in-flight fetch.
    if (this.entries.has(key)) {
      const cached = this.get(key);
      if (cached) return Promise.resolve(cached);
    } else if (!this.pending.has(key)) {
      this.misses++;
    }
    const existing = this.pending.get(key);
    if (existing) {
      this.coalesced++;
      return existing.promise;
    }
    // Defer invocation so even synchronous throws and reentrant fetchers are safe.
    const pending: PendingRoute = {
      cacheable: true,
      promise: Promise.resolve()
        .then(fetcher)
        .then((decision) => {
          const result = copyDecision(decision);
          if (pending.cacheable) this.set(key, result);
          return result;
        })
        .finally(() => {
          this.pending.delete(key);
        }),
    };
    this.pending.set(key, pending);
    return pending.promise;
  }

  stats(): IntentRouteCacheStats {
    this.pruneExpired();
    return {
      hits: this.hits,
      misses: this.misses,
      coalesced: this.coalesced,
      entries: this.entries.size,
    };
  }

  private pruneExpired(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }
}
