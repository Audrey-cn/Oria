/**
 * Lifecycle hooks (gap vs Reasonix / Claude Code hooks). A project can run its own
 * shell commands at agent lifecycle points — e.g. format/lint after an edit, audit
 * or BLOCK a tool before it runs. Config lives in the workspace at `.newcc/hooks.json`.
 *
 * SECURITY: hooks execute arbitrary commands from a project file, so the system is
 * OPT-IN (off unless `NEW_CC_HOOKS_ENABLED=1`) — a malicious repo must not get code
 * execution just by being opened.
 */

export type HookEvent = 'PreToolUse' | 'PostToolUse' | 'UserPromptSubmit';

export const HOOK_EVENTS: HookEvent[] = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit'];

export interface HookDefinition {
  /**
   * Regex (string) matched against the tool name for tool events. Absent/empty =
   * matches every tool. Ignored for non-tool events (UserPromptSubmit).
   */
  matcher?: string;
  /** Shell command to run. */
  command: string;
  /** Per-hook timeout (ms); the runner clamps to a sane bound. */
  timeoutMs?: number;
}

export type HookConfig = Partial<Record<HookEvent, HookDefinition[]>>;

export interface HookContext {
  event: HookEvent;
  toolName?: string;
  /** JSON-stringified tool input / user message, exposed to the command via env. */
  payload?: string;
  /** Target file path extracted from an edit tool's input (→ `NEWCC_TOOL_FILE`). */
  filePath?: string;
  cwd: string;
}

export interface HookOutcome {
  command: string;
  exitCode: number;
  /** PreToolUse: a non-zero exit blocks the tool; this carries the reason. */
  blocked: boolean;
  output: string;
}
