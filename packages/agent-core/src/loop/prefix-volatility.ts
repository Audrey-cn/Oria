/**
 * prefix-volatility — detect cache-busting content in the request prefix.
 *
 * Original New CC implementation. Providers cache the request prefix (system
 * prompt + tool specs) to cut cost and latency, but a cache hit requires the
 * prefix to be byte-stable across turns. A single embedded UUID, wall-clock
 * timestamp, JWT, or content hash silently changes the prefix every turn and
 * collapses the hit rate — an expensive, invisible regression.
 *
 * This scanner flags the common volatile patterns so the loop can warn (and a
 * future settings view can surface "your system prompt keeps cache-missing
 * because it embeds the current time"). It is a read-only heuristic: it never
 * rewrites the prefix, only reports.
 */

import type { CoreToolSpec } from '../ports/model-client';
import { promptPrefixMaterial } from './immutable-prefix';
import { fnv1a } from './hash';

export type VolatilityKind = 'uuid' | 'timestamp' | 'unix-time' | 'jwt' | 'hash' | 'iso-date';

export interface VolatilityFinding {
  kind: VolatilityKind;
  /** The matched substring (truncated for safety). */
  sample: string;
  /** Character offset of the match within the scanned material. */
  index: number;
}

interface VolatilityRule {
  kind: VolatilityKind;
  pattern: RegExp;
}

// Each pattern is global so we can collect every occurrence. Ordering matters:
// more specific patterns (JWT, UUID) precede the broader hash pattern so a token
// is attributed to its most precise kind, and overlapping ranges are de-duped.
const RULES: VolatilityRule[] = [
  {
    kind: 'uuid',
    pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  },
  {
    // JWT: three base64url segments separated by dots, starting with the
    // canonical `eyJ` header marker.
    kind: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g,
  },
  {
    // ISO-8601 instant, e.g. 2026-06-24T14:15:30Z or with offset.
    kind: 'timestamp',
    pattern: /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/g,
  },
  {
    // Plain ISO date (weaker signal than a full instant).
    kind: 'iso-date',
    pattern: /\b\d{4}-\d{2}-\d{2}\b/g,
  },
  {
    // Unix epoch seconds (10 digits) or millis (13 digits).
    kind: 'unix-time',
    pattern: /\b1[0-9]{9}(?:[0-9]{3})?\b/g,
  },
  {
    // Long hex run (≥32) — content hashes, git SHAs, etc.
    kind: 'hash',
    pattern: /\b[0-9a-f]{32,}\b/gi,
  },
];

const MAX_SAMPLE_LENGTH = 64;

function scan(material: string): VolatilityFinding[] {
  const findings: VolatilityFinding[] = [];
  const claimed: Array<[number, number]> = [];
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0;
    for (let m = rule.pattern.exec(material); m !== null; m = rule.pattern.exec(material)) {
      const start = m.index;
      const end = start + m[0].length;
      // Skip a match already covered by a more specific earlier rule
      // (e.g. the hex inside a UUID, or the date inside an ISO instant).
      const overlaps = claimed.some(([s, e]) => start < e && end > s);
      if (overlaps) continue;
      claimed.push([start, end]);
      findings.push({
        kind: rule.kind,
        sample: m[0].slice(0, MAX_SAMPLE_LENGTH),
        index: start,
      });
    }
  }
  return findings.sort((a, b) => a.index - b.index);
}

/** Scan an arbitrary prefix string for cache-busting volatile tokens. */
export function detectVolatileTokens(material: string): VolatilityFinding[] {
  return scan(material);
}

export interface PrefixVolatilityReport {
  /** Digest of the prefix (same value computePromptPrefix returns). */
  digest: string;
  /** True when any volatile token was found. */
  volatile: boolean;
  findings: VolatilityFinding[];
}

/**
 * Scan the cacheable prefix (system prompt + tool specs) and report any volatile
 * tokens that would break prompt-cache hits. The digest is included so callers
 * can correlate with `computePromptPrefix`.
 */
export function detectPrefixVolatility(
  systemPrompt: string | undefined,
  tools: readonly CoreToolSpec[]
): PrefixVolatilityReport {
  // Scan the exact canonical materials the digest is computed over, so a
  // reported finding always explains a prefix change.
  const material = promptPrefixMaterial(systemPrompt, tools);
  const findings = scan(material);
  return { digest: fnv1a(material), volatile: findings.length > 0, findings };
}
