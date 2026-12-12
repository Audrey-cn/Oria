import { describe, expect, it } from 'vitest';
import {
  buildResearchQualityInstruction,
  buildToolRoutingInstruction,
  classifyResearchDepth,
  classifyTaskExecutionProfile,
  filterToolsForRequest,
  shouldExposeBrowserToolsForRequest,
} from '../../electron/modules/agent-bridge/tool-policy';

const tools = [
  { name: 'read_files' },
  { name: 'search_codebase' },
  { name: 'fetch_web_content' },
  { name: 'search_github_repositories' },
  { name: 'run_commands' },
  { name: 'browser_navigate' },
  { name: 'browser_screenshot' },
  { name: 'computer_use_desktop_screenshot' },
  { name: 'mcp_cua-driver_get_window_state' },
  { name: 'mcp_cua-driver_click' },
  { name: 'mcp_computer-use_click' },
  { name: 'cua_get_window_state' },
  { name: 'cua_click' },
];

const CUA_DRIVER_TOOL_NAMES = [
  'bring_to_front',
  'browser_click',
  'browser_dialog',
  'browser_download',
  'browser_navigate',
  'browser_pointer',
  'browser_prepare',
  'browser_set_input_files',
  'browser_type',
  'check_for_update',
  'check_permissions',
  'click',
  'double_click',
  'drag',
  'end_session',
  'escalate_session',
  'get_accessibility_tree',
  'get_agent_cursor_state',
  'get_browser_state',
  'get_config',
  'get_cursor_position',
  'get_desktop_state',
  'get_recording_state',
  'get_screen_size',
  'get_session_state',
  'get_window_state',
  'health_report',
  'hotkey',
  'install_ffmpeg',
  'kill_app',
  'launch_app',
  'list_apps',
  'list_windows',
  'move_cursor',
  'page',
  'press_key',
  'replay_trajectory',
  'right_click',
  'scroll',
  'set_agent_cursor_enabled',
  'set_agent_cursor_motion',
  'set_agent_cursor_style',
  'set_config',
  'set_value',
  'start_recording',
  'start_session',
  'stop_recording',
  'type_text',
  'zoom',
] as const;

const CUA_DESKTOP_TOOL_NAMES = [
  'bring_to_front',
  'click',
  'double_click',
  'drag',
  'escalate_session',
  'get_accessibility_tree',
  'get_desktop_state',
  'get_screen_size',
  'get_session_state',
  'get_window_state',
  'hotkey',
  'launch_app',
  'list_apps',
  'list_windows',
  'press_key',
  'right_click',
  'scroll',
  'set_value',
  'start_session',
  'type_text',
  'zoom',
] as const;

const CUA_BROWSER_TOOL_NAMES = [
  'browser_click',
  'browser_dialog',
  'browser_download',
  'browser_navigate',
  'browser_pointer',
  'browser_prepare',
  'browser_set_input_files',
  'browser_type',
  'get_browser_state',
  'page',
] as const;

const CUA_RECORDING_TOOL_NAMES = [
  'get_recording_state',
  'replay_trajectory',
  'start_recording',
  'stop_recording',
] as const;

const CUA_CURSOR_TOOL_NAMES = [
  'get_agent_cursor_state',
  'get_cursor_position',
  'move_cursor',
  'set_agent_cursor_enabled',
  'set_agent_cursor_motion',
  'set_agent_cursor_style',
] as const;

function cuaTools(prefix = 'cua_') {
  return CUA_DRIVER_TOOL_NAMES.map((name) => ({ name: `${prefix}${name}` }));
}

function exposedCuaNames(message: string, prefix = 'cua_'): string[] {
  return filterToolsForRequest(cuaTools(prefix), { message, mode: 'code' }).map(({ name }) =>
    name.slice(prefix.length)
  );
}

