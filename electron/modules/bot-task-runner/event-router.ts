import { watch, type WatchEventType } from 'node:fs';
import { isAbsolute, relative, resolve, sep, win32 } from 'node:path';
import { BOT_BACKEND_MODES } from '../bot-task-ledger/types';
import type {
  BotTaskLedgerChange,
  BotTaskLedgerListener,
  CreateBotTaskInput,
} from '../bot-task-ledger/types';

interface BotTaskEventRuleBase {
  id: string;
  triggerKey: string;
  task: CreateBotTaskInput;
  isolatedWorktree?: boolean;
}

export interface BotTaskFileChangeRule extends BotTaskEventRuleBase {
  type: 'file_change';
  workspaceDir: string;
  /** Receives a normalized workspace-relative path using forward slashes. */
  match?: (relativePath: string) => boolean;
  debounceMs?: number;
}

export interface BotTaskIntervalRule extends BotTaskEventRuleBase {
  type: 'cron_interval';
  intervalMs: number;
}

export type BotTaskCompletedRule = BotTaskEventRuleBase & {
  type: 'task_completed';
  maxChainDepth?: number;
} & (
    | { sourceBotId: string; sourceTriggerKey?: string }
    | { sourceBotId?: string; sourceTriggerKey: string }
  );

export type BotTaskEventRule = BotTaskFileChangeRule | BotTaskIntervalRule | BotTaskCompletedRule;
export type BotTaskFileWatchListener = (
  eventType: WatchEventType,
  filename: string | Buffer | null
) => void;
export interface BotTaskFileWatcher {
  close(): void;
  on?(event: 'error', listener: (error: Error) => void): unknown;
}
export type BotTaskFileWatcherFactory = (
  workspaceDir: string,
  options: { recursive: true },
  listener: BotTaskFileWatchListener
) => BotTaskFileWatcher;
export interface BotTaskEventRunner {
  submitAndRun(input: CreateBotTaskInput): Promise<unknown>;
}
export interface BotTaskEventLedger {
  subscribe(listener: BotTaskLedgerListener): () => void;
}
export interface BotTaskEventRouterOptions {
  debounceMs?: number;
  watcherFactory?: BotTaskFileWatcherFactory;
  onError?: (error: unknown, rule?: BotTaskEventRule) => void;
}

export type BotTaskTriggerMetadata = {
  triggerKey: string;
  isolatedWorktree?: boolean;
} & (
  | { triggerType: 'file_change'; changedFiles: string[] }
  | { triggerType: 'cron_interval' }
  | { triggerType: 'task_completed'; parentTaskId: string; chainDepth: number }
);

interface RegisteredRule {
  rule: BotTaskEventRule;
  changedFiles: Set<string>;
  watcher?: BotTaskFileWatcher;
  interval?: ReturnType<typeof setInterval>;
  debounce?: ReturnType<typeof setTimeout>;
}

const DEFAULT_DEBOUNCE_MS = 1_500;
const DEFAULT_MAX_CHAIN_DEPTH = 3;
const MAX_TIMER_MS = 2_147_483_647;
const IGNORED_DIRECTORIES = new Set(['.git', 'node_modules', 'out', 'dist']);
const defaultWatcherFactory: BotTaskFileWatcherFactory = (workspaceDir, options, listener) =>
  watch(workspaceDir, options, listener);

/** Converts external events to ordinary runner tickets; the runner owns execution and deduplication. */
export class BotTaskEventRouter {
  private readonly rules = new Map<string, RegisteredRule>();
  private readonly watcherFactory: BotTaskFileWatcherFactory;
  private readonly debounceMs: number;
  private readonly onError: NonNullable<BotTaskEventRouterOptions['onError']>;
  private unsubscribe?: () => void;
  private running = false;
  private generation = 0;

  constructor(
    private readonly runner: BotTaskEventRunner,
    private readonly ledger: BotTaskEventLedger,
    options: BotTaskEventRouterOptions = {}
  ) {
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    requireTimer(this.debounceMs, 'debounceMs', true);
    this.watcherFactory = options.watcherFactory ?? defaultWatcherFactory;
    this.onError = options.onError ?? ((error) => console.error('[BotTaskEventRouter]', error));
  }

