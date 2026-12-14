export interface ComposerSlashCommandItem {
  command: string;
  description: string;
  category: string;
  kind: 'command' | 'skill';
}

const hiddenCommands = new Set([
  '/redraw',
  '/prompt',
  '/topic',
  '/statusbar',
  '/battery',
  '/indicator',
  '/pet',
  '/hatch',
  '/wake',
  '/start',
  '/sethome',
  '/egress',
  '/codex-runtime',
  '/footer',
  '/timestamps',
  // Upstream Hermes CLI / Nous Portal commands managed natively by Oria Desktop:
  '/skin',
  '/update',
  '/subscription',
  '/upgrade',
  '/login',
  '/topup',
  '/debug',
  '/platforms',
  '/platform',
  '/gateway',
]);

const featured = [
  ['/plan', '先生成实现计划，不直接改动代码', 'Draft an implementation plan before making changes'],
  [
    '/review',
    '独立审查当前改动、PR 或文档质量',
    'Run an independent review of current changes or docs',
  ],
  [
    '/compress',
    '压缩当前对话上下文，释放窗口空间',
    'Compact conversation context to free up window space',
  ],
  ['/diff', '查看当前工作区的 Git 变更摘要', 'Inspect git changes in the active workspace'],
  [
    '/goal',
    '设定持续推进的目标，直到验收完成',
    'Set a standing goal to pursue across turns until done',
  ],
  ['/memory', '查看或管理长期记忆写入', 'Review and manage long-term memory entries'],
  [
    '/init',
    '扫描仓库并生成或更新项目指南 AGENTS.md',
    'Scan the repo to create or update AGENTS.md',
  ],
  ['/skills', '浏览、搜索或管理可用技能', 'Browse, search, or manage available skills'],
] as const;

export const DESKTOP_FEATURED_SLASH_COMMANDS: ComposerSlashCommandItem[] = featured.map(
  ([command, , description]) => ({ command, description, category: 'Featured', kind: 'command' })
);

const zhDescriptions: Readonly<Record<string, string>> = {
  '/new': '开始一个新会话',
  '/clear': '清屏并开始新会话',
  '/model': '查看或切换当前模型',
  '/reasoning': '调整推理强度和显示方式',
  '/fast': '查看或切换快速模式',
  '/approvals': '查看或设置危险命令的审批模式',
  '/voice': '开启或关闭语音模式',
  '/tools': '查看、启用或停用工具',
  '/learn': '从资料或当前对话提炼可复用技能',
  '/cron': '查看或管理定时任务',
  '/browser': '连接浏览器以使用浏览器工具',
  '/plugins': '查看已安装的插件及其状态',
  '/status': '查看会话、模型和用量状态',
  '/context': '查看上下文窗口的用量明细',
  '/rollback': '查看或恢复文件系统检查点',
  '/worktree': '查看、创建或清理 Git 工作树',
  '/branch': '从当前会话创建分支',
  '/bg': '在独立的后台会话中运行提示',
  '/btw': '追问当前对话，不打断正在进行的任务',
  '/steer': '在下一次工具调用后补充指令',
  '/queue': '将提示加入队列，或管理待处理提示',
  '/undo': '回退指定轮次并重新输入',
  '/retry': '重新发送上一条消息',
  '/save': '将当前对话导出为 JSON、Markdown 或 HTML',
  '/history': '查看当前会话的对话历史',
  '/help': '查看命令帮助或按关键词查找命令',
  '/commands': '浏览所有可用命令和技能',
  '/reload-mcp': '从配置重新加载 MCP 服务器',
  '/reload-skills': '重新扫描已安装的技能',
  '/loop': '在当前会话中按间隔重复运行提示',
  '/refine': '回顾当前对话，将经验保存为记忆或技能',
  '/moa': '通过多智能体预设运行一次提示',
  '/stop': '停止正在运行的后台进程',
  '/pause': '暂停全局新任务，用 /pause off 恢复',
};

const zhCategories = new Map([
  ['Session', '会话'],
  ['Configuration', '配置'],
  ['Tools & Skills', '工具与技能'],
  ['Info', '信息'],
  ['User commands', '自定义命令'],
  ['Plugin commands', '插件命令'],
  ['Skill', '技能'],
  ['Skills', '技能'],
]);

export function curateDesktopSlashCommands(
  commands: ComposerSlashCommandItem[],
  language: 'zh' | 'en'
): ComposerSlashCommandItem[] {
  const available = new Map<string, ComposerSlashCommandItem>();
  for (const item of commands) {
    const name = item.command.toLowerCase();
    if (!hiddenCommands.has(name) && !available.has(name)) available.set(name, item);
  }

  const promoted: ComposerSlashCommandItem[] = [];
  for (const [name, zh, en] of featured) {
    const item = available.get(name);
    if (item?.kind !== 'command') continue;
    promoted.push({
      ...item,
      description: language === 'zh' ? zh : en,
      category: language === 'zh' ? '常用' : 'Featured',
    });
    available.delete(name);
  }

  return [
    ...promoted,
    ...Array.from(available, ([name, item]) =>
      language === 'en'
        ? item
        : {
            ...item,
            description:
              item.kind === 'command'
                ? (zhDescriptions[name] ?? item.description)
                : item.description,
            category: zhCategories.get(item.category) ?? item.category,
          }
    ),
  ];
}
