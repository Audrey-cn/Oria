import type { AgentTool, AgentToolContext } from '@oria/agent-core';
import { resolve } from 'node:path';
import { readWorkspaceMemoryFile, tokenize } from '../memory';

type AutomationSchedule = 'manual' | 'interval' | 'cron' | 'rrule';
type AutomationRecoveryPolicy = 'needs-review' | 'retry-safe';

export interface AutomationCreateRequest {
  name: string;
  description?: string;
  command: string;
  agentPrompt?: string;
  enabled?: boolean;
  schedule?: AutomationSchedule;
  intervalMinutes?: number;
  cronExpression?: string;
  rrule?: string;
  recoveryPolicy?: AutomationRecoveryPolicy;
}

export interface AutomationSummary {
  id: string;
  name: string;
  schedule: AutomationSchedule;
  enabled: boolean;
  status: string;
  intervalMinutes?: number;
  cronExpression?: string;
  rrule?: string;
  nextRunAt?: string;
  lastRunAt?: string;
  lastOutput?: string;
  lastError?: string;
  runHistory?: AutomationRunSummary[];
}

export interface AutomationRunSummary {
  id: string;
  attempt: number;
  source: 'manual' | 'schedule' | 'event' | 'recovery';
  status: string;
  startedAt: string;
  finishedAt?: string;
}

export interface AutomationPort {
  add(request: AutomationCreateRequest): Promise<AutomationSummary>;
  list(): Promise<{ automations: AutomationSummary[] }>;
  run(
    id: string,
    source: 'manual',
    context: { sessionId: string; workspaceRoot: string }
  ): Promise<AutomationSummary>;
}

interface CheckpointSummary {
  id: string;
  name: string;
  createdAt: number;
  fileCount: number;
  files: string[];
}

interface CheckpointRestoreSummary {
  restored: string[];
  failed: string[];
  addedSince: string[];
  deleted: string[];
}

