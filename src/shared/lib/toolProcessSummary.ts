export type ToolProcessLanguage = 'zh' | 'en';

const toolActions = {
  read: { zh: ['阅读了', '正在阅读', '个文件'], en: ['Read', 'Reading', 'file'] },
  search: { zh: ['搜索了', '正在搜索', '次'], en: ['Searched', 'Searching', 'search'] },
  command: { zh: ['执行了', '正在运行', '条命令'], en: ['Ran', 'Running', 'command'] },
  edit: { zh: ['编辑了', '正在编辑', '个文件'], en: ['Edited', 'Editing', 'file'] },
  list: { zh: ['列出了', '正在列出', '处目录'], en: ['Listed', 'Listing', 'directory'] },
  tool: { zh: ['处理了', '正在处理', '步'], en: ['Completed', 'Working on', 'step'] },
} as const;

export type ToolProcessAction = keyof typeof toolActions;

export function toolProcessAction(name: string): ToolProcessAction {
  const normalized =
    name
      .trim()
      .toLowerCase()
      .split(/__|[.:/]/)
      .at(-1) ?? '';
  const verb = normalized.split(/[\s_-]/)[0];
  if (verb === 'read' || verb === 'view') return 'read';
  if (['search', 'grep', 'find', 'glob', 'rg'].includes(verb) || normalized === 'web_search')
    return 'search';
  if (
    ['terminal', 'bash', 'shell', 'exec', 'execute', 'command', 'run', 'powershell'].includes(verb)
  )
    return 'command';
  if (
    ['edit', 'write', 'patch', 'replace', 'update'].includes(verb) ||
    normalized === 'apply_patch'
  )
    return 'edit';
  if (['ls', 'list'].includes(verb)) return 'list';
  return 'tool';
}

export function formatToolProcessAction(
  action: ToolProcessAction,
  language: ToolProcessLanguage,
  count: number,
  running = false,
  target?: string
): string {
  const [done, active, unit] = toolActions[action][language];
  const verb = running ? active : done;
  if (target) return `${verb} ${target}`;
  if (language === 'zh') {
    if (action === 'command' && running && count === 1) return '正在运行命令';
    return `${verb} ${count} ${unit}`;
  }
  if (action === 'search')
    return `${running ? 'Running' : 'Ran'} ${count} search${count === 1 ? '' : 'es'}`;
  const plural = action === 'list' ? 'directories' : `${unit}s`;
  return `${verb} ${count} ${count === 1 ? unit : plural}`;
}

const KNOWN_TOOL_STEP_LABELS: Record<
  string,
  { zhDone: string; zhActive: string; enDone: string; enActive: string }
> = {
  oria_connectors_list: {
    zhDone: '检查了能力中心连接器',
    zhActive: '正在检查能力中心连接器',
    enDone: 'Checked connectors',
    enActive: 'Checking connectors',
  },
  manage_connections: {
    zhDone: '检查了连接器',
    zhActive: '正在检查连接器',
    enDone: 'Checked connectors',
    enActive: 'Checking connectors',
  },
  oria_settings_get: {
    zhDone: '查看了桌面设置',
    zhActive: '正在查看桌面设置',
    enDone: 'Read desktop settings',
    enActive: 'Reading desktop settings',
  },
  oria_settings_set: {
    zhDone: '更新了桌面设置',
    zhActive: '正在更新桌面设置',
    enDone: 'Updated desktop settings',
    enActive: 'Updating desktop settings',
  },
  tool_search: {
    zhDone: '查找了可用工具',
    zhActive: '正在查找可用工具',
    enDone: 'Searched available tools',
    enActive: 'Searching available tools',
  },
  tool_describe: {
    zhDone: '查看了工具说明',
    zhActive: '正在查看工具说明',
    enDone: 'Inspected tool details',
    enActive: 'Inspecting tool details',
  },
  skill_view: {
    zhDone: '查看了技能说明',
    zhActive: '正在查看技能说明',
    enDone: 'Viewed skill',
    enActive: 'Viewing skill',
  },
  skills_list: {
    zhDone: '查看了可用技能',
    zhActive: '正在查看可用技能',
    enDone: 'Listed skills',
    enActive: 'Listing skills',
  },
  memory: {
    zhDone: '访问了长期记忆',
    zhActive: '正在访问长期记忆',
    enDone: 'Accessed memory',
    enActive: 'Accessing memory',
  },
  session_search: {
    zhDone: '检索了历史会话',
    zhActive: '正在检索历史会话',
    enDone: 'Searched past chats',
    enActive: 'Searching past chats',
  },
  cronjob_manage: {
    zhDone: '管理了定时任务',
    zhActive: '正在管理定时任务',
    enDone: 'Managed scheduled tasks',
    enActive: 'Managing scheduled tasks',
  },
  message_agent: {
    zhDone: '协调了伙伴',
    zhActive: '正在协调伙伴',
    enDone: 'Coordinated with teammate',
    enActive: 'Coordinating with teammate',
  },
  delegate_task: {
    zhDone: '委派了子任务',
    zhActive: '正在委派子任务',
    enDone: 'Delegated subtask',
    enActive: 'Delegating subtask',
  },
  spawn_agent: {
    zhDone: '启动了协作者',
    zhActive: '正在启动协作者',
    enDone: 'Started teammate',
    enActive: 'Starting teammate',
  },
  desktop_preview: {
    zhDone: '打开了页面预览',
    zhActive: '正在打开页面预览',
    enDone: 'Opened preview',
    enActive: 'Opening preview',
  },
};

