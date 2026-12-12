/**
 * Pure utility helpers used by AgentBridgeService.
 * All functions are stateless and side-effect-free (except `delay`).
 */

import type { AgentRunEventPayload, AgentTurnItemTarget } from './types';

// ── JSON / value helpers ────────────────────────────────────────────────────

export function toRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function safeParseJson(value: string): unknown {
  try {
    return JSON.parse(value);
    // Malformed JSON returns undefined so callers can apply their fallback.
  } catch {
    return undefined;
  }
}

export function stringifyCompact(value: unknown, maxLength = 1200): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.slice(0, maxLength);
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(
      value,
      (_key, nested) => {
        if (typeof nested !== 'object' || nested === null) return nested;
        if (seen.has(nested)) return '[Circular]';
        seen.add(nested);
        return nested;
      },
      2
    ).slice(0, maxLength);
  } catch {
    if (value && typeof value === 'object') {
      return `[Unserializable object: ${Object.keys(value).join(', ')}]`.slice(0, maxLength);
    }
    return String(value).slice(0, maxLength);
  }
}

// ── String / math helpers ───────────────────────────────────────────────────

export function commonPrefixLength(left: string, right: string): number {
  const length = Math.min(left.length, right.length);
  let index = 0;
  while (index < length && left[index] === right[index]) {
    index += 1;
  }
  return index;
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function finalStreamStepSize(remaining: number): number {
  if (remaining > 1800) return 8;
  if (remaining > 900) return 5;
  if (remaining > 320) return 3;
  return 1;
}

// ── Tool name / turn-item helpers ────────────────────────────────────────────

export function isCommandToolName(toolName: string): boolean {
  return /bash|shell|terminal|command|exec|run|powershell|cmd/i.test(toolName);
}

export function inferTurnItemTargets(
  input: Record<string, unknown> | undefined
): AgentTurnItemTarget[] {
  if (!input) return [];
  const targetKeys: Array<[string, AgentTurnItemTarget['type']]> = [
    ['url', 'url'],
    ['href', 'url'],
    ['filePath', 'file'],
    ['relativePath', 'file'],
    ['path', 'file'],
    ['rootPath', 'file'],
    ['command', 'terminal'],
    ['cwd', 'terminal'],
    ['query', 'text'],
    ['pattern', 'text'],
  ];

  const targets: AgentTurnItemTarget[] = [];
  for (const [key, type] of targetKeys) {
    const value = input[key];
    if (typeof value !== 'string' || !value.trim()) continue;
    targets.push({
      type,
      value: value.trim(),
      title: key === 'command' ? value.trim() : undefined,
    });
    if (targets.length >= 3) break;
  }
  return targets;
}

export function toolTurnItem(
  stepId: string,
  toolName: string,
  phase: NonNullable<AgentRunEventPayload['turnItem']>['phase'],
  status: NonNullable<AgentRunEventPayload['turnItem']>['status'],
  input?: Record<string, unknown>,
  output?: string
): NonNullable<AgentRunEventPayload['turnItem']> {
  const isCommand = isCommandToolName(toolName);
  const type = isCommand ? 'command' : 'tool';
  return {
    itemId: `${type}:${stepId}`,
    type,
    phase,
    status,
    title: toolName,
    summary: output,
    output,
    targets: inferTurnItemTargets(input),
  };
}

export function isWorkspaceContractViolationMessage(message: string | undefined): boolean {
  return typeof message === 'string' && message.startsWith('Workspace contract violation:');
}

export function workspaceContractViolationRunEvent(options: {
  runId: string;
  stepId: string;
  order: number;
  toolName: string;
  input?: Record<string, unknown>;
  message: string;
}): AgentRunEventPayload {
  return {
    eventType: 'run:step:error',
    runId: options.runId,
    stepId: options.stepId,
    order: options.order,
    kind: 'guardrail',
    title: `Workspace boundary blocked ${options.toolName}`,
    detail: options.message,
    summary: options.message,
    input: options.input,
    result: options.message,
    error: options.message,
    status: 'error',
    toolUseId: options.stepId,
    toolName: options.toolName,
    turnItem: {
      ...toolTurnItem(
        options.stepId,
        options.toolName,
        'error',
        'error',
        options.input,
        options.message
      ),
      risk: 'blocked',
    },
  };
}
