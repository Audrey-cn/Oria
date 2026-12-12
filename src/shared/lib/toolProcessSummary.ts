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
