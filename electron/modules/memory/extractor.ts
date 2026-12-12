/**
 * Heuristic durable-memory extractor (pure). Scans USER messages for sentences that
 * signal a stable preference / convention / fact / decision worth remembering across
 * sessions. Conservative by design: only clear signals match, and questions / tiny
 * fragments are skipped, so memory stays high-signal rather than noisy. An LLM judge
 * can refine candidates later.
 */

import type { MemoryCandidate, MemoryKind } from './types';

interface SignalRule {
  kind: MemoryKind;
  salience: number;
  pattern: RegExp;
}

// Higher salience = stronger durable signal. English + Chinese.
const SIGNAL_RULES: SignalRule[] = [
  // ── preferences ────────────────────────────────────────────────────────────
  { kind: 'preference', salience: 0.9, pattern: /\bfrom now on\b/i },
  {
    kind: 'preference',
    salience: 0.85,
    pattern: /\b(always|never)\s+(use|do|add|include|write|run|prefer|call|name|format|put)\b/i,
  },
  {
    kind: 'preference',
    salience: 0.8,
    pattern: /\b(please\s+)?(don'?t|do not|never)\s+(use|add|include|do|call|run|commit|push)\b/i,
  },
  {
    kind: 'preference',
    salience: 0.7,
    pattern: /\bi\s+(prefer|always use|usually use|like to use|want you to|'?d like you to)\b/i,
  },
  { kind: 'preference', salience: 0.75, pattern: /\buse\b[^.?!]{1,40}\binstead of\b/i },
  { kind: 'preference', salience: 0.9, pattern: /(以后|从现在起|今后|从今往后|默认情况下)/ },
  {
    kind: 'preference',
    salience: 0.7,
    pattern: /(我|我们|咱们)(喜欢|偏好|习惯|总是|一般都|倾向于|希望你)/,
  },
  {
    kind: 'preference',
    salience: 0.8,
    pattern: /(别|不要|不准|请勿|永远不要)(再)?(用|加|调用|跑|写|提交|推送)/,
  },
  {
    kind: 'preference',
    salience: 0.85,
    pattern: /(总是|始终|一律|务必|记得要?)(用|使用|加|调用|跑)/,
  },

  // ── conventions ──────────────────────────────────────────────────────────────
  {
    kind: 'convention',
    salience: 0.7,
    pattern: /\bwe\s+(use|prefer)\b[^.?!]{1,50}\b(for|to|as|when)\b/i,
  },
  {
    kind: 'convention',
    salience: 0.8,
    pattern: /\bour\s+(convention|standard|style|rule|policy)\s+is\b/i,
  },
  {
    kind: 'convention',
    salience: 0.75,
    pattern: /\bthe\s+(project|codebase|team|repo)\s+(uses|prefers|requires|follows)\b/i,
  },
  {
    kind: 'convention',
    salience: 0.7,
    pattern: /(我们|项目|团队|代码库|咱们)(用|使用|采用|遵循|约定|规范是?)/,
  },

  // ── decisions ────────────────────────────────────────────────────────────────
  {
    kind: 'decision',
    salience: 0.7,
    pattern: /\bwe\s+(decided|agreed|will use|are going to use|chose)\b/i,
  },
  { kind: 'decision', salience: 0.7, pattern: /(我们?)(决定|选择了?|选定了?|定了用|确定用|敲定)/ },

  // ── facts (lower salience — riskier) ─────────────────────────────────────────
  {
    kind: 'fact',
    salience: 0.5,
    pattern: /\b(the|our)\s+\w+\s+(is located|lives|is at|is in|can be found)\b/i,
  },
  { kind: 'fact', salience: 0.5, pattern: /(位于|路径是|地址是|放在.{1,20}(目录|文件夹))/ },
];

const MIN_SENTENCE_LENGTH = 8;
const MAX_CANDIDATE_LENGTH = 200;

const INTERNAL_PLAN_MEMORY_ARTIFACTS = new Set([
  'do not call tools',
  'do not include prefaces, markdown tables, code fences, or final implementation',
  'do not call any other tools for this planning turn',
]);

function normalizeInternalArtifact(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[.!?。！？]+$/g, '')
    .replace(/\s+/g, ' ');
}

export function isKnownInternalMemoryArtifact(text: string): boolean {
  return INTERNAL_PLAN_MEMORY_ARTIFACTS.has(normalizeInternalArtifact(text));
}

/** Split a message into rough sentences across English and CJK terminators. */
function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?。！？\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalize(sentence: string): string {
  const collapsed = sentence
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。!！?？]+$/, '');
  return collapsed.length > MAX_CANDIDATE_LENGTH
    ? `${collapsed.slice(0, MAX_CANDIDATE_LENGTH - 1)}…`
    : collapsed;
}

function isQuestion(sentence: string): boolean {
  return /[?？]\s*$/.test(sentence.trim());
}

/**
 * Extract durable-memory candidates from user message texts. Returns the strongest
 * (kind, salience) per matching sentence, de-duplicated by normalized text.
 */
export function extractMemoryCandidates(userTexts: readonly string[]): MemoryCandidate[] {
  const byText = new Map<string, MemoryCandidate>();

  for (const text of userTexts) {
    if (!text) continue;
    for (const sentence of splitSentences(text)) {
      if (sentence.length < MIN_SENTENCE_LENGTH || isQuestion(sentence)) continue;
      if (isKnownInternalMemoryArtifact(sentence)) continue;

      let best: SignalRule | null = null;
      for (const rule of SIGNAL_RULES) {
        if (rule.pattern.test(sentence) && (!best || rule.salience > best.salience)) {
          best = rule;
        }
      }
      if (!best) continue;

      const normalized = normalize(sentence);
      if (normalized.length < MIN_SENTENCE_LENGTH) continue;
      const key = normalized.toLowerCase();
      const existing = byText.get(key);
      if (!existing || best.salience > existing.salience) {
        byText.set(key, { kind: best.kind, text: normalized, salience: best.salience });
      }
    }
  }

  return [...byText.values()].sort((a, b) => b.salience - a.salience);
}
