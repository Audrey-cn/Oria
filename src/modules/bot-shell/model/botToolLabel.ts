import { toolProcessAction } from '@/shared/lib/toolProcessSummary';
import type { BotLanguage } from './types';

const TOOL_NAMES: Record<string, Record<BotLanguage, string>> = {
  tool_search: { zh: '查找工具', en: 'Find tools' },
  skill_view: { zh: '查看技能', en: 'View skill' },
  terminal: { zh: '终端', en: 'Terminal' },
  exec_command: { zh: '执行命令', en: 'Run command' },
  read_file: { zh: '读取文件', en: 'Read file' },
  write_file: { zh: '写入文件', en: 'Write file' },
  edit_file: { zh: '编辑文件', en: 'Edit file' },
  apply_patch: { zh: '修改文件', en: 'Edit files' },
  web_search: { zh: '网页搜索', en: 'Web search' },
  search: { zh: '搜索', en: 'Search' },
  browser_navigate: { zh: '浏览网页', en: 'Browse page' },
  screenshot: { zh: '查看截图', en: 'View screenshot' },
  delegate_task: { zh: '委派任务', en: 'Delegate task' },
  spawn_agent: { zh: '启动协作者', en: 'Start teammate' },
};

/** Backend namespaces and separators are not useful tool labels in a conversation. */
export function botToolLabel(name: string, language: BotLanguage): string {
  const short =
    name
      .trim()
      .split(/(?:__|\.)/)
      .filter(Boolean)
      .at(-1) ?? '';
  const normalized = short.toLowerCase().replace(/[\s/-]+/g, '_');
  const known = TOOL_NAMES[normalized]?.[language];
  if (known) return known;
  const action = toolProcessAction(name);
  if (action === 'read') return TOOL_NAMES.read_file[language];
  if (action === 'search') return TOOL_NAMES.search[language];
  if (action === 'command') return TOOL_NAMES.exec_command[language];
  if (action === 'edit') return TOOL_NAMES.edit_file[language];
  if (action === 'list') return language === 'zh' ? '列出文件' : 'List files';
  return language === 'zh' ? '工具步骤' : 'Tool step';
}