describe('agent bridge tool policy', () => {
  it('keeps a simple GitHub lookup concise and does not inflate it into project research', () => {
    const request = {
      message: '去GitHub上搜索Hermes Agent',
      mode: 'chat' as const,
    };

    expect(classifyResearchDepth(request)).toBe('lookup');
    const instruction = buildResearchQualityInstruction(request);
    expect(instruction).toContain('Research depth: lookup');
    expect(instruction).toContain('search_github_repositories');
    expect(instruction).toContain('Do not inflate');
  });

  it.each([
    ['修复设置面板代码并运行测试验证', ['read_files', 'apply_patch', 'run_commands']],
    ['继续这个多步骤任务，恢复待办并更新执行计划', ['todoList', 'todoWrite', 'update_plan']],
    ['回忆项目里已批准的发布代号', ['memory.search', 'not found']],
    ['查找并使用匹配的文档 Skill', ['skill.search', 'skill.load']],
    ['并行委派两个互不依赖的调查', ['runSubagentTeam', 'one team call']],
    [
      '创建一个定时任务并立即运行观察结果',
      ['automation_create', 'automation_list', 'automation_run'],
    ],
    ['用已配置的 MCP 连接器查询公开数据', ['tool_catalog_search', 'mcp_*']],
    ['创建检查点，修改后再恢复', ['checkpoint_create', 'checkpoint_list', 'checkpoint_restore']],
    [
      'run_commands 工具失败了，根据实际错误恢复执行',
      ['tool_catalog_search', 'read_files', 'run_commands', 'Do not repeat'],
    ],
  ])('gives a closed-loop tool sequence for known task request: %s', (message, expected) => {
    const request = { message, mode: 'auto' as const };
    const instruction = buildToolRoutingInstruction(request);
    for (const marker of expected) expect(instruction).toContain(marker);
    expect(shouldExposeBrowserToolsForRequest(request)).toBe(false);
    expect(instruction).not.toContain('~/.codex');
    expect(instruction).not.toContain('must not bypass');
  });

  it('requires code and lifecycle evidence before claiming to understand a project', () => {
    const request = {
      message: '你去了解一下这个项目。',
      mode: 'chat' as const,
    };

    expect(classifyResearchDepth(request)).toBe('overview');
    const instruction = buildResearchQualityInstruction(request);
    expect(instruction).toContain('Research depth: project overview');
    expect(instruction).toContain('sourceId');
    expect(instruction).toContain('discoveryOnly');
    expect(instruction).toContain('official claims');
    expect(instruction).toContain('architecture');
    expect(instruction).toContain('releases');
    expect(instruction).toContain('validate_research_evidence');
  });

  it('allows authorized full-access local inspection without prompt-level path prohibitions', () => {
    const request = {
      message: 'Full access 下研究一下本地的 Codex。看看它在 Agent 框架执行下的优势。',
      mode: 'auto' as const,
    };

    expect(classifyResearchDepth(request)).toBe('overview');
    expect(shouldExposeBrowserToolsForRequest(request)).toBe(false);
    expect(buildResearchQualityInstruction(request)).toContain('Research depth: project overview');
    expect(classifyTaskExecutionProfile(request)).toMatchObject({
      taskKind: 'local_inspection',
      routingIntent: 'workspace',
      researchDepth: 'overview',
      terminalPolicy: 'partial_allowed',
      budget: { maxSteps: 16, synthesisReserve: 2, maxCorrectiveTurns: 1 },
    });
    const routingInstruction = buildToolRoutingInstruction(request);
    expect(routingInstruction).toContain('structured file, search, and command tools');
    expect(routingInstruction).toContain('installed CLI');
    expect(routingInstruction).not.toContain('evidence:codex-reference');
    expect(routingInstruction).not.toContain('Do not invoke');
    expect(routingInstruction).not.toContain('~/.codex');
    expect(routingInstruction).not.toContain('must not bypass');
  });

  it('uses the generic local-inspection route for an installed agent CLI', () => {
    const request = {
      message: '调研一下本机安装的 Agent CLI 及其执行框架',
      mode: 'auto' as const,
    };

    expect(classifyTaskExecutionProfile(request)).toMatchObject({
      taskKind: 'local_inspection',
      routingIntent: 'workspace',
      researchDepth: 'overview',
    });
    expect(shouldExposeBrowserToolsForRequest(request)).toBe(false);
  });

  it('honors an explicit interactive browser request during local inspection', () => {
    const request = {
      message: '请用浏览器打开本地 Codex 管理页，点击设置并截图验证',
      mode: 'auto' as const,
    };

    expect(shouldExposeBrowserToolsForRequest(request)).toBe(true);
    expect(buildToolRoutingInstruction(request)).toContain(
      'Use browser or desktop-screenshot tools'
    );
  });

  it('requires independent sources, counter-evidence, and conflict disclosure for evaluations', () => {
    const request = {
      message: '你从三方了解一下它的评价。',
      mode: 'chat' as const,
    };

    expect(classifyResearchDepth(request)).toBe('evaluation');
    const instruction = buildResearchQualityInstruction(request);
    expect(instruction).toContain('Research depth: external evaluation');
    expect(instruction).toContain('search_web');
    expect(instruction).toContain('three independent sources');
    expect(instruction).toContain('interested party');
    expect(instruction).toContain('counter-evidence');
    expect(instruction).toContain('validate_research_evidence');
  });

  it('does not apply web research policy to a local code review', () => {
    const request = {
      message: '评审当前工作区的 TypeScript 代码质量',
      mode: 'code' as const,
    };

    expect(classifyResearchDepth(request)).toBeNull();
    expect(buildResearchQualityInstruction(request)).toBe('');
  });

  it('exposes the research evidence validator only for research requests', () => {
    const researchTools = [...tools, { name: 'validate_research_evidence' }];

    expect(
      filterToolsForRequest(researchTools, {
        message: '从第三方了解 Hermes Agent 的评价',
        mode: 'chat',
      }).map((tool) => tool.name)
    ).toContain('validate_research_evidence');
    expect(
      filterToolsForRequest(researchTools, {
        message: '检查当前工作区日志',
        mode: 'code',
      }).map((tool) => tool.name)
    ).not.toContain('validate_research_evidence');
  });

  it('hides browser and computer-use tools for ordinary workspace investigation', () => {
    const filtered = filterToolsForRequest(tools, {
      message: '评估一下这个项目，看看日志里最近工具调用出了什么问题',
      mode: 'code',
    });

    expect(filtered.map((tool) => tool.name)).toEqual([
      'read_files',
      'search_codebase',
      'fetch_web_content',
      'search_github_repositories',
      'run_commands',
    ]);
  });

  it('keeps browser tools when the user asks for UI or preview verification', () => {
    const request = {
      message: '打开 localhost:4188，截图检查 Electron UI 的渲染问题',
      mode: 'code' as const,
    };

    expect(shouldExposeBrowserToolsForRequest(request)).toBe(true);
    expect(filterToolsForRequest(tools, request).map((tool) => tool.name)).toEqual([
      'read_files',
      'search_codebase',
      'fetch_web_content',
      'search_github_repositories',
      'run_commands',
      'browser_navigate',
      'browser_screenshot',
      'computer_use_desktop_screenshot',
    ]);
  });

  it('does not treat a complaint about browser tool misuse as browser intent', () => {
    const filtered = filterToolsForRequest(tools, {
      message: '工具调用全部都是通过浏览器进行的，排查调用方式是不是有问题',
      mode: 'code',
    });

    expect(filtered.some((tool) => tool.name.startsWith('browser_'))).toBe(false);
    expect(filtered.some((tool) => tool.name.startsWith('computer_use_'))).toBe(false);
    expect(filtered.some((tool) => tool.name.startsWith('mcp_cua-driver_'))).toBe(false);
    expect(filtered.some((tool) => tool.name.startsWith('mcp_computer-use_'))).toBe(false);
    expect(filtered.some((tool) => tool.name.startsWith('cua_'))).toBe(false);
  });

  it('does not treat an ordinary visual attachment as permission to use a browser', () => {
    expect(
      shouldExposeBrowserToolsForRequest({
        message: '看一下这个问题',
        attachmentPaths: ['/tmp/capture.png'],
      })
    ).toBe(false);
  });

  it('routes the reported Hermes Agent lookup through silent GitHub and web tools', () => {
    const request = {
      message: '在GitHub上帮我搜索一下Hermes Agent这个项目。',
      mode: 'auto' as const,
    };

    expect(shouldExposeBrowserToolsForRequest(request)).toBe(false);
    expect(filterToolsForRequest(tools, request).map((tool) => tool.name)).toEqual([
      'read_files',
      'search_codebase',
      'fetch_web_content',
      'search_github_repositories',
      'run_commands',
    ]);
    expect(buildToolRoutingInstruction(request)).toContain('search_github_repositories');
  });

  it('keeps network-capable tools available for online fact checking', () => {
    const request = {
      message: '请联网查询并核对官网最新规格',
      mode: 'chat' as const,
    };

    expect(shouldExposeBrowserToolsForRequest(request)).toBe(false);
    expect(filterToolsForRequest(tools, request).map((tool) => tool.name)).toEqual([
      'read_files',
      'search_codebase',
      'fetch_web_content',
      'search_github_repositories',
      'run_commands',
    ]);
  });

  it('treats ordinary URL retrieval as silent network work, not browser work', () => {
    const request = {
      message: '访问这个网址并总结内容：https://example.com/docs',
      mode: 'chat' as const,
    };

    expect(shouldExposeBrowserToolsForRequest(request)).toBe(false);
    expect(filterToolsForRequest(tools, request).map((tool) => tool.name)).toEqual([
      'read_files',
      'search_codebase',
      'fetch_web_content',
      'search_github_repositories',
      'run_commands',
    ]);

    const instruction = buildToolRoutingInstruction(request);
    expect(instruction).toContain('fetch_web_content');
    expect(instruction).toContain('curl');
    expect(instruction).toMatch(/do not open a browser/i);
  });

  it('keeps browser tools for an explicitly interactive browser request', () => {
    const request = {
      message: '请用浏览器打开这个网址，点击登录并截图验证页面',
      mode: 'chat' as const,
    };

    expect(shouldExposeBrowserToolsForRequest(request)).toBe(true);
    expect(filterToolsForRequest(tools, request).map((tool) => tool.name)).toEqual([
      'read_files',
      'search_codebase',
      'fetch_web_content',
      'search_github_repositories',
      'run_commands',
      'browser_navigate',
      'browser_screenshot',
      'computer_use_desktop_screenshot',
    ]);
    expect(buildToolRoutingInstruction(request)).toMatch(/use browser/i);
  });

  it('uses only CUA visual tools when the user explicitly requests third-party desktop control', () => {
    const filtered = filterToolsForRequest(tools, {
      message: '请使用 CUA Driver 在后台控制桌面应用窗口，不要使用内置 Playwright Browser',
      mode: 'code',
    });

    expect(filtered.map((tool) => tool.name)).toEqual([
      'read_files',
      'search_codebase',
      'fetch_web_content',
      'search_github_repositories',
      'run_commands',
      'computer_use_desktop_screenshot',
      'mcp_cua-driver_get_window_state',
      'mcp_cua-driver_click',
      'mcp_computer-use_click',
      'cua_get_window_state',
      'cua_click',
    ]);
    expect(buildToolRoutingInstruction({ message: 'Use trycua for desktop control' })).toContain(
      'CUA Driver'
    );
  });

  it('slices the 49-tool CUA manifest down to 21 desktop tools for a desktop-only request', () => {
    expect(CUA_DRIVER_TOOL_NAMES).toHaveLength(49);
    expect(exposedCuaNames('Use CUA Driver to control a desktop app window')).toEqual(
      CUA_DESKTOP_TOOL_NAMES
    );
    expect(CUA_DESKTOP_TOOL_NAMES).toHaveLength(21);
  });

  it('adds browser tools only when an explicit CUA request mentions browser work', () => {
    const exposed = exposedCuaNames(
      'Use CUA Driver to inspect and interact with an existing browser tab'
    );

    expect(exposed).toEqual([...CUA_DESKTOP_TOOL_NAMES, ...CUA_BROWSER_TOOL_NAMES].sort());
    expect(exposed).not.toContain('start_recording');
    expect(exposed).not.toContain('health_report');
  });

  it('adds recording and replay tools only when an explicit CUA request mentions trajectories', () => {
    const exposed = exposedCuaNames('Use trycua to record and replay a desktop trajectory');

    expect(exposed).toEqual([...CUA_DESKTOP_TOOL_NAMES, ...CUA_RECORDING_TOOL_NAMES].sort());
    expect(exposed).not.toContain('browser_navigate');
    expect(exposed).not.toContain('get_config');
  });

  it('adds cursor tools only when an explicit CUA request asks to control the agent cursor', () => {
    const exposed = exposedCuaNames(
      'Use CUA Driver to enable the agent cursor and move it inside the desktop window'
    );

    expect(exposed).toEqual([...CUA_DESKTOP_TOOL_NAMES, ...CUA_CURSOR_TOOL_NAMES].sort());
    expect(exposed).not.toContain('browser_navigate');
    expect(exposed).not.toContain('start_recording');
  });

  it('recognizes explicit cua_* tool aliases as CUA Driver intent', () => {
    const exposed = exposedCuaNames(
      'Call cua_get_window_state, cua_move_cursor, and cua_get_agent_cursor_state'
    );

    expect(exposed).toEqual([...CUA_DESKTOP_TOOL_NAMES, ...CUA_CURSOR_TOOL_NAMES].sort());
  });

  it('adds only the requested CUA maintenance tools for health, permissions, config, and updates', () => {
    const exposed = exposedCuaNames(
      'Use CUA Driver to inspect health and permissions, read config, and check for updates or install ffmpeg'
    );

    expect(exposed).toEqual(
      [
        ...CUA_DESKTOP_TOOL_NAMES,
        'check_for_update',
        'check_permissions',
        'get_config',
        'health_report',
        'install_ffmpeg',
        'set_config',
      ].sort()
    );
    expect(exposed).not.toContain('browser_navigate');
    expect(exposed).not.toContain('start_recording');
  });

  it('applies CUA slicing only to role-minted cua_ aliases', () => {
    expect(exposedCuaNames('CUA Driver desktop control')).toEqual(CUA_DESKTOP_TOOL_NAMES);
  });

  it.each([
    ['neutral', 'Answer this ordinary question'],
    ['browser', 'Use browser to click and screenshot this page'],
    ['network', 'Use curl to query the official website'],
  ] as const)('hides legacy CUA MCP aliases for %s routing', (_intent, message) => {
    const ordinary = [
      { name: 'mcp_cua-driver_get_window_state' },
      { name: 'mcp_cua-driver_click' },
      { name: 'mcp_computer-use_click' },
    ];

    expect(filterToolsForRequest(ordinary, { message, mode: 'code' })).toEqual([]);
  });

  it('slices legacy CUA MCP aliases only for an explicit CUA Driver request', () => {
    expect(
      exposedCuaNames('Use CUA Driver to control a desktop app window', 'mcp_cua-driver_')
    ).toEqual(CUA_DESKTOP_TOOL_NAMES);
  });

  it('does not expose browser tools for a missing request', () => {
    expect(shouldExposeBrowserToolsForRequest()).toBe(false);
  });

  it('keeps workspace searches local even though they contain a generic search verb', () => {
    const instruction = buildToolRoutingInstruction({
      message: '在当前项目里搜索 Hermes 相关代码',
      mode: 'code',
    });

    expect(instruction).toContain('not a browser task');
  });

  it('prioritizes explicit curl intent over generic website wording', () => {
    const instruction = buildToolRoutingInstruction({
      message: 'Use curl to check the official website',
      mode: 'code',
    });

    expect(instruction).toContain('run_commands');
    expect(instruction).toContain('curl');
  });

  it('requires an actual network attempt before reporting network failure', () => {
    const instruction = buildToolRoutingInstruction({
      message: '用 curl 查询官网并核对最新数据',
      mode: 'code',
    });

    expect(instruction).toContain('fetch_web_content');
    expect(instruction).toContain('run_commands');
    expect(instruction).toMatch(/only after|actual error/i);
  });

  it('does not label an ordinary neutral request as a workspace task', () => {
    const instruction = buildToolRoutingInstruction({
      message: '帮我回答这个问题',
      mode: 'chat',
    });

    expect(instruction).not.toContain('not a browser task');
  });

  it('tells external kernels to route code/log work through workspace tools', () => {
    const instruction = buildToolRoutingInstruction({
      message: '排查 Electron 日志和工具调用质量',
      mode: 'code',
    });

    expect(instruction).toContain('not a browser task');
    expect(instruction).toContain('file/search/command tools');
  });
});
