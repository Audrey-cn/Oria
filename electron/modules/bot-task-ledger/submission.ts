import { createHash } from 'node:crypto';
import type { CreateBotTaskInput } from './types';

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Deterministically identify the user's original request (the fields the user chose) so a
 *  re-sent submission id cannot be matched to a different bot, session, group, backend,
 *  tier, permissions, prompt, profile or budget. Execution-side fields (title derivation,
 *  bound session ids, dispatch timestamps) are excluded: they change as the task runs. */
export function submissionFingerprintOf(input: CreateBotTaskInput): string {
  const metadata = { ...input.metadata };
  delete metadata.submissionFingerprint;
  return createHash('sha256')
    .update(canonicalJson({ ...input, metadata }))
    .digest('hex');
}
