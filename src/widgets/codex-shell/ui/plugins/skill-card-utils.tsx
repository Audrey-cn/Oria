/**
 * Shared primitives for the Skills page: derived API types, icon mapping,
 * formatters, tag styles and i18n copy. Consumed by SkillCard and SkillDetail.
 */

import {
  BookOpen,
  Box,
  CheckCircle2,
  Code2,
  Database,
  Download,
  FileCode2,
  FileText,
  FolderGit2,
  Globe,
  Image,
  Layers,
  Palette,
  Pencil,
  Puzzle,
  ScanEye,
  SearchCode,
  Server,
  Shield,
  Sparkles,
  Terminal,
  Wrench,
  Zap,
} from 'lucide-react';
import type { LucideProps } from 'lucide-react';
import type { SkillEntry } from './skill-page-utils';

export type SkillMarketplaceItem = Awaited<
  ReturnType<NonNullable<NonNullable<Window['electronAPI']['skill']>['listMarketplace']>>
>['skills'][number];

export type InstalledSkillRecord = Awaited<
  ReturnType<NonNullable<NonNullable<Window['electronAPI']['skill']>['listInstalledRecords']>>
>[number];

export function formatCount(value: number) {
  if (value >= 10000) return `${(value / 10000).toFixed(1)}w`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

export function formatScope(
  scope: InstalledSkillRecord['scope'],
  copy: ReturnType<typeof skillsPageCopy>
) {
  if (scope === 'workspace') return copy.project;
  if (scope === 'session') return copy.chat;
  return copy.global;
}

export function formatSource(
  source: InstalledSkillRecord['source'],
  copy: ReturnType<typeof skillsPageCopy>
) {
  return source === 'skillhub' ? 'SkillHub' : copy.local;
}

export function matchesQuery(parts: Array<string | null | undefined>, query: string) {
  if (!query.trim()) return true;
  const normalized = query.trim().toLowerCase();
  return parts.some((part) => part?.toLowerCase().includes(normalized));
}

/* ─── Skill icon color mapping ─── */

export interface SkillIconDef {
  Icon: React.ComponentType<LucideProps>;
  bg: string;
}

export function getSkillIcon(skill: SkillEntry | SkillMarketplaceItem): SkillIconDef {
  const name = skill.name.toLowerCase();

  if (name.includes('pdf') || name.includes('document'))
    return { Icon: FileText, bg: 'bg-rose-500/10' };
  if (name.includes('playwright') || name.includes('browser'))
    return { Icon: Globe, bg: 'bg-blue-500/10' };
  if (name.includes('image') || name.includes('gen')) return { Icon: Image, bg: 'bg-pink-500/10' };
  if (name.includes('openai') || name.includes('docs'))
    return { Icon: BookOpen, bg: 'bg-emerald-500/10' };
  if (name.includes('plugin') && name.includes('creat'))
    return { Icon: Puzzle, bg: 'bg-amber-500/10' };
  if (name.includes('skill') && name.includes('creat'))
    return { Icon: Pencil, bg: 'bg-amber-500/10' };
  if (name.includes('skill') && name.includes('install'))
    return { Icon: Download, bg: 'bg-violet-500/10' };
  if (name.includes('chrome')) return { Icon: Globe, bg: 'bg-sky-500/10' };
  if (name.includes('computer')) return { Icon: Box, bg: 'bg-violet-500/10' };
  if (name.includes('code') || name.includes('review'))
    return { Icon: SearchCode, bg: 'bg-blue-500/10' };
  if (name.includes('database') || name.includes('db') || name.includes('data'))
    return { Icon: Database, bg: 'bg-green-500/10' };
  if (name.includes('securit') || name.includes('auth'))
    return { Icon: Shield, bg: 'bg-rose-500/10' };
  if (name.includes('api') && name.includes('doc'))
    return { Icon: FileCode2, bg: 'bg-amber-500/10' };
  if (name.includes('perform')) return { Icon: Zap, bg: 'bg-purple-500/10' };
  if (name.includes('test')) return { Icon: CheckCircle2, bg: 'bg-green-500/10' };
  if (name.includes('deploy')) return { Icon: FolderGit2, bg: 'bg-blue-500/10' };
  if (name.includes('accessib')) return { Icon: ScanEye, bg: 'bg-purple-500/10' };
  if (name.includes('i18n') || name.includes('translat'))
    return { Icon: Globe, bg: 'bg-amber-500/10' };
  if (name.includes('style') || name.includes('lint'))
    return { Icon: Palette, bg: 'bg-neutral-500/10' };
  if (name.includes('reason') || name.includes('think'))
    return { Icon: Sparkles, bg: 'bg-violet-500/10' };
  if (name.includes('pair') || name.includes('programmer'))
    return { Icon: Code2, bg: 'bg-violet-500/10' };
  if (name.includes('terminal') || name.includes('shell') || name.includes('command'))
    return { Icon: Terminal, bg: 'bg-neutral-500/10' };
  if (name.includes('server') || name.includes('mcp'))
    return { Icon: Server, bg: 'bg-emerald-500/10' };
  if (name.includes('workflow') || name.includes('pipeline'))
    return { Icon: Layers, bg: 'bg-blue-500/10' };
  if (name.includes('file') || name.includes('read') || name.includes('write'))
    return { Icon: FileText, bg: 'bg-sky-500/10' };
  if (name.includes('tool') || name.includes('util'))
    return { Icon: Wrench, bg: 'bg-neutral-500/10' };

  return { Icon: Zap, bg: 'bg-violet-500/10' };
}

const SKILL_ICON_COLOR: Record<string, string> = {
  'bg-rose-500/10': 'text-rose-500',
  'bg-blue-500/10': 'text-blue-500',
  'bg-pink-500/10': 'text-pink-500',
  'bg-emerald-500/10': 'text-emerald-500',
  'bg-amber-500/10': 'text-amber-500',
  'bg-violet-500/10': 'text-violet-500',
  'bg-sky-500/10': 'text-sky-500',
  'bg-green-500/10': 'text-green-500',
  'bg-purple-500/10': 'text-purple-500',
  'bg-neutral-500/10': 'text-neutral-500',
};

export function SkillIconBox({ icon, large = false }: { icon: SkillIconDef; large?: boolean }) {
  const size = large ? 'h-11 w-11' : 'h-10 w-10';
  const iconSize = large ? 24 : 20;
  const textColor = SKILL_ICON_COLOR[icon.bg] ?? 'text-violet-500';
  const IconComp = icon.Icon;

  return (
    <div
      className={`flex shrink-0 items-center justify-center rounded-[10px] ${size} ${icon.bg} ${textColor}`}
    >
      <IconComp size={iconSize} strokeWidth={1.8} />
    </div>
  );
}

/* ─── Shared tag styles ─── */

export const TAG_BASE =
  'inline-flex shrink-0 items-center gap-1 rounded-md border border-border-subtle px-2 py-1 text-[12px] font-medium text-text-500';

/* ─── i18n copy ─── */

export function skillsPageCopy(language: string) {
  if (language.toLowerCase().startsWith('zh')) {
    return {
      addLocal: '添加本地',
      adjustSearchScope: '请调整搜索或范围筛选。',
      apiKey: 'API 密钥',
      browseTitle: '让 Oria 按你的方式工作',
      chat: '对话',
      choose: '选择',
      create: '创建',
      createPlugin: '创建插件',
      createSkill: '创建技能',
      createOrAddSkill: '创建技能，或添加到你的 Oria 技能文件夹。',
      confirmRemoveSkill: (name: string) => `确定要删除技能“${name}”吗？`,
      controlledByPlugin: (name: string) => `由 ${name} 控制`,
      disable: '停用',
      disabled: '已停用',
      downloads: (count: string) => `${count} 次下载`,
      dropLocalSkill: '把 .zip、文件夹或 SKILL.md 拖到这里，或选择文件。',
      dropLocalSkillDesktopOnly: '请在桌面应用中拖入本地 .zip、文件夹或 SKILL.md。',
      enabled: '已启用',
      enable: '启用',
      failedInstall: (name: string) => `安装 ${name} 失败`,
      failedInstallLocalSkill: '安装本地技能失败',
      failedLoadSkillHub: '加载 SkillHub 失败',
      failedLoadSkills: '加载技能失败',
      failedRemoveSkill: '移除技能失败',
      failedToggleSkill: '更新技能状态失败',
      failedUpdateSkill: '更新技能失败',
      failedSelectLocalSkill: '选择本地技能失败',
      global: '全局',
      install: '安装',
      installing: '安装中',
      installFromLocal: '从本地安装',
      installFromLocalPackage: '从本地包安装',
      installed: '已安装',
      local: '本地',
      localInstallDesktopOnly: '本地技能安装仅在桌面应用中可用。',
      manage: '管理',
      marketplaceSkillsAppear: '当市场源可访问时，技能会显示在这里。',
      newSkill: '新建技能',
      noSkillHubResults: '没有 SkillHub 结果',
      noSkillsFound: '未找到技能',
      noSkillsMatch: '没有符合筛选条件的技能',
      plugins: '插件',
      project: '项目',
      recommended: '推荐',
      recommendedAppear: '有可推荐技能时会显示在这里。',
      refresh: '刷新',
      refreshing: '刷新中',
      refreshToUseNewSkills: '刷新后使用新技能',
      remove: '删除',
      searchSkillHub: '搜索 SkillHub',
      searchSkills: '搜索技能',
      skill: '技能',
      skillHubDesktopOnly: 'SkillHub 安装仅在桌面应用中可用。',
      skillHubEmpty: 'SkillHub 暂无内容',
      skillHubMarketplace: 'SkillHub 市场',
      skills: '技能',
      stars: (count: number) => `${count} 星标`,
      tryDifferentKeyword: '请尝试其他关键词，或清空搜索。',
      update: '更新',
      updating: '更新中',
    };
  }
  return {
    addLocal: 'Add local',
    adjustSearchScope: 'Try adjusting your search or scope filters.',
    apiKey: 'API Key',
    browseTitle: 'Make Oria work your way',
    chat: 'Chat',
    choose: 'Choose',
    create: 'Create',
    createPlugin: 'Create plugin',
    createSkill: 'Create skill',
    createOrAddSkill: 'Create a skill or add one to your Oria skills folder.',
    confirmRemoveSkill: (name: string) => `Delete skill "${name}"?`,
    controlledByPlugin: (name: string) => `Controlled by ${name}`,
    disable: 'Disable',
    disabled: 'Disabled',
    downloads: (count: string) => `${count} downloads`,
    dropLocalSkill: 'Drop a .zip, folder, or SKILL.md here, or choose a file.',
    dropLocalSkillDesktopOnly: 'Drop a local .zip, folder, or SKILL.md from the desktop app.',
    enabled: 'Enabled',
    enable: 'Enable',
    failedInstall: (name: string) => `Failed to install ${name}`,
    failedInstallLocalSkill: 'Failed to install local skill',
    failedLoadSkillHub: 'Failed to load SkillHub',
    failedLoadSkills: 'Failed to load skills',
    failedRemoveSkill: 'Failed to remove skill',
    failedToggleSkill: 'Failed to update skill state',
    failedUpdateSkill: 'Failed to update skill',
    failedSelectLocalSkill: 'Failed to select local skill',
    global: 'Global',
    install: 'Install',
    installing: 'Installing',
    installFromLocal: 'Install from local',
    installFromLocalPackage: 'Install from local package',
    installed: 'Installed',
    local: 'Local',
    localInstallDesktopOnly: 'Local skill install is only available in the desktop app.',
    manage: 'Manage',
    marketplaceSkillsAppear: 'Marketplace skills will appear here when the source is reachable.',
    newSkill: 'New skill',
    noSkillHubResults: 'No SkillHub results',
    noSkillsFound: 'No skills found',
    noSkillsMatch: 'No skills match your filters',
    plugins: 'Plugins',
    project: 'Project',
    recommended: 'Recommended',
    recommendedAppear: 'Recommended skills will appear here when available.',
    refresh: 'Refresh',
    refreshing: 'Refreshing',
    refreshToUseNewSkills: 'Refresh to use new skill(s)',
    remove: 'Delete',
    searchSkillHub: 'Search SkillHub',
    searchSkills: 'Search skills',
    skill: 'skill',
    skillHubDesktopOnly: 'SkillHub install is only available in the desktop app.',
    skillHubEmpty: 'SkillHub is empty',
    skillHubMarketplace: 'SkillHub marketplace',
    skills: 'Skills',
    stars: (count: number) => `${count} stars`,
    tryDifferentKeyword: 'Try a different keyword or clear the search.',
    update: 'Update',
    updating: 'Updating',
  };
}

export type SkillsPageCopy = ReturnType<typeof skillsPageCopy>;
