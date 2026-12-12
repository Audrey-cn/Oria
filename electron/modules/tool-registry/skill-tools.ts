import { redactSecrets, type AgentTool, type AgentToolContext } from '@oria/agent-core';
import { collectRuntimeSkills, type PluginSkillSource } from '../skill-injector';
import { partitionSkillsBySecurity } from '../skill-security';
import { createProposalLedgerService } from '../proposal-ledger';

export interface SkillLoadToolOptions {
  rootDir: string;
  commandsDir: string;
  maxBytesPerTurn?: number;
  pluginSources?: () => readonly PluginSkillSource[] | Promise<readonly PluginSkillSource[]>;
}

export type SkillSearchToolOptions = SkillLoadToolOptions;

// Keep each result below the shared tool-output/history caps while allowing a
// complete bundled workflow to be loaded over a few explicit continuations.
const DEFAULT_LOAD_BUDGET_BYTES = 40 * 1024;
const DEFAULT_LOAD_CHUNK_BYTES = 7_000;

async function collectSkills(options: SkillSearchToolOptions) {
  let pluginSources: readonly PluginSkillSource[] = [];
  try {
    pluginSources = (await options.pluginSources?.()) ?? [];
  } catch {
    // Plugin discovery is optional; keep user-installed local skills usable.
  }
  return collectRuntimeSkills(options.rootDir, options.commandsDir, pluginSources);
}

async function collectAllowedSkills(options: SkillSearchToolOptions) {
  return partitionSkillsBySecurity(await collectSkills(options)).allowed;
}

/** Model-visible first stage for finding an installed skill without knowing its exact name. */
export function buildSkillSearchTool(options: SkillSearchToolOptions): AgentTool {
  return {
    name: 'skill.search',
    description:
      'Find installed and enabled skills by public name, description, or trigger. Returns metadata only; call skill.load with an exact returned name before following instructions.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Capability or skill name to find.' } },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(
      input: unknown
    ): Promise<{ skills: Array<{ name: string; description: string }> }> {
      const query = String((input as Record<string, unknown>)?.query ?? '')
        .trim()
        .toLowerCase();
      if (!query) return { skills: [] };
      const queryTerms = query.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const skills = (await collectAllowedSkills(options))
        .map((skill) => {
          const haystack = [skill.name, skill.description, ...skill.triggers]
            .join(' ')
            .toLowerCase();
          const exact = haystack.includes(query) ? 10 : 0;
          const termHits = queryTerms.filter((term) => haystack.includes(term)).length;
          return { skill, score: exact + termHits };
        })
        .filter(({ score }) => score > 0)
        .sort(
          (left, right) =>
            right.score - left.score || left.skill.name.localeCompare(right.skill.name)
        )
        .slice(0, 12)
        .map(({ skill }) => ({ name: skill.name, description: skill.description }));
      return { skills };
    },
  };
}

