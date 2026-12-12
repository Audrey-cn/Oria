import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { MentionItem } from '../../src/widgets/composer';
import { MentionDropdown } from '../../src/widgets/composer/ui/MentionDropdown';
import { CodexSessionIcon, sessionThemeIndex } from '../../src/shared/ui/CodexSessionIcon';
import { ProgressPopoverSectionView } from '../../src/widgets/codex-shell/ui/ProgressPopoverSectionView';
import { buildOriaCoreComposerMentions } from '../../src/modules/oria-shell/model/oriaCoreComposerMentions';
import type { ProgressPopoverRow } from '../../src/widgets/codex-shell/ui/ProgressSteps';

/**
 * B4 确定性会话图标契约（Codex mRa 镜像）。
 * 契约：docs/codex-alignment/2026-08-25-main-interface-appearance-contract.md
 *   D15：Codex 会话图标 = vRa[hRa(conversationId)] 的 28 对主题 svg（13 文件对 + 15 inline 对），
 *   <img class="size-3.5 shrink-0" (14px) alt="" draggable={false}>，随主题切换 dark/light 值。
 *   落点 ① agent 选择器（icon-xs=16px）/ ② 后台代理行（icon-2xs=14px）/ ③ tab strip。
 *   本批勘误：contract D15 原记「14 对」→ 实为 28 对（hash % 28）。
 * 复核对账：R1 逐字（hRa 哈希循环、img 属性、size-3.5/shrink-0 类、$ 溢出取模常量 2147483647）；
 *           R2 值级（56 个 svg 资产 = Codex 自带主题插画，来源标记于 CodexSessionIcon.tsx 头注）；
 *           缺口（tab strip 无 conversation-seed 语义 → 不绑定，见 CodexSessionIcon.tsx 头注）。
 */

const THEMES_DIR = resolve(import.meta.dirname, '../../src/assets/codex-session-themes');

function referenceHash(seed: string): number {
  let t = 0;
  for (let n = 0; n < seed.length; n += 1) t = (t * 31 + seed.charCodeAt(n)) % 2147483647;
  return t % 28;
}

describe('B4 会话图标 · hRa 哈希 R1 逐字锚（Codex bundle app-initial-DwVrCWuo.js）', () => {
  const source = readFileSync(
    resolve(import.meta.dirname, '../../src/shared/ui/CodexSessionIcon.tsx'),
    'utf8'
  );

  it('哈希循环逐字：(t * 31 + charCode) % 2147483647，再 % 注册表长度', () => {
    expect(source).toContain('(t * 31 + seed.charCodeAt(n)) % 2147483647');
    expect(source).toContain('return t % THEME_REGISTRY.length;');
  });

  it('img 逐字：size-3.5 默认 / shrink-0 / alt="" / draggable={false}；调用方 size 类覆盖（单一 size 类）', () => {
    expect(source).toContain("cn('size-3.5', className)");
    expect(source).toContain("cn('shrink-0', sizeClass)");
    expect(source).toContain('\\bsize-[\\d.]+');
    expect(source).toContain('alt=""');
    expect(source).toContain('draggable={false}');
  });

  it('主题选择 = isDarkTheme === true 当量（useTheme().resolved === "dark"）', () => {
    expect(source).toContain("useTheme().resolved === 'dark'");
  });

  it('文件头镜像标记（R3 头注约定）', () => {
    expect(source).toContain('镜像自 Codex v26.818.41509');
  });
});

describe('B4 会话图标 · 哈希行为（独立参照实现交叉验证）', () => {
  it.each(['', 'x', 'agent-42', 'subagent:8f3a-11', 'unused-run-1234567890abcdef'])(
    'seed %s → 与参照实现一致',
    (seed) => {
      expect(sessionThemeIndex(seed)).toBe(referenceHash(seed));
    }
  );

  it('返回值域 [0, 27]（vRa.length = 28）', () => {
    for (let i = 0; i < 200; i += 1) {
      const index = sessionThemeIndex(`seed-${i}`);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(28);
    }
  });
});

