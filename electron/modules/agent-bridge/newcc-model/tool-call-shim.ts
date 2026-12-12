/**
 * Local-model tool-calling shim (L2-d). Many small local models (e.g.
 * qwen2.5-coder:1.5b via Ollama) ignore native function-calling and instead
 * describe the tool call in plain text. This shim gives them a parseable text
 * protocol and a streaming parser that turns that text back into structured
 * tool calls — so tool use works without native function-calling support.
 *
 * Empirically grounded: the 1.5b model emitted a `{"name":..,"arguments":..}`
 * block as text with `finish_reason: stop` and no `tool_calls`.
 */

import { coerceToolArgsText, type AgentToolDefinition } from '@oria/agent-core';

export const TOOL_CALL_OPEN = '<tool_call>';
export const TOOL_CALL_CLOSE = '</tool_call>';

/** Best-effort JSON-Schema type label (handles type arrays, anyOf, arrays). */
function schemaTypeLabel(def: unknown): string {
  if (!def || typeof def !== 'object') return 'any';
  const schema = def as Record<string, unknown>;
  if (schema.type) return Array.isArray(schema.type) ? schema.type.join('|') : String(schema.type);
  if (Array.isArray(schema.anyOf)) {
    const types = schema.anyOf
      .map((s) => (s && typeof s === 'object' ? (s as Record<string, unknown>).type : undefined))
      .filter(Boolean);
    return types.length ? types.join('|') : 'any';
  }
  return 'any';
}

/** Compact one-line parameter signature, e.g. `path: string, old_text?: string|null`. */
function compactParams(inputSchema: Record<string, unknown> | undefined): string {
  const props = (inputSchema?.properties ?? {}) as Record<string, unknown>;
  const required = new Set((inputSchema?.required as string[] | undefined) ?? []);
  return Object.entries(props)
    .map(([name, def]) => `${name}${required.has(name) ? '' : '?'}: ${schemaTypeLabel(def)}`)
    .join(', ');
}

/** First sentence of a description, truncated — verbose tool docs overwhelm small models. */
function shortDescription(description: string): string {
  const firstSentence = (description ?? '').split(/(?<=[.。])\s/)[0].trim();
  return firstSentence.length > 140 ? `${firstSentence.slice(0, 137)}…` : firstSentence;
}

/**
 * A system-prompt section teaching a non-native model the text tool protocol.
 * Tools are rendered as COMPACT signatures (name + param types + a short
 * description) instead of full JSON Schemas: dumping 26 verbose schemas (~20KB)
 * overwhelmed small local models (verified: gemma3:4b stopped calling tools and
 * just claimed success). The model can request the full schema by reasoning over
 * the param names. AgentLoop checks the original schema before tool dispatch.
 */
export function buildPromptToolInstructions(tools: readonly AgentToolDefinition[]): string {
  if (!tools || tools.length === 0) return '';
  const lines = tools.map((tool) => {
    const params = compactParams(tool.inputSchema);
    return `- ${tool.name}(${params}): ${shortDescription(tool.description)}`;
  });
  return [
    'You have tools. You MUST call a tool to perform ANY file, terminal, browser, or system action.',
    'NEVER claim you did something (created a file, ran a command, opened a page) without actually calling the tool. Do not invent or fabricate results — if a task needs an action, call the tool.',
    'To call a tool, output EXACTLY this block and nothing else:',
    `${TOOL_CALL_OPEN}{"name": "<tool_name>", "arguments": { ... }}${TOOL_CALL_CLOSE}`,
    'Use raw JSON for the arguments. Call one tool at a time, then wait for its result before continuing.',
    '',
    'Available tools:',
    ...lines,
  ].join('\n');
}

export interface ParsedTextToolCall {
  toolName: string;
  input: Record<string, unknown>;
}

export type ToolCallStreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; toolName: string; input: Record<string, unknown> };

