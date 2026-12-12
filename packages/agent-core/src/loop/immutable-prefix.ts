/**
 * immutable-prefix — a stable digest of the cacheable request prefix.
 *
 * Original New CC implementation. The system prompt + tool definitions form a
 * byte-stable prefix across the steps of a turn. Providers cache that prefix to
 * cut cost/latency (Anthropic via explicit cache_control, DeepSeek/OpenAI
 * server-side automatically). This helper produces a cheap, deterministic digest
 * so the loop can confirm the prefix stayed stable (a cache hit) and adapters can
 * key provider cache hints off it.
 */

import type { CoreToolSpec } from '../ports/model-client';
import type { JsonValue } from '../contracts/tools';
import { fnv1a } from './hash';

export interface PromptPrefix {
  /** Deterministic digest of (systemPrompt + tool specs). */
  digest: string;
  /** Number of tools in the prefix. */
  toolCount: number;
}

/**
 * Canonical bytes hashed for the cacheable prefix. Exported so the volatility
 * scanner inspects exactly the same material the digest covers.
 */
export function promptPrefixMaterial(
  systemPrompt: string | undefined,
  tools: readonly CoreToolSpec[]
): string {
  const parts = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    schema: stableJson(tool.inputSchema),
  }));
  // Code-unit order, not localeCompare: the sort key must not depend on the
  // host locale, and duplicate names (schema variants) need a deterministic
  // tie-break instead of relying on input order.
  parts.sort(
    (a, b) =>
      compareCodeUnits(a.name, b.name) ||
      compareCodeUnits(a.description, b.description) ||
      compareCodeUnits(a.schema, b.schema)
  );
  const toolPart = parts
    .map((tool) => `${tool.name}\0${tool.description}\0${tool.schema}`)
    .join('\x01');
  return `${systemPrompt ?? ''}\x02${toolPart}`;
}

export function computePromptPrefix(
  systemPrompt: string | undefined,
  tools: readonly CoreToolSpec[]
): PromptPrefix {
  return {
    digest: fnv1a(promptPrefixMaterial(systemPrompt, tools)),
    toolCount: tools.length,
  };
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function stableJson(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(obj[key] as JsonValue)}`)
    .join(',')}}`;
}
