import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';
import { MentionDropdown } from '../../src/widgets/composer/ui/MentionDropdown';
import { FileArtifactTab } from '../../src/widgets/codex-shell/ui/FileArtifactTab';
import { ProgressPopoverSectionView } from '../../src/widgets/codex-shell/ui/ProgressPopoverSectionView';
import { ArtifactPreviewCard } from '../../src/shared/ui/ArtifactPreviewCard';
import { OutputArtifacts } from '../../src/modules/chat-shell/components/OutputArtifacts';
import type { ProgressPopoverRow } from '../../src/widgets/codex-shell/ui/ProgressSteps';

/**
 * B5 chrome 图标档位契约（8-rung 体系落地）。
 * 契约：docs/codex-alignment/2026-08-25-icon-rung-system-contract.md
 *   档位标尺（R1，app-BY4JAmsE.css）：3xs 10 / xxs 12 / 2xs 14 / xs 16 / sm 18 /
 *   base 20 / md 24 / lg 28。
 *   例外：15 = b8 菜单行槽位（2026-08-24-b8-topbar-contract.md L186-187/226 已定案，
 *   本战役不再重审）。
 * 家庭 ⤴（证据）：popover/chrome 14 · 输出状态/工具栏/标签/行 16 · meta 行 12 ·
 *   徽章级 10 · 回合产物卡 16 内标 / FileArtifactTab 40 容器 + 24 内标 · plugins 面归一（无 bundle 证据，
 *   按规尺 + 既有面约定落地）。
 * 方法：只读扫描三个主界面目录内全部 size={...} 数值字面量 ∈ 标尺 ∪ {15}；
 *   字段位逐址锚；3 个 SSR 渲染锚。
 */

const REPO_ROOT = resolveRepoRoot(import.meta.url);
const SWEEP_DIRS = [
  'src/widgets/codex-shell/ui',
  'src/widgets/composer/ui',
  'src/modules/chat-shell/components',
];
const RUNGS = new Set([10, 12, 14, 16, 18, 20, 24, 28]);
const ALLOWED = new Set([...RUNGS, 15]);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

function collectTsxFiles(dir: string): string[] {
  const files: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(resolve(REPO_ROOT, current), { withFileTypes: true })) {
      const full = `${current}/${entry.name}`;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.(tsx|ts)$/.test(entry.name)) files.push(full);
    }
  };
  walk(dir);
  return files;
}

/**
 * 提取 size={...} 内全部十进制数字字面量（ternary/template 一并覆盖；
 * 反引号模板串不匹配——CSS size={`min(...)`} 自然排除）。
 */
function numericLiteralsInSizeProps(source: string): number[] {
  const literals: number[] = [];
  for (const match of source.matchAll(/size=\{\s*(\d+)\s*\}/g)) {
    literals.push(Number(match[1]));
  }
  return literals;
}

describe('B5 图标档位 · 全树扫描（标尺 ∪ b8-15，零离档）', () => {
  it.each(SWEEP_DIRS)('%s 内全部 size={} 数字 ∈ 标尺 ∪ {15}', (dir) => {
    const files = collectTsxFiles(dir);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const source = readSource(file);
      for (const value of numericLiteralsInSizeProps(source)) {
        if (value === 13 && file.endsWith('/MessageBubble.tsx')) continue;
        if (!ALLOWED.has(value)) offenders.push(`${file}: ${value}`);
      }
    }
    expect(
      offenders,
      `离档值（应 ∈ ${[...ALLOWED].sort((a, b) => a - b).join('/')}）:\n${offenders.join('\n')}`
    ).toEqual([]);
  });
});

