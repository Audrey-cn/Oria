/**
 * progressive-tool-selector — progressive tool-schema disclosure driven by
 * ModelCapabilityProfile and turn intent.
 *
 * Dumping 40+ tool schemas into every request degrades tool selection accuracy
 * on general OpenAI-compatible / smaller models and wastes prompt tokens. This
 * selector keeps core tools always-on, activates domain groups by intent or
 * session usage (`pinnedTools`), and trims to `maxRecommendedTools`.
 */

import type { AgentToolDefinition } from '../contracts/tools';
import type { SystemOneJudgePort } from '../ports/system-one-judge';
import type { ModelCapabilityProfile } from './model-capability-profile';

export interface ProgressiveToolSelectionInput<
  T extends AgentToolDefinition = AgentToolDefinition,
> {
  allTools: readonly T[];
  profile: Pick<ModelCapabilityProfile, 'maxRecommendedTools' | 'preferredEditTool'>;
  userMessage: string;
  /** Tools already used in this session — pinned to prevent mid-task thrashing. */
  pinnedToolNames?: readonly string[];
  /** Intent groups to force-activate regardless of regex match (e.g. a System-1 verdict). */
  forcedGroups?: readonly string[];
}

export interface ProgressiveToolSelectionResult<
  T extends AgentToolDefinition = AgentToolDefinition,
> {
  selectedTools: T[];
  droppedToolNames: string[];
  activatedGroups: string[];
  estimatedSchemaTokensSaved: number;
}

const CORE_ALWAYS_ON_TOOLS = new Set([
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
]);

interface IntentGroupRule {
  group: string;
  pattern: RegExp;
  matchTool: (name: string) => boolean;
}

const INTENT_GROUPS: readonly IntentGroupRule[] = [
  {
    group: 'browser',
    pattern:
      /\b(?:browser|webpage|web app|localhost|screenshot|click|login|checkout|dom)\b|浏览器|网页|截图|点击|打开页面/i,
    matchTool: (name) =>
      name === 'run_browser_subagent' ||
      name === 'resume_browser_subagent' ||
      name.startsWith('browser_'),
  },
  {
    group: 'orchestration',
    pattern:
      /\b(?:workflow|pipeline|fan-out|parallel|swarm|subagent|team|orchestrate)\b|编排|工作流|流水线|并发|多代理|团队/i,
    matchTool: (name) =>
      name === 'define_subagent' ||
      name === 'send_message' ||
      name === 'run_workflow' ||
      name === 'runSubagentTeam' ||
      name === 'delegate_batch',
  },
  {
    group: 'mcp',
    pattern: /\bmcp(?:\b|_)|\bconnectors?\b|连接器|工具目录|\btool_catalog_(?:search|describe)\b/i,
    matchTool: (name) =>
      name.startsWith('mcp_') || name === 'tool_catalog_search' || name === 'tool_catalog_describe',
  },
  {
    group: 'github',
    pattern: /\b(?:github|repo|repository|pull request|issue)\b|仓库|开源项目/i,
    matchTool: (name) => name === 'search_github_repositories',
  },
  {
    group: 'memory_and_skills',
    pattern: /\b(?:memory|remember|skill|preference|starmap)\b|记忆|偏好|技能|星图/i,
    matchTool: (name) => name.startsWith('memory.') || name.startsWith('skill.'),
  },
  {
    group: 'patch',
    pattern: /\b(?:patch|unified diff|apply_patch)\b|补丁/i,
    matchTool: (name) => name === 'apply_patch',
  },
];

function estimateToolSchemaTokens(tool: AgentToolDefinition): number {
  const serialized = JSON.stringify({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  });
  return Math.max(16, Math.ceil(serialized.length / 4));
}

