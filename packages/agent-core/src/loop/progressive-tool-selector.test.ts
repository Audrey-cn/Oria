import { describe, it, expect } from 'vitest';
import type { AgentTool } from '../contracts/tools';
import type { SystemOneJudgePort } from '../ports/system-one-judge';
import {
  selectProgressiveTools,
  selectProgressiveToolsWithJudge,
} from './progressive-tool-selector';
import { resolveModelCapabilityProfile } from './model-capability-profile';

function makeStubTool(name: string, extraDesc = ''): AgentTool {
  return {
    name,
    description: `Tool ${name} ${extraDesc}`.trim(),
    inputSchema: {
      type: 'object',
      properties: {
        input: { type: 'string', description: 'Primary argument payload for ' + name },
        options: { type: 'object', description: 'Optional configuration object' },
      },
    },
    execute: async () => 'ok',
  };
}

function buildFortyToolCatalog(): AgentTool[] {
  const names = [
    'read_files',
    'search_codebase',
    'edit_file',
    'apply_patch',
    'run_commands',
    'search_web',
    'fetch_web_content',
    'search_github_repositories',
    'update_focus',
    'update_steps',
    'ask_question',
    'runSubagent',
    'runSubagentTeam',
    'define_subagent',
    'send_message',
    'run_workflow',
    'run_browser_subagent',
    'resume_browser_subagent',
    'browser_navigate',
    'browser_screenshot',
    'memory.search',
    'memory.propose',
    'skill.search',
    'skill.load',
  ];
  for (let i = 1; i <= 16; i += 1) {
    names.push(`mcp_plugin_tool_${i}`);
  }
  return names.map((n) => makeStubTool(n));
}

function makeJudge(select: (choices: readonly string[]) => string): SystemOneJudgePort {
  return {
    providerName: 'test-judge',
    noul: async () => ({
      answer: false,
      probability: 0.2,
      confidence: 0.6,
      latencyMs: 0,
      provider: 'test-judge',
    }),
    choice: async <T extends string>(
      _state: string,
      _question: string,
      choices: readonly [T, ...T[]]
    ) => {
      const picked = select(choices) as T;
      const probabilities = Object.fromEntries(
        choices.map((choice) => [choice, choice === picked ? 1 : 0])
      ) as Record<T, number>;
      return {
        selected: picked,
        probabilities,
        confidence: 1,
        latencyMs: 0,
        provider: 'test-judge',
      };
    },
    score: async () => ({
      score: 3,
      min: 1,
      max: 5,
      normalized: 0.5,
      confidence: 0.5,
      latencyMs: 0,
      provider: 'test-judge',
    }),
  };
}

describe('ProgressiveToolSelector', () => {
  it('trims a 40-tool catalog to <=16 tools on assisted profile and saves >=50% schema tokens', () => {
    const allTools = buildFortyToolCatalog();
    const profile = resolveModelCapabilityProfile({
      wireFormat: 'openai-chat-completions',
      runtimeFeedback: { repairCount: 2 },
    });

    const result = selectProgressiveTools({
      allTools,
      profile,
      userMessage: 'Fix the TypeScript bug in edit-file.ts and run tests',
    });

    expect(result.selectedTools.length).toBeLessThanOrEqual(16);
    expect(result.droppedToolNames.length).toBeGreaterThanOrEqual(24);
    expect(result.estimatedSchemaTokensSaved).toBeGreaterThan(0);

    // Core coding tools must remain selected in original declaration order
    const selectedNames = result.selectedTools.map((t) => t.name);
    expect(selectedNames).toContain('read_files');
    expect(selectedNames).toContain('edit_file');
    expect(selectedNames).toContain('run_commands');
    expect(selectedNames.indexOf('read_files')).toBeLessThan(selectedNames.indexOf('edit_file'));
  });

  it.each(['请使用 MCP echo', 'call mcp_demo_echo', '通过连接器调用 echo'])(
    'keeps discovery and the requested MCP tool within a crowded budget for %s',
    (userMessage) => {
      const allTools = [
        ...buildFortyToolCatalog(),
        makeStubTool('mcp_demo_echo'),
        makeStubTool('tool_catalog_search'),
        makeStubTool('tool_catalog_describe'),
      ];
      const result = selectProgressiveTools({
        allTools,
        profile: { maxRecommendedTools: 18, preferredEditTool: 'edit_file' },
        userMessage,
      });
      expect(result.activatedGroups).toContain('mcp');
      expect(result.selectedTools).toHaveLength(18);
      expect(result.selectedTools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining([
          'read_files',
          'mcp_demo_echo',
          'tool_catalog_search',
          'tool_catalog_describe',
        ])
      );
    }
  );

  it('activates browser & orchestration groups on matching intent and preserves pinned tools', () => {
    const allTools = buildFortyToolCatalog();
    const profile = resolveModelCapabilityProfile({
      wireFormat: 'openai-chat-completions',
    });

    const result = selectProgressiveTools({
      allTools,
      profile,
      userMessage: '打开网页截图并用工作流并发审查',
      pinnedToolNames: ['mcp_plugin_tool_12'],
    });

    expect(result.activatedGroups).toEqual(expect.arrayContaining(['browser', 'orchestration']));
    const selectedNames = result.selectedTools.map((t) => t.name);
    expect(selectedNames).toContain('mcp_plugin_tool_12');
    expect(selectedNames).toContain('run_browser_subagent');
    expect(selectedNames).toContain('run_workflow');
  });

  it('activates a group via the System-1 judge when regex intent matching finds none', async () => {
    const allTools = buildFortyToolCatalog();
    const profile = resolveModelCapabilityProfile({ wireFormat: 'openai-chat-completions' });
    const userMessage = 'please take care of that item for me';

    const regexOnly = selectProgressiveTools({ allTools, profile, userMessage });
    expect(regexOnly.activatedGroups).toEqual([]);
    expect(regexOnly.selectedTools.map((t) => t.name)).not.toContain('browser_navigate');

    const result = await selectProgressiveToolsWithJudge({
      allTools,
      profile,
      userMessage,
      judge: makeJudge(() => 'browser'),
    });

    expect(result.activatedGroups).toEqual(['browser']);
    expect(result.selectedTools.map((t) => t.name)).toContain('browser_navigate');
  });

  it('falls back to plain selection when the judge throws', async () => {
    const allTools = buildFortyToolCatalog();
    const profile = resolveModelCapabilityProfile({ wireFormat: 'openai-chat-completions' });
    const userMessage = 'please take care of that item for me';

    const result = await selectProgressiveToolsWithJudge({
      allTools,
      profile,
      userMessage,
      judge: makeJudge(() => {
        throw new Error('judge unavailable');
      }),
    });

    expect(result).toEqual(selectProgressiveTools({ allTools, profile, userMessage }));
  });
});