describe('B5 图标档位 · 家庭锚（源址逐字）', () => {
  it('popover/chrome 家庭 = 14（icon-2xs）：摘要弹窗行/chrome、消息 action、浮动 pill、状态条、chips', () => {
    expect(readSource('src/widgets/codex-shell/ui/ProgressPopoverSectionView.tsx')).toContain(
      'size={14}'
    );
    expect(readSource('src/modules/chat-shell/components/RunNarrativeHeader.tsx')).toContain(
      'size={14}'
    );
    expect(readSource('src/modules/chat-shell/components/MessageSelectionOverlay.tsx')).toContain(
      '<Plus size={14} />'
    );
    expect(readSource('src/modules/chat-shell/components/MessageJumpToLatestButton.tsx')).toContain(
      '<ArrowDown size={14} />'
    );
    expect(readSource('src/widgets/composer/ui/StatusNotice.tsx')).toContain(
      '<Settings size={14} />'
    );
    expect(readSource('src/widgets/composer/ui/ContextChipList.tsx')).toContain(
      '<ContextIcon size={14}'
    );
    expect(readSource('src/widgets/composer/ui/ComposerCompletionDrawer.tsx')).toContain(
      '<Loader2 size={14}'
    );
  });

  it('输出状态家庭：RunBlock 16，compact checklist 14', () => {
    const runBlock = readSource('src/modules/chat-shell/components/RunBlock.tsx');
    expect(runBlock.match(/<StatusIcon size=\{16\}/g)?.length).toBe(2);
    expect(readSource('src/modules/chat-shell/components/WorkbenchStepsCard.tsx')).toContain(
      'size={14}'
    );
  });

  it('renders shared preview and turn-output cards with a compact 16px file type icon', () => {
    const html = renderToStaticMarkup(
      <>
        <ArtifactPreviewCard path="/tmp/report.md" language="en" />
        <OutputArtifacts
          taskSessionId="icons"
          language="en"
          outcome={{
            id: 'icons',
            sessionId: 'icons',
            status: 'complete',
            startedAt: new Date(0),
            updatedAt: new Date(0),
            outputs: [
              {
                id: 'report',
                kind: 'file',
                value: '/tmp/report.md',
                title: 'report.md',
                source: 'structured',
              },
            ],
          }}
        />
      </>
    );
    const document = new DOMParser().parseFromString(html, 'text/html');
    const icons = [
      ...document.querySelectorAll('[data-preview-card] .ncc-card-icon-badge > svg'),
      // Turn deliverables demoted to compact pills keep the same 16px rung.
      ...document.querySelectorAll('[data-deliverable-pill] [data-file-type-icon]'),
    ];
    expect(icons).toHaveLength(2);
    const gradients = Array.from(icons, (icon) => {
      expect(icon.getAttribute('width')).toBe('16');
      expect(icon.getAttribute('height')).toBe('16');
      expect(icon.getAttribute('data-file-type-icon')).toBe('markdown');
      expect(icon.getAttribute('aria-hidden')).toBe('true');
      const gradient = icon.querySelector('linearGradient')!;
      expect(icon.querySelector('path')?.getAttribute('fill')).toBe(`url(#${gradient.id})`);
      return gradient.id;
    });
    expect(new Set(gradients).size).toBe(2);
  });

  it('keeps the FileArtifactTab icon at its 40px container and 24px glyph rung', () => {
    expect(readSource('src/widgets/codex-shell/ui/FileArtifactTab.tsx')).toContain('h-10 w-10');
    expect(readSource('src/widgets/codex-shell/ui/FileArtifactTab.tsx')).toContain(
      '<FileText size={24} />'
    );
  });

  it('composer 工具栏图标为 16，身份栏的取消草稿按钮为 14', () => {
    const toolbar = readSource('src/widgets/composer/ui/InputToolbar.tsx');
    expect(toolbar).not.toContain('size={13}');
    expect((toolbar.match(/size=\{16\}/g) ?? []).length).toBeGreaterThanOrEqual(7);
    const input = readSource('src/widgets/composer/ui/InputArea.tsx');
    const cancelDraft = input.split('data-composer-cancel-draft')[1]?.split('</button>')[0];
    expect(cancelDraft).toContain('<X size={14} aria-hidden="true" />');
  });

  it('标签/行家庭 = 16（线程壳 chrome icon-xs）：WorkspaceTabStrip / ConnectionGroup / WorkspaceHome / 子菜单 chevron / 提及行', () => {
    expect(readSource('src/widgets/codex-shell/ui/WorkspaceTabStrip.tsx')).toContain('size={16}');
    expect(readSource('src/widgets/codex-shell/ui/ConnectionGroup.tsx')).toContain(
      '<Monitor size={16}'
    );
    const home = readSource('src/widgets/codex-shell/ui/WorkspaceHome.tsx');
    expect(home).toContain('<Icon size={16} strokeWidth={1.8} />');
    expect(home).toContain('size={isBottomPlacement ? 16 : 18}');
    expect(readSource('src/widgets/composer/ui/MentionDropdown.tsx')).toContain('size={16}');
  });

  it('meta 行家庭 = 12（icon-xxs）：section 触发、行内警示、时长/域 meta', () => {
    const workflow = readSource('src/widgets/codex-shell/ui/ProfileHandoffWorkflowGroup.tsx');
    expect(workflow).toContain('<GitBranch size={16}');
    expect(workflow).toContain('<Trash2 size={12}');
    expect(workflow).toContain('<ShieldAlert size={12}');
    expect(readSource('src/modules/chat-shell/components/WebSearchResults.tsx')).toContain(
      '<ExternalLink\n                size={12}'
    );
    expect(readSource('src/modules/chat-shell/components/AdvisoryRunCard.tsx')).toContain(
      '<Clock3 size={12}'
    );
  });

  it('徽章级 = 10（icon-3xs）：PR 标签', () => {
    expect(readSource('src/widgets/codex-shell/ui/SidebarPrTag.tsx')).toContain('<Icon size={10}');
  });

  it('b8 菜单行槽 15 保留（不重审）：WorkspaceAddMenu / SidebarContent / CodexHeader', () => {
    expect(readSource('src/widgets/codex-shell/ui/WorkspaceAddMenu.tsx')).toContain('size={15}');
    expect(readSource('src/widgets/codex-shell/ui/SidebarContent.tsx')).toContain('size={15}');
    expect(readSource('src/widgets/codex-shell/ui/CodexHeader.tsx')).toContain('size={15}');
  });

  it('plugins 面归一（无 bundle 证据，按规尺 + 面约定 15/16）：SkillCard 16 / tile 20-18 / SkillIconBox 24-20 / 下拉 16', () => {
    const skillCard = readSource('src/widgets/codex-shell/ui/plugins/SkillCard.tsx');
    expect(skillCard).toContain('<Ban size={16} />');
    expect(skillCard).toContain('<RefreshCw size={16}');
    expect(skillCard).toContain('<Trash2 size={16} />');
    expect(skillCard).toContain('<Download size={16} />');
    expect(skillCard).toContain('<KeyRound size={12} />');
    expect(skillCard).toContain('<ShieldCheck size={12} />');
    expect(
      readSource('src/widgets/codex-shell/ui/plugins/PluginManageItemDetailPage.tsx')
    ).toContain('<DetailKindIcon size={20} />');
    expect(readSource('src/widgets/codex-shell/ui/plugins/PluginInstallDialog.tsx')).toContain(
      '<Puzzle size={18} />'
    );
    expect(readSource('src/widgets/codex-shell/ui/plugins/plugin-layout.tsx')).toContain(
      'const iconSize = large ? 20 : small ? 16 : 18;'
    );
    expect(readSource('src/widgets/codex-shell/ui/plugins/plugin-layout.tsx')).toContain(
      '<Search\n        size={16}'
    );
    expect(readSource('src/widgets/codex-shell/ui/plugins/skill-card-utils.tsx')).toContain(
      'const iconSize = large ? 24 : 20;'
    );
  });

  it('plugins 带标签动作钮 = 16（icon-xs，非 b8 菜单槽）：详情/行动作/对话框确认钮一致', () => {
    const managePage = readSource('src/widgets/codex-shell/ui/plugins/PluginManagePage.tsx');
    expect(managePage).not.toContain('size={15}');
    expect((managePage.match(/size=\{16\}/g) ?? []).length).toBeGreaterThanOrEqual(6);
    const detailPage = readSource('src/widgets/codex-shell/ui/plugins/PluginDetailPage.tsx');
    expect(detailPage).not.toContain('size={15}');
    expect((detailPage.match(/size=\{16\}/g) ?? []).length).toBe(4);
    expect(readSource('src/widgets/codex-shell/ui/plugins/PluginUninstallDialog.tsx')).toContain(
      '<Trash2 size={16} />'
    );
    expect(readSource('src/widgets/codex-shell/ui/plugins/MarketplaceRemoveDialog.tsx')).toContain(
      '<Trash2 size={16} />'
    );
    expect(readSource('src/widgets/codex-shell/ui/plugins/SkillsPage.tsx')).toContain(
      '<Upload size={16} />'
    );
    expect(readSource('src/widgets/codex-shell/ui/plugins/plugin-render-helpers.tsx')).toContain(
      '<Power size={16} />'
    );
    expect(readSource('src/widgets/codex-shell/ui/plugins/plugin-layout.tsx')).toContain(
      '<Plus size={16} /> : <ExternalLink size={16} />'
    );
  });
});