function parseToolBlock(content: string): ParsedTextToolCall | null {
  // Prompt text is less authoritative than a native tool frame. Require an
  // exact object or a complete fence, with no trailing-comma repair.
  const parsed = coerceToolArgsText(content, { allowTrailingCommas: false });
  if (!parsed) return null;
  const names = ['name', 'tool', 'tool_name'].filter((key) => Object.hasOwn(parsed, key));
  if (names.length !== 1 || Object.hasOwn(parsed, 'args')) return null;
  const toolName = parsed[names[0]];
  if (typeof toolName !== 'string' || !toolName.trim()) return null;
  const keys = ['arguments', 'input', 'parameters'].filter((key) => Object.hasOwn(parsed, key));
  if (keys.length !== 1) return null;
  const input = parsed[keys[0]];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  return { toolName, input: input as Record<string, unknown> };
}

/**
 * Decide a buffered assistant message into ordered text / tool-call events.
 * Handles two real local-model behaviors:
 *   1. `<tool_call>{...}</tool_call>` delimited blocks (what we instruct), and
 *   2. a BARE JSON object that matches a known tool name — verified behavior of
 *      qwen2.5-coder:1.5b, which emits `{"name":..,"arguments":..}` with no
 *      delimiters. Bare JSON is only accepted when its name is a known tool, to
 *      avoid mistaking ordinary JSON output for a tool call.
 */
export function decideToolCallText(
  text: string,
  toolNames?: readonly string[]
): { events: ToolCallStreamEvent[]; sawToolCall: boolean } {
  const known = toolNames ? new Set(toolNames) : null;
  const nameOk = (name: string) => !known || known.has(name);

  const asText = () => ({
    events: text.trim() ? [{ type: 'text' as const, text }] : [],
    sawToolCall: false,
  });
  const events: ToolCallStreamEvent[] = [];
  const re = new RegExp(`${TOOL_CALL_OPEN}([\\s\\S]*?)${TOOL_CALL_CLOSE}`, 'g');
  // A second broken block (or a mix of bare and tagged calls) invalidates
  // the whole batch. Keep the original response available as text.
  const hasUnparsedCall = (value: string) => /<\/?tool_call|[{}]/.test(value);
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const before = text.slice(lastIndex, match.index);
    const call = parseToolBlock(match[1]);
    if (!call || !nameOk(call.toolName) || hasUnparsedCall(before)) return asText();
    if (before.trim()) events.push({ type: 'text', text: before });
    events.push({ type: 'tool-call', toolName: call.toolName, input: call.input });
    lastIndex = re.lastIndex;
  }

  if (events.length > 0) {
    const after = text.slice(lastIndex);
    if (hasUnparsedCall(after)) return asText();
    if (after.trim()) events.push({ type: 'text', text: after });
    return { events, sawToolCall: true };
  }

  // Accept only a complete standalone object, including Gemma's known
  // fenced tool_call>...</tool_call> variation. Never execute a JSON prefix.
  const gemma = text.trim().match(/^```tool_call>([\s\S]*?)<\/tool_call>```$/);
  if (!gemma && !known) return asText();
  const call = parseToolBlock(gemma ? gemma[1] : text);
  if (!call || !nameOk(call.toolName)) return asText();
  return {
    events: [{ type: 'tool-call', toolName: call.toolName, input: call.input }],
    sawToolCall: true,
  };
}

/**
 * A buffering parser: feed assistant text via `push` (buffered, returns nothing)
 * and resolve the whole message at `flush`. Buffering — rather than live
 * streaming — keeps tool-call output clean (a bare-JSON tool call is reconstructed
 * as a structured call instead of leaking into the visible message). Prompt-mode
 * is opt-in for weak local models, so trading live streaming for clean tool use is
 * acceptable; a delimiter-streaming mode can be added later if needed.
 */
export function createTextToolCallParser(toolNames?: readonly string[]) {
  let buffer = '';
  let sawToolCall = false;
  return {
    push(chunk: string): ToolCallStreamEvent[] {
      buffer += chunk;
      return [];
    },
    flush(): ToolCallStreamEvent[] {
      const decided = decideToolCallText(buffer, toolNames);
      sawToolCall = decided.sawToolCall;
      buffer = '';
      return decided.events;
    },
    sawToolCall(): boolean {
      return sawToolCall;
    },
  };
}