describe('B4 会话图标 · 资产集（56 svg = 28 对，Codex vRa 值级）', () => {
  const files = readdirSync(THEMES_DIR).filter((name) => name.endsWith('.svg'));
  const pairs = new Map<number, Set<string>>();
  for (const name of files) {
    const match = name.match(/^(\d+)-(dark|light)-/);
    expect(match, `文件名 ${name} 不匹配 NN-(dark|light)- 前缀`).toBeTruthy();
    const index = Number(match![1]);
    const modes = pairs.get(index) ?? new Set<string>();
    modes.add(match![2]);
    pairs.set(index, modes);
  }

  it('56 个文件（13 文件对 + 15 inline 对 → 28 对 × 2）', () => {
    expect(files).toHaveLength(56);
    expect(pairs.size).toBe(28);
  });

  it('注册表序 = NN 01..28 连续（vRa 序，hash 取模的序是承重序）', () => {
    expect([...pairs.keys()].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 28 }, (_, i) => i + 1)
    );
  });

  it('每对 dark/light 双齐全', () => {
    for (const [index, modes] of pairs) {
      expect(modes.has('dark'), `pair ${index} 缺 dark`).toBe(true);
      expect(modes.has('light'), `pair ${index} 缺 light`).toBe(true);
    }
  });

  it('每个 svg：`<svg` 开头、无 script/foreignObject/href/javascript（CSP 安全）', () => {
    for (const name of files) {
      const content = readFileSync(resolve(THEMES_DIR, name), 'utf8');
      expect(content.trimStart().startsWith('<svg'), name).toBe(true);
      expect(content, name).not.toMatch(/<script|foreignObject|href=|javascript:/i);
    }
  });
});

describe('B4 会话图标 · 渲染（SSR）', () => {
  /** vitest 将 ?url svg 以 data URI 内联；electron-vite assetsInlineLimit:0 为真实路径。两者皆可。 */
  function expectThemeSrc(html: string): void {
    const match = html.match(/src="([^"]+)"/);
    expect(match, '缺少 src').not.toBeNull();
    const src = match![1];
    expect(
      src.startsWith('data:image/svg+xml') || src.includes('codex-session-themes/'),
      `src 应为主题资产：${src.slice(0, 60)}`
    ).toBe(true);
  }

  it('CodexSessionIcon 渲染 <img size-3.5 shrink-0 alt="" draggable=false>，src 落到主题资产', () => {
    const html = renderToStaticMarkup(<CodexSessionIcon seed="agent-42" />);
    expect(html).toContain('shrink-0 size-3.5');
    expect(html).toContain('alt=""');
    expect(html).toContain('draggable="false"');
    expectThemeSrc(html);
  });

  it('提及菜单（落点 ①）：sub-agent 行带 iconSeed → icon-xs 当量 16px 主题图标；无 seed 行维持 lucide', () => {
    const items: MentionItem[] = [
      {
        id: 'agent:a',
        label: 'Agent A',
        category: 'sub-agent',
        iconSeed: 'profile-a',
      },
      { id: 'mcp:x', label: 'Server X', category: 'mcp' },
    ];
    const html = renderToStaticMarkup(
      <MentionDropdown
        visible
        items={items}
        selectedIndex={0}
        language="zh"
        onSelect={vi.fn()}
        onClose={vi.fn()}
        anchorRect={undefined}
      />
    );
    expectThemeSrc(html);
    expect(html).toContain('size-4 shrink-0');
    expect(html).toContain('data-mention-source="mcp"');
    expect(html).toMatch(/<svg/);
  });

  it('提及菜单来源（B4-1 生产者）：agent 行携带 iconSeed=profileId', () => {
    const items = buildOriaCoreComposerMentions(
      {
        agents: [{ profileId: 'prof-1', name: 'Worker', showProfileId: false }],
        apps: [],
        files: [],
        threads: [],
      },
      'zh'
    );
    expect(items[0].iconSeed).toBe('prof-1');
    expect(items[0].category).toBe('sub-agent');
  });

  it('后台代理行（落点 ②）：subagentId 行 → 14px 主题图标（icon-2xs 当量 + pointer-events-none）；avatarSeed-only 行维持头像圆', () => {
    const rows: ProgressPopoverRow[] = [
      { id: 'r1', title: 'Worker One', tone: 'running', icon: 'running', subagentId: 'sub-1' },
      { id: 'r2', title: 'Avatar Row', tone: 'complete', icon: 'check', avatarSeed: 'av-2' },
      { id: 'r3', title: 'Plain Row', tone: 'waiting', icon: 'attention' },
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
    expectThemeSrc(html);
    expect(html).toContain('pointer-events-none');
    expect(html).toContain('shrink-0 size-3.5 pointer-events-none');
    expect(html).toMatch(/aria-hidden="true"/);
  });
});