  /** A replacement becomes visible only after its resources have been acquired successfully. */
  registerRule(rule: BotTaskEventRule): void {
    validateRule(rule);
    const snapshot = {
      ...rule,
      task: copyTask(rule.task),
      ...(rule.type === 'file_change' ? { workspaceDir: resolve(rule.workspaceDir) } : {}),
    } as BotTaskEventRule;
    const registered: RegisteredRule = { rule: snapshot, changedFiles: new Set() };
    if (this.running) {
      try {
        this.activate(registered, this.generation);
      } catch (error) {
        this.deactivate(registered);
        throw error;
      }
    }
    const previous = this.rules.get(rule.id);
    this.rules.set(rule.id, registered);
    if (previous) this.deactivate(previous);
  }

  unregisterRule(ruleId: string): void {
    const registered = this.rules.get(ruleId);
    if (!registered) return;
    this.rules.delete(ruleId);
    this.deactivate(registered);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const generation = ++this.generation;
    try {
      this.unsubscribe = this.ledger.subscribe((change) => {
        if (!this.running || generation !== this.generation) return;
        try {
          this.onLedgerChange(change, generation);
        } catch (error) {
          this.report(error);
        }
      });
      for (const registered of this.rules.values()) this.activate(registered, generation);
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  /** Stops future triggers, retaining rules for restart. Already submitted tasks remain runner-owned. */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    ++this.generation;
    for (const registered of this.rules.values()) this.deactivate(registered);
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = undefined;
    try {
      unsubscribe?.();
    } catch (error) {
      this.report(error);
    }
  }

  private activate(registered: RegisteredRule, generation: number): void {
    const rule = registered.rule;
    if (rule.type === 'cron_interval') {
      registered.interval = setInterval(() => {
        if (!this.isActive(registered, generation)) return;
        this.submit(registered, { triggerType: rule.type, triggerKey: rule.triggerKey });
      }, rule.intervalMs);
      registered.interval.unref?.();
    } else if (rule.type === 'file_change') {
      registered.watcher = this.watcherFactory(
        rule.workspaceDir,
        { recursive: true },
        (_eventType, filename) => {
          if (!this.isActive(registered, generation)) return;
          try {
            const path = normalizeChangedPath(rule.workspaceDir, filename);
            if (!path || (rule.match && !rule.match(path))) return;
            // A matcher may stop the router or replace/unregister its own rule.
            if (!this.isActive(registered, generation)) return;
            registered.changedFiles.add(path);
            if (registered.debounce !== undefined) clearTimeout(registered.debounce);
            registered.debounce = setTimeout(() => {
              if (!this.isActive(registered, generation)) return;
              registered.debounce = undefined;
              const changedFiles = [...registered.changedFiles].sort();
              registered.changedFiles.clear();
              this.submit(registered, {
                triggerType: rule.type,
                triggerKey: rule.triggerKey,
                changedFiles,
              });
            }, rule.debounceMs ?? this.debounceMs);
            registered.debounce.unref?.();
          } catch (error) {
            this.report(error, rule);
          }
        }
      );
      registered.watcher.on?.('error', (error) => {
        if (this.isActive(registered, generation)) this.report(error, rule);
      });
    }
  }

  private deactivate(registered: RegisteredRule): void {
    if (registered.interval !== undefined) clearInterval(registered.interval);
    if (registered.debounce !== undefined) clearTimeout(registered.debounce);
    registered.interval = undefined;
    registered.debounce = undefined;
    registered.changedFiles.clear();
    const watcher = registered.watcher;
    registered.watcher = undefined;
    try {
      watcher?.close();
    } catch (error) {
      this.report(error, registered.rule);
    }
  }

  private onLedgerChange({ event, task }: BotTaskLedgerChange, generation: number): void {
    // recordDelivery emits both a completed transition and delivered; using only delivered avoids two chains.
    if (event.type !== 'task.delivered') return;
    const sourceDepth = task.metadata?.chainDepth;
    if (
      sourceDepth !== undefined &&
      (!Number.isSafeInteger(sourceDepth) || (sourceDepth as number) < 0)
    )
      return;
    const chainDepth = (sourceDepth === undefined ? 0 : (sourceDepth as number)) + 1;
    for (const registered of [...this.rules.values()]) {
      const rule = registered.rule;
      if (!this.isActive(registered, generation) || rule.type !== 'task_completed') continue;
      if (rule.sourceBotId !== undefined && rule.sourceBotId !== task.botId) continue;
      if (
        rule.sourceTriggerKey !== undefined &&
        rule.sourceTriggerKey !== task.metadata?.triggerKey
      )
        continue;
      if (chainDepth > (rule.maxChainDepth ?? DEFAULT_MAX_CHAIN_DEPTH)) continue;
      this.submit(registered, {
        triggerType: rule.type,
        triggerKey: rule.triggerKey,
        parentTaskId: task.id,
        chainDepth,
      });
    }
  }

  private isActive(registered: RegisteredRule, generation: number): boolean {
    return (
      this.running &&
      this.generation === generation &&
      this.rules.get(registered.rule.id) === registered
    );
  }

  private submit(registered: RegisteredRule, trigger: BotTaskTriggerMetadata): void {
    const rule = registered.rule;
    const task = copyTask(rule.task);
    const metadata = { ...task.metadata };
    // These values describe the new event, never a stale lineage carried by a task template.
    for (const key of [
      'triggerType',
      'triggerKey',
      'parentTaskId',
      'chainDepth',
      'isolatedWorktree',
      'changedFiles',
    ])
      delete metadata[key];
    const isolated = rule.isolatedWorktree === true || task.backend === 'worktree';
    const input: CreateBotTaskInput = {
      ...task,
      ...(isolated ? { backend: 'worktree' } : {}),
      metadata: { ...metadata, ...trigger, ...(isolated ? { isolatedWorktree: true } : {}) },
    };
    try {
      void Promise.resolve(this.runner.submitAndRun(input)).catch((error) =>
        this.report(error, rule)
      );
    } catch (error) {
      this.report(error, rule);
    }
  }

  private report(error: unknown, rule?: BotTaskEventRule): void {
    try {
      this.onError(error, rule);
    } catch {
      // A consumer's logger must not escape a watcher, timer or ledger listener.
    }
  }
}

function copyTask(task: CreateBotTaskInput): CreateBotTaskInput {
  return {
    ...task,
    ...(task.budget ? { budget: { ...task.budget } } : {}),
    ...(task.metadata ? { metadata: { ...task.metadata } } : {}),
  };
}

function requireText(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`${name} must be non-empty text.`);
}

