/**
 * Hook loading + execution. Reads `.newcc/hooks.json` from the workspace and runs the
 * matching hooks via the command executor at lifecycle points.
 *
 * OPT-IN: nothing runs unless `NEW_CC_HOOKS_ENABLED=1` — hooks execute arbitrary
 * project-supplied commands, so opening a repo must never grant code execution.
 */

import { readFile } from 'fs/promises';
import path from 'path';
import { parseHookConfig, matchHooks } from './config';
import type { HookConfig, HookContext, HookDefinition, HookEvent, HookOutcome } from './types';

const HOOKS_FILE = path.join('.newcc', 'hooks.json');
const MAX_PAYLOAD = 4000;
const DEFAULT_TIMEOUT_MS = 30_000;

export function hooksEnabled(): boolean {
  return process.env.NEW_CC_HOOKS_ENABLED === '1';
}

const configCache = new Map<string, HookConfig>();

/** Load + cache the project's hook config. Missing/invalid file → empty config. */
export async function loadProjectHooks(rootPath: string): Promise<HookConfig> {
  const cached = configCache.get(rootPath);
  if (cached) return cached;
  let config: HookConfig = {};
  try {
    const raw = await readFile(path.join(rootPath, HOOKS_FILE), 'utf8');
    config = parseHookConfig(JSON.parse(raw));
  } catch {
    config = {};
  }
  configCache.set(rootPath, config);
  return config;
}

export function clearHookCache(): void {
  configCache.clear();
}

/** Environment a hook command receives — the tool/prompt context. Pure. */
export function buildHookEnv(context: HookContext): Record<string, string> {
  const env: Record<string, string> = { NEWCC_HOOK_EVENT: context.event };
  if (context.toolName) env.NEWCC_TOOL_NAME = context.toolName;
  if (context.payload) env.NEWCC_PAYLOAD = context.payload.slice(0, MAX_PAYLOAD);
  return env;
}

/** Stringify tool input / message for the hook env, extracting a file path if present. */
export function buildPayload(input: unknown): { payload: string; filePath?: string } {
  let payload = '';
  try {
    payload = typeof input === 'string' ? input : JSON.stringify(input ?? {});
  } catch {
    payload = String(input);
  }
  let filePath: string | undefined;
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    const candidate = record.path ?? record.file_path ?? record.filePath;
    if (typeof candidate === 'string') filePath = candidate;
  }
  return { payload, filePath };
}

export type HookCommandRunner = (
  command: string,
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number
) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>;

/**
 * Run a set of matched hooks (injectable runner for testability). For PreToolUse a
 * non-zero exit marks the outcome `blocked` and stops further hooks.
 */
export async function runHooksWith(
  hooks: readonly HookDefinition[],
  context: HookContext,
  runCommand: HookCommandRunner
): Promise<HookOutcome[]> {
  const outcomes: HookOutcome[] = [];
  const baseEnv = buildHookEnv(context);
  const isPre = context.event === 'PreToolUse';
  for (const hook of hooks) {
    const env = { ...baseEnv };
    if (context.filePath) env.NEWCC_TOOL_FILE = context.filePath;
    const timeoutMs = Math.min(hook.timeoutMs ?? DEFAULT_TIMEOUT_MS, 120_000);
    let result: { exitCode: number | null; stdout: string; stderr: string };
    try {
      result = await runCommand(hook.command, context.cwd, env, timeoutMs);
    } catch (error) {
      result = {
        exitCode: 1,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
      };
    }
    const exitCode = result.exitCode ?? 1;
    const blocked = isPre && exitCode !== 0;
    outcomes.push({
      command: hook.command,
      exitCode,
      blocked,
      output: (result.stderr || result.stdout || '').slice(0, 1000),
    });
    if (blocked) break; // a PreToolUse block short-circuits the rest
  }
  return outcomes;
}

// ── Lifecycle entry points (use the real command executor) ────────────────────

async function defaultRunner(
  command: string,
  cwd: string,
  env: Record<string, string>
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const { commandExecutorService } = await import('../command-executor');
  const exec = await commandExecutorService.executeCommand(command, cwd, env);
  return { exitCode: exec.exitCode, stdout: exec.stdout, stderr: exec.stderr };
}

async function runEvent(
  rootPath: string,
  event: HookEvent,
  toolName: string | undefined,
  input: unknown
): Promise<HookOutcome[]> {
  if (!hooksEnabled() || !rootPath) return [];
  const config = await loadProjectHooks(rootPath);
  const hooks = matchHooks(config, event, toolName);
  if (hooks.length === 0) return [];
  const { payload, filePath } = buildPayload(input);
  const context: HookContext = { event, toolName, payload, cwd: rootPath, filePath };
  return runHooksWith(hooks, context, defaultRunner);
}

/** PreToolUse: returns whether the tool is blocked + the blocking reason. */
export async function runPreToolUse(
  rootPath: string,
  toolName: string,
  input: unknown
): Promise<{ blocked: boolean; reason?: string }> {
  const outcomes = await runEvent(rootPath, 'PreToolUse', toolName, input);
  const blocker = outcomes.find((o) => o.blocked);
  return blocker
    ? { blocked: true, reason: blocker.output || `Blocked by hook: ${blocker.command}` }
    : { blocked: false };
}

/** PostToolUse: fire-and-report; never blocks the run. */
export async function runPostToolUse(
  rootPath: string,
  toolName: string,
  input: unknown
): Promise<void> {
  await runEvent(rootPath, 'PostToolUse', toolName, input).catch(() => undefined);
}

export async function runUserPromptSubmit(rootPath: string, message: string): Promise<void> {
  await runEvent(rootPath, 'UserPromptSubmit', undefined, message).catch(() => undefined);
}
