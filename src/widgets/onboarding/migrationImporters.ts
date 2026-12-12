export interface MigrationImporter {
  id: string;
  name: string;
  nameZh: string;
  description: string;
  descriptionZh: string;
  imports: string[];
  importsZh: string[];
  configPaths: string[];
}

export const MIGRATION_IMPORTERS: MigrationImporter[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    nameZh: 'Claude Code',
    description: 'Import CLAUDE.md, settings, and memory from Claude Code.',
    descriptionZh: '导入 CLAUDE.md、设置和记忆文件。',
    imports: ['CLAUDE.md', 'Settings', 'Memory files'],
    importsZh: ['CLAUDE.md', '设置', '记忆文件'],
    configPaths: ['~/.claude/', '.claude/'],
  },
  {
    id: 'cursor',
    name: 'Cursor',
    nameZh: 'Cursor',
    description: 'Import Cursor rules and AI context.',
    descriptionZh: '导入 Cursor 规则和 AI 上下文。',
    imports: ['.cursorrules', 'AI context', 'Settings'],
    importsZh: ['.cursorrules', 'AI 上下文', '设置'],
    configPaths: ['.cursorrules', '.cursor/'],
  },
  {
    id: 'codex-cli',
    name: 'Codex CLI',
    nameZh: 'Codex CLI',
    description: 'Import Codex CLI instructions and configuration.',
    descriptionZh: '导入 Codex CLI 指令和配置。',
    imports: ['AGENTS.md', 'Instructions', 'Config'],
    importsZh: ['AGENTS.md', '指令', '配置'],
    configPaths: ['AGENTS.md', '~/.codex/'],
  },
  {
    id: 'openclaw-hermes',
    name: 'OpenClaw / Agent Workspace',
    nameZh: 'OpenClaw / Agent 工作区',
    description: 'Import agent rules, skills, and MCP configuration.',
    descriptionZh: '导入 Agent 规则、技能和 MCP 配置。',
    imports: ['Skills', 'Rules', 'MCP configs', 'Memory'],
    importsZh: ['技能', '规则', 'MCP 配置', '记忆'],
    configPaths: ['~/.openclaw/', '~/.hermes/'],
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    nameZh: 'Windsurf',
    description: 'Import Windsurf rules and global AI instructions.',
    descriptionZh: '导入 Windsurf 规则和全局 AI 指令。',
    imports: ['.windsurfrules', 'Global rules', 'Settings'],
    importsZh: ['.windsurfrules', '全局规则', '设置'],
    configPaths: ['.windsurfrules', '~/.codeium/windsurf/'],
  },
];