interface CheckpointPort {
  create(rootPath: string, name: string): Promise<CheckpointSummary>;
  list(rootPath: string): Promise<CheckpointSummary[]>;
  restore(
    rootPath: string,
    id: string,
    options: { deleteAdded: false }
  ): Promise<CheckpointRestoreSummary>;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required.`);
  return value.trim();
}

function inputRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Tool input must be an object.');
  }
  return value as Record<string, unknown>;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function workspaceFrom(context: AgentToolContext): string {
  if (typeof context.cwd !== 'string' || !context.cwd.trim()) {
    throw new Error('A project workspace is required for checkpoint operations.');
  }
  return context.cwd;
}

function projectAutomation(item: AutomationSummary): AutomationSummary {
  return {
    id: item.id,
    name: item.name,
    schedule: item.schedule,
    enabled: item.enabled,
    status: item.status,
    ...(item.intervalMinutes !== undefined ? { intervalMinutes: item.intervalMinutes } : {}),
    ...(item.cronExpression ? { cronExpression: item.cronExpression } : {}),
    ...(item.rrule ? { rrule: item.rrule } : {}),
    ...(item.nextRunAt ? { nextRunAt: item.nextRunAt } : {}),
  };
}

function projectAutomationRun(item: AutomationSummary): Record<string, unknown> {
  const latest = item.runHistory?.at(-1);
  return {
    ...projectAutomation(item),
    ...(item.lastRunAt ? { lastRunAt: item.lastRunAt } : {}),
    ...(item.lastOutput ? { lastOutput: item.lastOutput.slice(0, 6_000) } : {}),
    ...(item.lastError ? { lastError: item.lastError.slice(0, 3_000) } : {}),
    ...(latest
      ? {
          latestRun: {
            id: latest.id,
            attempt: latest.attempt,
            source: latest.source,
            status: latest.status,
            startedAt: latest.startedAt,
            ...(latest.finishedAt ? { finishedAt: latest.finishedAt } : {}),
          },
        }
      : {}),
  };
}

function automationExecutionContext(context: AgentToolContext): {
  sessionId: string;
  workspaceRoot: string;
} {
  const workspaceRoot = workspaceFrom(context);
  if (typeof context.sessionId !== 'string' || !context.sessionId.trim()) {
    throw new Error('An active session is required for manual automation execution.');
  }
  return { sessionId: context.sessionId, workspaceRoot };
}

export function buildAutomationTools(port: AutomationPort): AgentTool[] {
  return [
    {
      name: 'automation_create',
      description:
        'Create one durable Oria automation. Registration is persisted before any scheduled execution. Requires normal tool approval.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          command: { type: 'string' },
          agentPrompt: { type: 'string' },
          schedule: { type: 'string', enum: ['manual', 'interval', 'cron', 'rrule'] },
          intervalMinutes: { type: 'number', minimum: 1 },
          cronExpression: { type: 'string' },
          rrule: { type: 'string' },
          enabled: { type: 'boolean' },
          recoveryPolicy: { type: 'string', enum: ['needs-review', 'retry-safe'] },
        },
        required: ['name', 'command', 'schedule'],
        additionalProperties: false,
      },
      execute: async (input) => {
        const values = inputRecord(input);
        const name = requiredText(values.name, 'Automation name');
        const command = requiredText(values.command, 'Automation command');
        const schedule = requiredText(values.schedule, 'Automation schedule') as AutomationSchedule;
        if (!['manual', 'interval', 'cron', 'rrule'].includes(schedule)) {
          throw new Error('Automation schedule must be manual, interval, cron, or rrule.');
        }
        const intervalMinutes =
          typeof values.intervalMinutes === 'number' && Number.isFinite(values.intervalMinutes)
            ? values.intervalMinutes
            : undefined;
        const cronExpression = optionalText(values.cronExpression);
        const rrule = optionalText(values.rrule);
        if (schedule === 'interval' && (!intervalMinutes || intervalMinutes < 1)) {
          throw new Error('intervalMinutes is required for an interval automation.');
        }
        if (schedule === 'cron' && !cronExpression) {
          throw new Error('cronExpression is required for a cron automation.');
        }
        if (schedule === 'rrule' && !rrule) {
          throw new Error('rrule is required for an RRULE automation.');
        }
        const recoveryPolicy =
          values.recoveryPolicy === 'retry-safe' ? 'retry-safe' : 'needs-review';
        const created = await port.add({
          name,
          description: optionalText(values.description),
          command,
          agentPrompt: optionalText(values.agentPrompt),
          enabled: typeof values.enabled === 'boolean' ? values.enabled : true,
          schedule,
          intervalMinutes,
          cronExpression,
          rrule,
          recoveryPolicy,
        });
        return projectAutomation(created);
      },
    },
    {
      name: 'automation_list',
      description:
        'List durable Oria automation registration state without returning command bodies or run output.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const registry = await port.list();
        return { automations: registry.automations.map(projectAutomation) };
      },
    },
    {
      name: 'automation_run',
      description:
        'Run one existing automation now in the active authorized project session and return its observed completion status and bounded output.',
      inputSchema: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Automation id from automation_create or automation_list.',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
      execute: async (input, context) => {
        const values = inputRecord(input);
        const completed = await port.run(
          requiredText(values.id, 'Automation id'),
          'manual',
          automationExecutionContext(context)
        );
        return projectAutomationRun(completed);
      },
    },
  ];
}

export interface MemorySearchToolOptions {
  workspaceRoot: string;
}

/** Read-only, evidence-bearing lookup over one closure-bound project's approved memory file. */
export function buildMemorySearchTool(options: MemorySearchToolOptions): AgentTool {
  const workspaceRoot = resolve(requiredText(options.workspaceRoot, 'Memory workspace'));
  return {
    name: 'memory.search',
    description:
      'Search durable, user-approved notes in the active project memory. Use this before claiming a remembered project fact; an empty result means the fact was not found.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Fact or topic to recall.' } },
      required: ['query'],
      additionalProperties: false,
    },
    execute: async (input) => {
      const values = inputRecord(input);
      const query = requiredText(values.query, 'Memory query');
      const stopWords = new Set([
        'a',
        'an',
        'and',
        'are',
        'is',
        'of',
        'the',
        'to',
        'what',
        'which',
      ]);
      const queryTokens = new Set(tokenize(query).filter((token) => !stopWords.has(token)));
      const memory = readWorkspaceMemoryFile(workspaceRoot);
      const candidates = memory.content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#') && !line.startsWith('<!--'))
        .map((line) => {
          const lineTokens = new Set(tokenize(line));
          let hits = 0;
          for (const token of queryTokens) if (lineTokens.has(token)) hits += 1;
          return { line, hits };
        })
        .filter(({ hits }) => hits > 0)
        .sort((left, right) => right.hits - left.hits || left.line.localeCompare(right.line));

      const matches: string[] = [];
      let usedChars = 0;
      let truncated = false;
      for (const { line } of candidates) {
        const remainingChars = 4_000 - usedChars;
        if (matches.length >= 8 || remainingChars <= 0) {
          truncated = true;
          break;
        }
        const excerpt = line.slice(0, remainingChars);
        matches.push(excerpt);
        usedChars += excerpt.length;
        if (excerpt.length < line.length) {
          truncated = true;
          break;
        }
      }
      return {
        source: memory.relativePath,
        matches,
        truncated: truncated || candidates.length > matches.length,
      };
    },
  };
}

export function buildCheckpointTools(port: CheckpointPort): AgentTool[] {
  return [
    {
      name: 'checkpoint_create',
      description: 'Create a named, resumable snapshot of the current project workspace.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
        additionalProperties: false,
      },
      execute: async (input, context) => {
        const values = inputRecord(input);
        return port.create(workspaceFrom(context), requiredText(values.name, 'Checkpoint name'));
      },
    },
    {
      name: 'checkpoint_list',
      description: 'List named checkpoints available in the current project workspace.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: async (_input, context) => ({
        checkpoints: await port.list(workspaceFrom(context)),
      }),
    },
    {
      name: 'checkpoint_restore',
      description:
        'Restore files captured by a named checkpoint. Files added after the checkpoint are reported but never deleted.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
      execute: async (input, context) => {
        const values = inputRecord(input);
        return port.restore(workspaceFrom(context), requiredText(values.id, 'Checkpoint id'), {
          deleteAdded: false,
        });
      },
    },
  ];
}
