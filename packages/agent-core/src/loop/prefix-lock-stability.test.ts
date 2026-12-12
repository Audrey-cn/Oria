import { describe, expect, it } from 'vitest';
import type { JsonSchema, JsonValue } from '../contracts/tools';
import type { CoreModelMessage, CoreToolSpec } from '../ports/model-client';
import type { Summarizer } from '../ports/summarizer';
import { buildPromptCacheProof } from './cache-telemetry';
import { compactMessages, compactionTrigger } from './context-compactor';
import type { CompactionMarker } from './context-compactor';
import {
  estimateMessagesTokens,
  estimateRequestOverheadTokens,
  estimateTextTokens,
} from './context-estimator';
import { computePromptPrefix } from './immutable-prefix';
import { detectPrefixVolatility, detectVolatileTokens } from './prefix-volatility';

// The three layers of the prompt prefix lock, mirrored here without Electron:
//   L0 static policy  — frozen for the whole session, must never change.
//   L1 session context — persona/preferences/project summary, frozen at open.
//   L2 turn context    — timestamp, git status, active step: allowed to change,
//                       but only outside the cacheable prefix.
const STATIC_POLICY = [
  'You are the Oria engineering workbench assistant.',
  'Work only from observed evidence. Read before editing. Prefer the smallest change that fully solves the task.',
  'Use the supplied tools for all file, command, and web operations. Never claim a result you did not observe.',
  'Report tool outcomes faithfully: failed checks are reported with their output, and skipped steps are named.',
  'Keep the user in control of irreversible or outward-facing actions; ask before sending, publishing, deleting, or overwriting.',
  'When the task is complete, summarize what changed, which checks ran, and any residual risk in a few lines.',
].join('\n');

const SESSION_CONTEXT = [
  'Bot persona: Workbench engineering assistant.',
  'Durable preferences: Use concise replies, cite source files, and avoid speculative rewrites.',
  'Project summary: Local-first Electron app with a pure agent-core loop and an RPE workflow bridge.',
].join('\n\n');

const TOOL_NAMES = [
  'read_files',
  'search_codebase',
  'edit_file',
  'run_commands',
  'search_web',
  'fetch_web_content',
  'update_focus',
  'update_steps',
  'ask_question',
  'runSubagent',
  'browser_navigate',
  'browser_click',
  'browser_screenshot',
  'browser_evaluate',
  'search_github_repositories',
  'memory.search',
  'memory.remember',
  'skill.invoke',
  'apply_patch',
  'define_subagent',
  'send_message',
  'run_workflow',
  'delegate_batch',
  'write_file',
  'list_directory',
  'grep_codebase',
  'execute_tests',
  'typecheck_project',
  'inspect_git',
  'create_branch',
  'review_diff',
  'generate_report',
] as const;

const CATALOG: CoreToolSpec[] = TOOL_NAMES.map((name) => ({
  name,
  description:
    `Inspect, change, or verify ${name.replace(/[._]/g, ' ')} for the current engineering task. ` +
    'Use it only when the workspace evidence requires this operation; return a concise result.',
  inputSchema: {
    type: 'object',
    properties: {
      target: { type: 'string', description: 'Primary target for this operation.' },
      options: {
        type: 'object',
        properties: {
          dryRun: { type: 'boolean' },
          limit: { type: 'number' },
        },
        additionalProperties: false,
      },
    },
    required: ['target'],
    additionalProperties: false,
  },
}));

/** Reverse object key insertion order to prove prefix canonicalization is deep. */
function reorderKeys(value: JsonValue, reverse: boolean): JsonValue {
  if (Array.isArray(value)) return value.map((item) => reorderKeys(item, reverse));
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    if (reverse) keys.reverse();
    return Object.fromEntries(keys.map((key) => [key, reorderKeys(value[key], reverse)]));
  }
  return value;
}

/**
 * Simulate the registry projection each turn: catalog entries arrive rotated,
 * sometimes reversed, with a duplicate, and with schema key order churned.
 * None of that may change the locked prefix.
 */
function projectToolCatalog(turn: number): CoreToolSpec[] {
  const offset = turn % CATALOG.length;
  const rotated = CATALOG.map((_, index) => CATALOG[(index + offset) % CATALOG.length]);
  const presented = turn % 2 === 0 ? [...rotated, rotated[0]] : [...rotated].reverse();
  const seen = new Set<string>();
  const projected: CoreToolSpec[] = [];
  for (const tool of presented) {
    if (seen.has(tool.name)) continue;
    seen.add(tool.name);
    projected.push({
      name: tool.name,
      description: tool.description,
      inputSchema: reorderKeys(tool.inputSchema, turn % 2 === 0) as JsonSchema,
    });
  }
  return projected;
}

function lockedSystemPrompt(): string {
  return `${STATIC_POLICY}\n\n${SESSION_CONTEXT}`;
}

function turnTimestamp(turn: number): string {
  return new Date(Date.UTC(2026, 0, 1, 9, 0, turn * 7)).toISOString();
}

function turnContext(turn: number): string {
  return [
    `Current timestamp: ${turnTimestamp(turn)}`,
    'Git status: clean',
    `Active RPE step: Step ${turn + 1}`,
  ].join('\n');
}

