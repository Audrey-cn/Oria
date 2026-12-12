import type { AgentTool } from '../contracts/tools';

export type SubagentWorkspaceMode = 'inherit' | 'worktree';
export type SubagentModelTier = 'inherit' | 'fast' | 'balanced' | 'deep';

export interface SubagentDefinition {
  name: string;
  description: string;
  systemPrompt: string;
  enableWriteTools: boolean;
  enableMcpTools: boolean;
  enableSubagentTools: boolean;
  defaultWorkspaceMode: SubagentWorkspaceMode;
  defaultModelTier: SubagentModelTier;
  builtin?: boolean;
}

export interface DefineSubagentInput {
  name: string;
  description: string;
  systemPrompt: string;
  enableWriteTools?: boolean;
  enableMcpTools?: boolean;
  enableSubagentTools?: boolean;
  defaultWorkspaceMode?: SubagentWorkspaceMode;
  defaultModelTier?: SubagentModelTier;
}

const VALID_TYPE_NAME_RE = /^[a-z][a-z0-9_-]{1,31}$/;

const WRITE_TOOL_NAMES = new Set([
  'edit_file',
  'apply_patch',
  'write_file',
  'run_commands',
  'shell.run',
  'filesystem.write',
  'bash',
  'execute_command',
]);

const SUBAGENT_TOOL_NAMES = new Set([
  'runSubagent',
  'runSubagentTeam',
  'delegate_batch',
  'define_subagent',
  'run_workflow',
  'run_browser_subagent',
  'resume_browser_subagent',
]);

const BUILTIN_DEFINITIONS: readonly SubagentDefinition[] = [
  {
    name: 'research',
    description:
      'Read-only codebase and documentation researcher. Cannot modify files, run write commands, or spawn nested subagents.',
    systemPrompt:
      'You are a focused read-only research subagent. Gather exact evidence, file paths, and concise findings without modifying workspace files.',
    enableWriteTools: false,
    enableMcpTools: false,
    enableSubagentTools: false,
    defaultWorkspaceMode: 'inherit',
    defaultModelTier: 'fast',
    builtin: true,
  },
  {
    name: 'worker',
    description:
      'Scoped implementation subagent with workspace write tools enabled and nested delegation disabled.',
    systemPrompt:
      'You are a scoped implementation worker. Complete your assigned edits cleanly and verify with targeted checks.',
    enableWriteTools: true,
    enableMcpTools: false,
    enableSubagentTools: false,
    defaultWorkspaceMode: 'inherit',
    defaultModelTier: 'inherit',
    builtin: true,
  },
  {
    name: 'reviewer',
    description:
      'Independent read-only code and spec reviewer. Evaluates diffs and requirements without mutating the workspace.',
    systemPrompt:
      'You are an independent reviewer. Report concrete defects, contract mismatches, and edge cases with file and line references.',
    enableWriteTools: false,
    enableMcpTools: false,
    enableSubagentTools: false,
    defaultWorkspaceMode: 'inherit',
    defaultModelTier: 'balanced',
    builtin: true,
  },
];

export function isWriteToolName(toolName: string): boolean {
  return WRITE_TOOL_NAMES.has(toolName);
}

export function isMcpToolName(toolName: string): boolean {
  return toolName.startsWith('mcp_');
}

export function isSubagentToolName(toolName: string): boolean {
  return SUBAGENT_TOOL_NAMES.has(toolName);
}

/**
 * Deterministically filter the available tool list according to a subagent
 * definition's capability flags so least-privilege isolation is enforced at
 * the Harness layer regardless of which LLM runs inside the subagent.
 */
export function filterToolsForSubagentDefinition(
  definition: SubagentDefinition,
  allTools: readonly AgentTool[]
): AgentTool[] {
  return allTools.filter((tool) => {
    if (!definition.enableWriteTools && isWriteToolName(tool.name)) return false;
    if (!definition.enableMcpTools && isMcpToolName(tool.name)) return false;
    if (!definition.enableSubagentTools && isSubagentToolName(tool.name)) return false;
    return true;
  });
}

export class SubagentDefinitionRegistry {
  private readonly definitions = new Map<string, SubagentDefinition>();
  private readonly maxDynamicDefinitions: number;

  constructor(options: { maxDynamicDefinitions?: number } = {}) {
    this.maxDynamicDefinitions = options.maxDynamicDefinitions ?? 16;
    for (const def of BUILTIN_DEFINITIONS) {
      this.definitions.set(def.name, { ...def });
    }
  }

  define(input: DefineSubagentInput): SubagentDefinition {
    const name = input.name.trim();
    if (!VALID_TYPE_NAME_RE.test(name)) {
      throw new Error(
        `Invalid subagent name "${input.name}": must match ${VALID_TYPE_NAME_RE.source}.`
      );
    }

    const existing = this.definitions.get(name);
    if (existing?.builtin) {
      throw new Error(`Cannot overwrite built-in subagent definition "${name}".`);
    }

    const dynamicCount = [...this.definitions.values()].filter((d) => !d.builtin).length;
    if (!existing && dynamicCount >= this.maxDynamicDefinitions) {
      throw new Error(`Dynamic subagent definition limit reached (${this.maxDynamicDefinitions}).`);
    }

    const description = input.description.trim();
    const systemPrompt = input.systemPrompt.trim();
    if (!description) throw new Error('Subagent description must be non-empty.');
    if (!systemPrompt) throw new Error('Subagent systemPrompt must be non-empty.');

    const record: SubagentDefinition = {
      name,
      description,
      systemPrompt,
      enableWriteTools: input.enableWriteTools === true,
      enableMcpTools: input.enableMcpTools === true,
      enableSubagentTools: input.enableSubagentTools === true,
      defaultWorkspaceMode: input.defaultWorkspaceMode ?? 'inherit',
      defaultModelTier: input.defaultModelTier ?? 'inherit',
      builtin: false,
    };
    this.definitions.set(name, record);
    return { ...record };
  }

  get(name: string): SubagentDefinition | undefined {
    const found = this.definitions.get(name);
    return found ? { ...found } : undefined;
  }

  has(name: string): boolean {
    return this.definitions.has(name);
  }

  list(): SubagentDefinition[] {
    return [...this.definitions.values()].map((d) => ({ ...d }));
  }
}
