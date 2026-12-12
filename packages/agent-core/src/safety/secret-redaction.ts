/**
 * secret-redaction — mask credentials before they reach logs or a debug view.
 *
 * Original New CC implementation. Loop logs, request dumps, and the LLM debug
 * recorder can incidentally capture API keys, bearer tokens, and JWTs. This is
 * the single, tested place that scrubs them. It is deliberately conservative:
 * better to over-mask a high-entropy string than to leak a live key. Pure and
 * dependency-free so it runs in any boundary (logger adapter, recorder, IPC).
 */

const REDACTED = '[REDACTED]';

interface Pattern {
  re: RegExp;
  replace: string | ((match: string, ...groups: string[]) => string);
}

// Order matters: more specific tokens (JWT, provider keys) before the generic
// key=value catch-all so they are attributed to their precise kind.
const PATTERNS: Pattern[] = [
  // JSON Web Token: three base64url segments.
  {
    re: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g,
    replace: '[REDACTED-JWT]',
  },
  // OpenAI / Anthropic secret keys (sk-, sk-ant-…).
  { re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/g, replace: 'sk-[REDACTED]' },
  // GitHub tokens.
  { re: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}\b/g, replace: '[REDACTED-GH]' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replace: '[REDACTED-GH]' },
  // AWS access key id.
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replace: '[REDACTED-AWS]' },
  // Google API key.
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/g, replace: '[REDACTED-GOOGLE]' },
  // Slack tokens.
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: '[REDACTED-SLACK]' },
  // Authorization: Bearer <token>.
  { re: /\b(Bearer)\s+[A-Za-z0-9._-]{8,}/gi, replace: (_m, b: string) => `${b} ${REDACTED}` },
  // Generic "<sensitive-name> = value" / ": value". (Auth headers are handled by
  // the Bearer rule above, so 'authorization' is intentionally excluded here to
  // avoid masking the scheme word itself.)
  {
    re: /(\b(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|token|secret|client[_-]?secret|password|passwd|pwd)\b\s*[:=]\s*)(["']?)([^\s"',}[\]]{6,})\2/gi,
    replace: (_m, prefix: string, quote: string) => `${prefix}${quote}${REDACTED}${quote}`,
  },
];

/** Mask secrets inside a free-text string. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const { re, replace } of PATTERNS) {
    out = out.replace(re, replace as string);
  }
  return out;
}

const SENSITIVE_KEY =
  /(api[_-]?key|apikey|token|secret|password|passwd|pwd|authorization|cookie|set-cookie)/i;
const MAX_DEPTH = 8;

/**
 * Recursively redact a JSON-like value: string values are scrubbed, and any
 * value under a sensitively-named key is masked outright. Cycle- and depth-safe.
 */
export function redactSecretsDeep(value: unknown): unknown {
  return walk(value, 0, new WeakSet<object>());
}

function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactSecrets(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[REDACTED-DEPTH]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => walk(item, depth + 1, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY.test(key) ? REDACTED : walk(val, depth + 1, seen);
  }
  return out;
}
