/**
 * Sentry PII scrubber — strips personally identifiable information from
 * Sentry events before they leave the application.
 *
 * Usage:
 *   import { beforeSendScrubber } from '@electron/shared/sentry-pii-scrubber';
 *   Sentry.init({ dsn, beforeSend: beforeSendScrubber });
 */

// ── PII patterns to redact ─────────────────────────────────────────────────

const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const IP_PATTERN = /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g;
const PHONE_PATTERN = /(\+?\d{1,3}[-.\s]?)?\(?\d{2,4}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,4}\b/g;
const CREDIT_CARD_PATTERN = /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g;
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/g;
const PATH_PATTERN = /\/(?:Users|home|home)\/[^\s/]+/g;
const API_KEY_PATTERN = /(?:api[_-]?key|token|secret|password|auth)["']?\s*[:=]\s*["']?[^\s"']+/gi;
const JWT_PATTERN = /eyJ[A-Za-z0-9-_]+\.eyJ[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+/g;

// ── Redaction logic ─────────────────────────────────────────────────────────

const REDACTED = '[REDACTED]';

function redactString(input: string): string {
  let result = input;
  result = result.replace(EMAIL_PATTERN, REDACTED);
  result = result.replace(IP_PATTERN, REDACTED);
  result = result.replace(PHONE_PATTERN, REDACTED);
  result = result.replace(CREDIT_CARD_PATTERN, REDACTED);
  result = result.replace(SSN_PATTERN, REDACTED);
  result = result.replace(PATH_PATTERN, REDACTED);
  result = result.replace(API_KEY_PATTERN, `$1=${REDACTED}`);
  result = result.replace(JWT_PATTERN, REDACTED);
  return result;
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[DEEP]';

  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;

  if (Array.isArray(value)) {
    return value.map((v) => redactValue(v, depth + 1));
  }

  if (typeof value === 'object') {
    const obj: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      const lowerKey = key.toLowerCase();
      // Always redact known PII field names
      if (
        lowerKey.includes('password') ||
        lowerKey.includes('secret') ||
        lowerKey.includes('token') ||
        lowerKey.includes('apikey') ||
        lowerKey.includes('api_key') ||
        lowerKey.includes('authorization') ||
        lowerKey.includes('cookie') ||
        lowerKey.includes('ssn') ||
        lowerKey.includes('email') ||
        lowerKey.includes('phone') ||
        lowerKey.includes('address')
      ) {
        obj[key] = REDACTED;
      } else {
        obj[key] = redactValue(val, depth + 1);
      }
    }
    return obj;
  }

  return value;
}

// ── Sentry beforeSend hook ──────────────────────────────────────────────────

/**
 * Sentry `beforeSend` hook that scrubs PII from events.
 *
 * Strips:
 * - Email addresses, IP addresses, phone numbers
 * - Credit card numbers, SSNs
 * - Local filesystem paths (user home directories)
 * - API keys, tokens, passwords in string form
 * - JWT tokens
 * - Known PII field names in object structures
 */
export function beforeSendScrubber<
  T extends {
    message?: string;
    extra?: Record<string, unknown>;
    tags?: Record<string, string>;
    breadcrumbs?: Array<{ message?: string; data?: Record<string, unknown> }>;
  },
>(event: T): T {
  // Deep clone to avoid mutating the original event
  const cloned: T = JSON.parse(JSON.stringify(event));

  // Scrub top-level message
  if (cloned.message) {
    cloned.message = redactString(cloned.message);
  }

  // Scrub extra data
  if (cloned.extra) {
    cloned.extra = redactValue(cloned.extra) as Record<string, unknown>;
  }

  // Scrub tags
  if (cloned.tags) {
    const scrubbedTags: Record<string, string> = {};
    for (const [key, value] of Object.entries(cloned.tags)) {
      scrubbedTags[key] = redactString(value);
    }
    cloned.tags = scrubbedTags;
  }

  // Scrub breadcrumbs
  if (cloned.breadcrumbs) {
    for (const crumb of cloned.breadcrumbs) {
      if (crumb.message) {
        crumb.message = redactString(crumb.message);
      }
      if (crumb.data) {
        crumb.data = redactValue(crumb.data) as Record<string, unknown>;
      }
    }
  }

  return cloned;
}

// ── Export for testing ─────────────────────────────────────────────────────

export { redactString, redactValue, REDACTED };