const summarizer: Summarizer = {
  async summarize(messages) {
    return `Summary of ${messages.length} earlier messages; recent evidence retained.`;
  },
};

const COMPACTION = { maxMessagesBeforeCompact: 14, keepRecentMessages: 5 } as const;
const TURNS = 24;

describe('3-layer prompt prefix lock', () => {
  it('keeps the locked prefix stable across 24 tool-calling turns, compaction, and volatile tails', async () => {
    let history: CoreModelMessage[] = [];
    const markers: CompactionMarker[] = [];
    const observations: Array<{
      turn: number;
      digest: string;
      toolCount: number;
      volatile: boolean;
      dynamicKinds: string[];
      cacheRatio: number;
      requestTail: string;
    }> = [];

    for (let turn = 0; turn < TURNS; turn += 1) {
      const tools = projectToolCatalog(turn);
      const systemPrompt = lockedSystemPrompt();
      const dynamic = turnContext(turn);
      const prefix = computePromptPrefix(systemPrompt, tools);
      const volatility = detectPrefixVolatility(systemPrompt, tools);
      const messages: CoreModelMessage[] = [
        ...history,
        {
          role: 'user',
          text:
            turn === 7
              ? `第 ${turn + 1} 轮：检查工作区。`
              : `Turn ${turn + 1}: check the workspace.`,
        },
      ];
      const prefixTokens = estimateRequestOverheadTokens(systemPrompt, tools);
      const proof = buildPromptCacheProof({
        cacheReadInputTokens: prefixTokens,
        inputTokens: estimateMessagesTokens(messages) + estimateTextTokens(dynamic),
      });

      observations.push({
        turn,
        digest: prefix.digest,
        toolCount: prefix.toolCount,
        volatile: volatility.volatile,
        dynamicKinds: detectVolatileTokens(dynamic).map((finding) => finding.kind),
        cacheRatio: proof.cacheHitRatio ?? 0,
        requestTail: `${dynamic}\n${JSON.stringify(messages)}`,
      });

      // One tool round-trip per turn, keeping message tokens small so the
      // stable prefix dominates the request like it does in a real session.
      history = [
        ...messages,
        {
          role: 'assistant',
          text: 'Checking.',
          toolCalls: [
            {
              toolCallId: `call-${turn}`,
              toolName: 'read_files',
              input: { target: `src/turn-${turn}.ts` },
            },
          ],
        },
        {
          role: 'tool',
          toolResults: [
            {
              toolCallId: `call-${turn}`,
              toolName: 'read_files',
              output: `ok:${turn}`,
            },
          ],
        },
      ];

      if (compactionTrigger(history, COMPACTION) !== null) {
        const compacted = await compactMessages(history, summarizer, COMPACTION);
        history = compacted.messages;
        if (compacted.marker) markers.push(compacted.marker);
      }
    }

    const baseline = observations[0];
    const lockedStability =
      observations.filter((entry) => entry.digest === baseline.digest).length / observations.length;
    const averageCacheRatio =
      observations.reduce((sum, entry) => sum + entry.cacheRatio, 0) / observations.length;

    // The lock held every turn, including compaction boundaries.
    expect(observations).toHaveLength(TURNS);
    expect(new Set(observations.map((entry) => entry.digest)).size).toBe(1);
    expect(lockedStability).toBeGreaterThan(0.9);
    expect(observations.every((entry) => entry.toolCount === CATALOG.length)).toBe(true);

    // >90% of prompt tokens are served from the stable prefix on average.
    expect(averageCacheRatio).toBeGreaterThan(0.9);

    // The static prefix is clean; the timestamp only ever appears in the tail.
    expect(observations.every((entry) => entry.volatile === false)).toBe(true);
    expect(observations.every((entry) => entry.dynamicKinds.includes('timestamp'))).toBe(true);

    // The tail really changed every turn, so the stability assertion is not vacuous.
    expect(new Set(observations.map((entry) => entry.requestTail)).size).toBe(TURNS);

    // Compaction happened repeatedly and never touched the prefix.
    expect(markers.length).toBeGreaterThanOrEqual(3);
    expect(markers.every((marker) => marker.tokensSaved > 0)).toBe(true);
  });

  it('flags a timestamp accidentally injected into the static layer and collapses stability', () => {
    const injected = Array.from({ length: TURNS }, (_, turn) => {
      const systemPrompt = `Current timestamp: ${turnTimestamp(turn)}\n\n${lockedSystemPrompt()}`;
      return {
        prefix: computePromptPrefix(systemPrompt, projectToolCatalog(turn)),
        report: detectPrefixVolatility(systemPrompt, projectToolCatalog(turn)),
      };
    });

    // Every turn gets a new digest, so the provider cache misses every turn.
    expect(new Set(injected.map((entry) => entry.prefix.digest)).size).toBe(TURNS);
    expect(injected.every((entry) => entry.report.volatile)).toBe(true);
    expect(injected[0].report.findings.some((finding) => finding.kind === 'timestamp')).toBe(true);

    const baseline = injected[0].prefix.digest;
    const stability = injected.filter((entry) => entry.prefix.digest === baseline).length / TURNS;
    expect(stability).toBeLessThan(0.9);
  });
});