function sliceUtf8Chunk(
  body: string,
  cursor: number,
  maxBytes: number
): { text: string; nextCursor: number; totalBytes: number } {
  const bytes = Buffer.from(body, 'utf8');
  let end = Math.min(cursor + maxBytes, bytes.byteLength);
  while (end < bytes.byteLength && end > cursor && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return {
    text: bytes.subarray(cursor, end).toString('utf8'),
    nextCursor: end,
    totalBytes: bytes.byteLength,
  };
}

/** Model-visible second stage of skill disclosure. */
export function buildSkillLoadTool(options: SkillLoadToolOptions): AgentTool {
  const loadedByTurn = new Map<string, Set<string>>();
  const bytesByTurn = new Map<string, number>();
  const maxBytes = options.maxBytesPerTurn ?? DEFAULT_LOAD_BUDGET_BYTES;

  return {
    name: 'skill.load',
    description:
      'Load instructions for one matched skill by exact name. Follow any returned cursor continuation before using the skill.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exact matched skill name' },
        cursor: {
          type: 'integer',
          minimum: 0,
          description: 'Continuation cursor returned by a previous skill.load result.',
        },
      },
      required: ['name'],
    },
    async execute(input: unknown, context: AgentToolContext): Promise<string> {
      const record = input as Record<string, unknown>;
      const name = String(record?.name ?? '').trim();
      if (!name) return 'Skill name is required.';
      const rawCursor = record?.cursor ?? 0;
      const cursor = typeof rawCursor === 'number' ? rawCursor : Number(rawCursor);
      if (!Number.isSafeInteger(cursor) || cursor < 0)
        return 'Skill cursor must be a non-negative integer.';
      const turnKey =
        context.runId ?? context.sessionId ?? `${context.agentId}:${context.iteration}`;
      const loaded = loadedByTurn.get(turnKey) ?? new Set<string>();
      const loadKey = `${name}:${cursor}`;
      if (loaded.has(loadKey))
        return `Skill "${name}" at cursor ${cursor} was already loaded this turn.`;

      const skill = (await collectSkills(options)).find((candidate) => candidate.name === name);
      if (!skill) return `Skill "${name}" was not found.`;
      const { allowed } = partitionSkillsBySecurity([skill]);
      if (allowed.length === 0) return `Skill "${name}" was blocked by skill security.`;

      const usedBytes = bytesByTurn.get(turnKey) ?? 0;
      const encodedBody = Buffer.from(skill.body, 'utf8');
      const totalBytes = encodedBody.byteLength;
      if (cursor >= totalBytes) return `Skill "${name}" cursor ${cursor} is outside its content.`;
      if (cursor > 0 && (encodedBody[cursor] & 0xc0) === 0x80) {
        return `Skill "${name}" cursor ${cursor} is not on a UTF-8 boundary.`;
      }
      const remainingBodyBytes = totalBytes - cursor;
      const desiredChunkBytes = Math.min(DEFAULT_LOAD_CHUNK_BYTES, remainingBodyBytes);
      const remainingBudgetBytes = maxBytes - usedBytes;
      if (remainingBudgetBytes < desiredChunkBytes) {
        return `Skill "${name}" exceeds the remaining per-turn skill budget.`;
      }
      const chunk = sliceUtf8Chunk(skill.body, cursor, desiredChunkBytes);

      loaded.add(loadKey);
      loadedByTurn.set(turnKey, loaded);
      bytesByTurn.set(turnKey, usedBytes + (chunk.nextCursor - cursor));

      const continuation =
        chunk.nextCursor < chunk.totalBytes
          ? `\n\n[Continue loading this skill with ${JSON.stringify({ name, cursor: chunk.nextCursor })}.]`
          : '';
      return `# Skill: ${name}\n${chunk.text}${continuation}`;
    },
  };
}

export interface SkillProposalToolOptions {
  ledgerRootPath: string;
}

/** Agent proposals are review-only; this tool never writes a skill file. */
export function buildSkillProposalTool(options: SkillProposalToolOptions): AgentTool {
  return {
    name: 'skill.propose',
    description:
      'Propose a named reusable skill for user review. The proposal remains pending until the user approves and applies it.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Proposed skill name' },
        content: { type: 'string', description: 'Proposed SKILL.md instruction body' },
        reason: { type: 'string', description: 'Why this workflow should become a skill' },
      },
      required: ['name', 'content', 'reason'],
    },
    async execute(input: unknown, context: AgentToolContext): Promise<string> {
      const record = input as Record<string, unknown>;
      const name = redactSecrets(String(record.name ?? '').trim());
      const content = redactSecrets(String(record.content ?? '').trim());
      const reason = redactSecrets(String(record.reason ?? '').trim());
      if (!name || !content) return 'Skill proposal requires both name and content.';
      const ledger = createProposalLedgerService({ rootPath: options.ledgerRootPath });
      const proposal = await ledger.recordProposal({
        sessionId: context.sessionId ?? context.conversationId ?? 'native-agent',
        runId: context.runId,
        stepId: context.toolCallId,
        kind: 'skill',
        name,
        content,
        reason,
      });
      return JSON.stringify({
        id: proposal.id,
        kind: proposal.kind,
        name: proposal.name,
        status: proposal.status,
        sessionId: proposal.sessionId,
        runId: proposal.runId,
        stepId: proposal.stepId,
        content: proposal.content,
        reason: proposal.reason,
      });
    },
  };
}