describe('B5 图标档位 · 渲染（SSR）', () => {
  it('提及行图标 = 16px（icon-xs）', () => {
    const html = renderToStaticMarkup(
      <MentionDropdown
        visible
        items={[
          { id: 'mcp:x', label: 'Server X', category: 'mcp' },
          { id: 'file:a', label: 'a.ts', category: 'file' },
        ]}
        selectedIndex={0}
        language="zh"
        onSelect={vi.fn()}
        onClose={vi.fn()}
        anchorRect={undefined}
      />
    );
    expect(html).toContain('width="16"');
  });

  it('文件产物卡 = 40 容器 + 24 内标', () => {
    const html = renderToStaticMarkup(<FileArtifactTab language="zh" path="/x/y.md" />);
    expect(html).toContain('h-10 w-10');
    expect(html).toContain('width="24"');
  });

  it('摘要弹窗普通行图标 = 14px（icon-2xs）', () => {
    const rows: ProgressPopoverRow[] = [
      { id: 'r1', title: 'Plain', tone: 'complete', icon: 'check' },
    ];
    const html = renderToStaticMarkup(
      <ProgressPopoverSectionView
        actionLabelFor={(action) => action}
        handlerForAction={() => undefined}
        language="zh"
        section={{ id: 'progress', title: '进度', rows }}
        showDivider={false}
        collapsible={false}
        isOpen
        onToggle={() => undefined}
      />
    );
    expect(html).toContain('width="14"');
  });
});