export function selectProgressiveTools<T extends AgentToolDefinition>(
  input: ProgressiveToolSelectionInput<T>
): ProgressiveToolSelectionResult<T> {
  const budget = Math.max(1, input.profile.maxRecommendedTools);
  const pinnedSet = new Set(input.pinnedToolNames ?? []);
  const activatedGroups: string[] = [];
  const activeGroupRules: IntentGroupRule[] = [];
  const forcedGroups = new Set(input.forcedGroups ?? []);

  for (const rule of INTENT_GROUPS) {
    if (forcedGroups.has(rule.group) || rule.pattern.test(input.userMessage)) {
      activatedGroups.push(rule.group);
      activeGroupRules.push(rule);
    }
  }

  // Keep discovery and a named MCP method ahead of unrelated servers, even
  // when the registry is larger than the prompt budget.
  const mcpTerms = activatedGroups.includes('mcp')
    ? new Set(input.userMessage.toLowerCase().match(/[a-z0-9_-]+/g))
    : undefined;
  // Score each tool by priority tier:
  // 6 = preferred edit tool & core always-on
  // 5 = pinned tools already used in this session
  // 4 = requested MCP method, 3 = catalog lookup
  // 2 = intent-activated domain tools
  // 1 = other remaining tools (only included if budget remains)
  const scored = input.allTools.map((tool, index) => {
    let priority = 1;
    if (CORE_ALWAYS_ON_TOOLS.has(tool.name) || tool.name === input.profile.preferredEditTool) {
      priority = 6;
    } else if (pinnedSet.has(tool.name)) {
      priority = 5;
    } else if (
      mcpTerms &&
      tool.name.startsWith('mcp_') &&
      (mcpTerms.has(tool.name.toLowerCase()) ||
        mcpTerms.has(tool.name.toLowerCase().split('_').at(-1)!))
    ) {
      priority = 4;
    } else if (
      mcpTerms &&
      (tool.name === 'tool_catalog_search' || tool.name === 'tool_catalog_describe')
    ) {
      priority = 3;
    } else if (activeGroupRules.some((rule) => rule.matchTool(tool.name))) {
      priority = 2;
    }
    return { tool, priority, index };
  });

  // Sort by priority desc, preserving original declaration order within the same tier.
  scored.sort((a, b) => b.priority - a.priority || a.index - b.index);

  const selectedSet = new Set<T>();
  for (const item of scored) {
    if (selectedSet.size >= budget) break;
    // When over budget, only Tier 2+ tools or remaining slots are kept.
    selectedSet.add(item.tool);
  }

  // Preserve original tool order for prompt-cache stability.
  const selectedTools: T[] = [];
  const droppedToolNames: string[] = [];
  let estimatedSchemaTokensSaved = 0;

  for (const tool of input.allTools) {
    if (selectedSet.has(tool)) {
      selectedTools.push(tool);
    } else {
      droppedToolNames.push(tool.name);
      estimatedSchemaTokensSaved += estimateToolSchemaTokens(tool);
    }
  }

  return {
    selectedTools,
    droppedToolNames,
    activatedGroups,
    estimatedSchemaTokensSaved,
  };
}

const JUDGE_GROUP_CHOICES = [
  'none',
  'browser',
  'orchestration',
  'github',
  'mcp',
  'memory_and_skills',
  'patch',
] as const;

/**
 * Regex intent matching is cheap but brittle for paraphrased requests. When no
 * group matched, ask the zero-latency System-1 judge as a fallback and re-run
 * selection with its verdict forced active. Judge failures degrade to the plain
 * synchronous result.
 */
export async function selectProgressiveToolsWithJudge<T extends AgentToolDefinition>(
  input: ProgressiveToolSelectionInput<T> & { judge?: SystemOneJudgePort }
): Promise<ProgressiveToolSelectionResult<T>> {
  const { judge, ...selectionInput } = input;
  const base = selectProgressiveTools(selectionInput);
  if (base.activatedGroups.length > 0 || !judge || input.userMessage.trim().length === 0) {
    return base;
  }
  try {
    const judgment = await judge.choice(
      input.userMessage,
      'Which tool domain does this request need? Answer "none" if the always-on tools suffice.',
      JUDGE_GROUP_CHOICES
    );
    if (judgment.selected === 'none') return base;
    return selectProgressiveTools({ ...selectionInput, forcedGroups: [judgment.selected] });
  } catch {
    return base;
  }
}
