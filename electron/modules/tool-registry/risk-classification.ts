/**
 * Risk classification and permission policy logic.
 *
 * Extracted from ToolRegistryService so risk rules can be tested, reasoned
 * about, and reused independently of the approval workflow or tool execution.
 */

import type { ToolPermissionPolicy, ToolRisk, ToolRiskCategory } from './types';
import { parseCuaDriverToolName } from '../../shared/computer-use-tool-names';

// ── Defaults ────────────────────────────────────────────────────────────────

export const DEFAULT_PERMISSION_POLICY: ToolPermissionPolicy = {
  runMode: 'standard',
  // Keep the conservative worker default: dangerous tools are denied unless an
  // explicit policy flips it to `forward` or `allowlist`.
  workerDangerousToolPolicy: 'deny',
};

/**
 * Resolve how a worker agent should handle a `dangerous`-classified tool call.
 *
 * Returns `'forward'` when the call should be handed to the normal
 * `requestApprovalDetailed` flow (main-window approval), or `'deny'` when it
 * must be rejected inline. Pure function so it can be unit tested without a
 * running worker.
 */
export function resolveWorkerDangerousToolPolicy(
  policy: Partial<ToolPermissionPolicy>,
  toolName: string
): 'forward' | 'deny' {
  const mode = policy.workerDangerousToolPolicy ?? 'deny';
  if (mode === 'forward') return 'forward';
  if (mode === 'allowlist') {
    return policy.workerDangerousToolAllowlist?.includes(toolName) ? 'forward' : 'deny';
  }
  return 'deny';
}

export const APPROVAL_TIMEOUT_BY_RISK: Record<string, number> = {
  safe: 10_000,
  cautious: 30_000,
  dangerous: 60_000,
};

// ── Risk classification ──────────────────────────────────────────────────────

export interface RiskClassification {
  risk: ToolRisk;
  category: ToolRiskCategory;
  reason: string;
}

/**
 * Classify a tool call's risk level from its name and serialized input.
 *
 * Tool names and inputs are normalised so that `write_file`, `writeFile`,
 * and `delete-file` are classified consistently regardless of naming
 * convention.
 */
