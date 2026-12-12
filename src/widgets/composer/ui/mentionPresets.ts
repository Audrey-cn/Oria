import type { AppSettings } from '../../../types';
import type { MentionItem } from './MentionDropdown';

/**
 * Deterministic baseline @-mention items.
 *
 * These map to Context Engine sources the runtime already understands
 * (project rules, recent files, git diff, terminal output). The dropdown is
 * fully source-aware (skill / plugin / mcp / tool / file / context), so live
 * skill / MCP / plugin / tool entries can be merged in later by the
 * MCP-config and Skills-import tasks without touching the UI.
 */
export function buildComposerMentionItems(
  language: AppSettings['language'],
  _hasProject = false
): MentionItem[] {
  const zh = language === 'zh';
  return [
    {
      id: 'ctx:instructions',
      label: zh ? '项目规则' : 'Project Instructions',
      description: zh ? '项目级规则与上下文' : 'Project-level rules and context',
      category: 'context',
    },
    {
      id: 'ctx:recent-files',
      label: zh ? '最近文件' : 'Recent Files',
      description: zh ? '最近编辑的项目文件' : 'Recently edited project files',
      category: 'context',
    },
    {
      id: 'ctx:git-diff',
      label: zh ? 'Git 变更' : 'Git Diff',
      description: zh ? '当前未提交的改动' : 'Current uncommitted changes',
      category: 'context',
    },
    {
      id: 'ctx:terminal-output',
      label: zh ? '终端输出' : 'Terminal Output',
      description: zh ? '最近一次终端会话输出' : 'Latest terminal session output',
      category: 'context',
    },
  ];
}