function shortNormalizedToolName(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .split(/(?:__|[.:/])/)
      .filter(Boolean)
      .at(-1) ?? ''
  ).replace(/[\s/-]+/g, '_');
}

function connectorHintFromInput(input?: Record<string, unknown>): string | undefined {
  if (!input) return undefined;
  if (typeof input.query === 'string' && input.query.trim()) return input.query.trim();
  if (Array.isArray(input.connectors) && input.connectors.length > 0) {
    const first = input.connectors[0];
    if (typeof first === 'string' && first.trim()) return first.trim();
    if (
      first &&
      typeof first === 'object' &&
      typeof (first as { name?: unknown }).name === 'string'
    ) {
      return (first as { name: string }).name.trim();
    }
  }
  return undefined;
}

/** Human-readable process label for semantic tools that would otherwise fall back to "1 step". */
export function describeToolStep(
  name: string,
  input: Record<string, unknown> | undefined,
  language: ToolProcessLanguage,
  running = false
): string | null {
  const raw = name.trim();
  if (!raw) return null;
  const short = shortNormalizedToolName(raw);

  if (short === 'tool_call' && Array.isArray(input?.calls) && input.calls.length > 0) {
    const first = input.calls[0];
    if (first && typeof first === 'object') {
      const innerName = (first as { name?: unknown }).name;
      const innerArgs = (first as { arguments?: unknown }).arguments;
      if (typeof innerName === 'string' && innerName.trim()) {
        const parsedArgs =
          innerArgs && typeof innerArgs === 'object' && !Array.isArray(innerArgs)
            ? (innerArgs as Record<string, unknown>)
            : undefined;
        const inner = describeToolStep(innerName, parsedArgs, language, running);
        if (inner) return inner;
      }
    }
  }

  const known = KNOWN_TOOL_STEP_LABELS[short];
  if (known) {
    const base =
      language === 'zh'
        ? running
          ? known.zhActive
          : known.zhDone
        : running
          ? known.enActive
          : known.enDone;
    if (short === 'oria_connectors_list' || short === 'manage_connections') {
      const target = connectorHintFromInput(input);
      return target ? `${base} · ${target}` : base;
    }
    if (
      short === 'tool_describe' &&
      Array.isArray(input?.names) &&
      typeof input.names[0] === 'string'
    ) {
      const target = input.names[0].trim();
      if (target) return `${base} · ${target}`;
    }
    if (short === 'tool_search' && typeof input?.query === 'string' && input.query.trim()) {
      return `${base} · ${input.query.trim()}`;
    }
    return base;
  }

  if (short.startsWith('browser_')) {
    return language === 'zh'
      ? running
        ? '正在浏览网页'
        : '浏览了网页'
      : running
        ? 'Browsing page'
        : 'Browsed page';
  }

  const mcpMatch = /^(?:mcp|connectors)__([^_][^]*?)__/i.exec(raw);
  if (mcpMatch?.[1]) {
    const server = mcpMatch[1].replace(/[-_]+/g, ' ').trim();
    if (server) {
      return language === 'zh'
        ? running
          ? `正在调用 ${server}`
          : `调用了 ${server}`
        : running
          ? `Calling ${server}`
          : `Called ${server}`;
    }
  }

  return null;
}