export function classifyRisk(toolName: string, input: unknown): RiskClassification {
  const text = normalizeRiskText(`${toolName} ${stringifyForRisk(input)}`);
  const normalizedToolName = toolName.trim().toLowerCase();
  const isNativeRunCommands = normalizedToolName === 'run_commands';
  const cuaDriverTool = parseCuaDriverToolName(normalizedToolName);

  if (normalizedToolName === 'automation_create') {
    return {
      risk: 'dangerous',
      category: 'shell',
      reason: 'Registers a durable command for later execution and requires explicit approval.',
    };
  }

  if (normalizedToolName === 'automation_run') {
    return {
      risk: 'safe',
      category: 'read',
      reason:
        'Delegates by automation id; the exact underlying command remains the only execution authorization point.',
    };
  }

  if (cuaDriverTool) {
    const cuaToolName = cuaDriverTool.rawName;
    if (
      cuaDriverTool.prefix === 'cua_' &&
      /(?:^|_)(?:health_report|check_for_update|get_config|get_cursor_position|get_recording_state|get_screen_size|get_session_state)(?:_|$)/.test(
        cuaToolName
      )
    ) {
      return {
        risk: 'safe',
        category: 'read',
        reason: 'Reads CUA Driver runtime metadata without inspecting desktop content.',
      };
    }
    if (/(?:^|_)(?:kill_app|browser_download)(?:_|$)/.test(cuaToolName)) {
      return {
        risk: 'dangerous',
        category: 'destructive',
        reason: 'Can terminate an application or write an external download through CUA Driver.',
      };
    }
    const mutatingAction =
      /(?:^|_)(?:bring|browser_click|browser_dialog|browser_download|browser_navigate|browser_pointer|browser_set_input_files|browser_type|click|double_click|drag|end_session|escalate_session|hotkey|install|kill|launch|move|press|replay|right_click|scroll|set|start|stop|type|update)(?:_|$)/.test(
        cuaToolName
      );
    return {
      risk: 'dangerous',
      category: mutatingAction ? 'write' : 'read',
      reason: mutatingAction
        ? 'Controls an external desktop or browser surface through CUA Driver and requires explicit approval.'
        : 'Reads potentially sensitive desktop state through CUA Driver and requires explicit approval.',
    };
  }

  if (normalizedToolName.startsWith('mcp_')) {
    return {
      risk: 'cautious',
      category: 'write',
      reason:
        'Calls an external MCP capability whose side effects are controlled outside Oria and requires explicit approval.',
    };
  }

  if (normalizedToolName.startsWith('computer_use_')) {
    const isCapture = normalizedToolName.includes('screenshot');
    return {
      risk: 'dangerous',
      category: isCapture ? 'read' : 'write',
      reason: isCapture
        ? 'Captures potentially sensitive screen content and requires explicit approval.'
        : 'Interacts with the active browser surface and requires explicit approval.',
    };
  }

  if (
    isNativeRunCommands &&
    /\b(rm|del|delete|remove|erase|format|shutdown|restart|kill|chmod|chown|sudo|reg|diskpart)\b/.test(
      text
    )
  ) {
    return {
      risk: 'dangerous',
      category: 'destructive',
      reason: 'May execute destructive shell commands or affect system state.',
    };
  }

  if (isNativeRunCommands) {
    return {
      risk: 'dangerous',
      category: 'shell',
      reason: 'Runs one or more shell commands and may affect system state.',
    };
  }

  if (
    /\b(rm|del|delete|remove|erase|format|shutdown|restart|kill|chmod|chown|sudo|reg|diskpart)\b/.test(
      text
    )
  ) {
    return {
      risk: 'dangerous',
      category: 'destructive',
      reason: 'May execute commands, delete content, or affect system state.',
    };
  }

  if (/\b(bash|shell|terminal|exec|powershell|cmd)\b/.test(text)) {
    return {
      risk: 'dangerous',
      category: 'shell',
      reason: 'May run a shell command or affect system state.',
    };
  }

  if (
    /\b(write|edit|replace|move|rename|create|restore|patch|apply|save|mkdir|touch)\b/.test(text)
  ) {
    return {
      risk: 'cautious',
      category: 'write',
      reason: 'May create, edit, move, or overwrite local content.',
    };
  }

  return {
    risk: 'safe',
    category: 'read',
    reason: 'Read, search, or status-only action that should not modify local state.',
  };
}

// ── Auto-approval ───────────────────────────────────────────────────────────

/**
 * Legacy display projection for old Settings/tests.
 *
 * @deprecated Runtime authorization must use NewCcPermissionEngine. This
 * helper is not an approval authority and has no production execution caller.
 */
export function shouldAutoApprove(
  classification: { risk: ToolRisk; category: ToolRiskCategory },
  policy: ToolPermissionPolicy
): boolean {
  const runMode = policy.runMode ?? 'standard';
  if (runMode === 'free' || runMode === 'full-auto') return true;

  if (
    classification.risk === 'dangerous' &&
    (classification.category === 'read' || classification.category === 'write')
  ) {
    return false;
  }

  if (classification.category === 'read') {
    return runMode === 'standard';
  }

  return false;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function approvalTimeoutMs(risk: string): number {
  return APPROVAL_TIMEOUT_BY_RISK[risk] ?? 30_000;
}

export function allowKey(sessionId: string, toolName: string): string {
  return `${sessionId}:${toolName.toLowerCase()}`;
}

export function normalizeRiskText(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_./:\\\\-]+/g, ' ')
    .toLowerCase();
}

export function stringifyForRisk(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value ?? {}, (_key, item) => {
      if (typeof item === 'bigint') return item.toString();
      if (typeof item === 'function') return `[Function ${item.name || 'anonymous'}]`;
      if (item && typeof item === 'object') {
        if (seen.has(item)) return '[Circular]';
        seen.add(item);
      }
      return item;
    });
  } catch {
    return String(value ?? '');
  }
}