function requireTimer(value: number, name: string, allowZero = false): void {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1) || value > MAX_TIMER_MS) {
    throw new Error(`${name} must be an integer between ${allowZero ? 0 : 1} and ${MAX_TIMER_MS}.`);
  }
}

function validateRule(rule: BotTaskEventRule): void {
  requireText(rule?.id, 'id');
  requireText(rule.triggerKey, 'triggerKey');
  requireText(rule.task?.botId, 'task.botId');
  requireText(rule.task.prompt, 'task.prompt');
  if (!BOT_BACKEND_MODES.includes(rule.task.backend)) throw new Error('Unknown task backend.');
  if (rule.isolatedWorktree === true || rule.task.backend === 'worktree') {
    requireText(rule.task.cwd, 'An isolated worktree task requires an explicit task.cwd');
  }
  switch (rule.type) {
    case 'file_change':
      requireText(rule.workspaceDir, 'workspaceDir');
      if (!isAbsolute(rule.workspaceDir)) throw new Error('workspaceDir must be an absolute path.');
      if (rule.debounceMs !== undefined) requireTimer(rule.debounceMs, 'debounceMs', true);
      if (rule.match !== undefined && typeof rule.match !== 'function')
        throw new Error('match must be a function.');
      break;
    case 'cron_interval':
      requireTimer(rule.intervalMs, 'intervalMs');
      break;
    case 'task_completed':
      if (rule.sourceBotId !== undefined) requireText(rule.sourceBotId, 'sourceBotId');
      if (rule.sourceTriggerKey !== undefined)
        requireText(rule.sourceTriggerKey, 'sourceTriggerKey');
      if (rule.sourceBotId === undefined && rule.sourceTriggerKey === undefined) {
        throw new Error('A task_completed rule requires sourceBotId or sourceTriggerKey.');
      }
      if (
        rule.maxChainDepth !== undefined &&
        (!Number.isSafeInteger(rule.maxChainDepth) || rule.maxChainDepth < 0)
      ) {
        throw new Error('maxChainDepth must be a non-negative safe integer.');
      }
      break;
    default:
      throw new Error('Unknown trigger type.');
  }
}

function normalizeChangedPath(
  workspaceDir: string,
  filename: string | Buffer | null
): string | undefined {
  if (filename === null) return;
  const path = filename.toString().replace(/\\/g, '/');
  if (!path || path.includes('\0') || (win32.isAbsolute(path) && !isAbsolute(path))) return;
  const normalized = relative(workspaceDir, resolve(workspaceDir, path)).split(sep).join('/');
  if (!normalized || normalized === '..' || normalized.startsWith('../') || isAbsolute(normalized))
    return;
  if (normalized.split('/').some((component) => IGNORED_DIRECTORIES.has(component))) return;
  return normalized;
}
