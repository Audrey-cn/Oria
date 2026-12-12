import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';

/**
 * B3 圆角标尺 + 特效契约（只读 source-contract）。
 * 契约：docs/codex-alignment/2026-08-25-main-interface-appearance-contract.md
 *   §2.3 圆角标尺（D6）：xl 12 / 2xl 16 / 3xl 20 / 4xl 24。
 *   差表 D4 拖拽把手（§2.2 D4a 字面量）：1px 渐变线、默认隐藏 hover 显现。
 *   差表 D11/D17 顶部渐隐（_MainContentTopFade）：16px、z-20、滚动显现。
 *   差表 D9 菜单阴影（§2.1 shadow-application-menu）：0 4px 12px #0000006b → rgb 42%。
 * 复核对账：R2 值级（radius 取 Codex 标尺值；菜单阴影 alpha 0x6b/0xff=42% 折算）；
 *           R1 逐字（D4a 线类名 w-px/from-transparent/via-text/25/to-transparent/
 *           opacity-0 group-hover:opacity-100；via-text/25 → NC via-[hsl(var(--t9)/0.25)]
 *           单点适配——Codex 'text' 为单色键、NC 为 scale 对象）。
 */

const REPO_ROOT = resolveRepoRoot(import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

describe('D6 圆角标尺（tailwind.config.mjs，Codex 标尺值）', () => {
  const config = readSource('tailwind.config.mjs');

  it('xl 12 / 2xl 16 / 3xl 20 / 4xl 24', () => {
    expect(config).toContain("xl: '12px'");
    expect(config).toContain("'2xl': '16px'");
    expect(config).toContain("'3xl': '20px'");
    expect(config).toContain("'4xl': '24px'");
  });

  it('旧 tailwind 默认值（xl 14 / 2xl 18）不再存在于 config', () => {
    expect(config).not.toContain("xl: '14px'");
    expect(config).not.toContain("'2xl': '18px'");
  });

  it('lg 10px 保持（Codex --radius-lg = 10，既往战役已锚）', () => {
    expect(config).toContain("lg: '10px'");
  });
});

describe('D9 菜单阴影（Codex shadow-application-menu = 0 4px 12px #0000006b）', () => {
  const css = readSource('src/index.css');

  // 27d329979 adds a sage light shadow and a teal glow to both dark variants.
  it('--shadow-menu follows the light palette and preserves the dark 42% shadow with a teal glow', () => {
    const shadows = [
      ["[data-mode='light']", '0 4px 16px hsl(var(--accent) / 0.14)'],
      ["[data-mode='dark']", '0 4px 12px rgb(0 0 0 / 0.42), 0 0 20px hsl(var(--accent) / 0.05)'],
      ["[data-mode='auto']", '0 4px 12px rgb(0 0 0 / 0.42), 0 0 20px hsl(var(--accent) / 0.05)'],
    ];
    for (const [selector, shadow] of shadows) {
      const block = css.slice(css.indexOf(selector)).split('}')[0];
      expect(block.match(/--shadow-menu:/g), selector).toHaveLength(1);
      expect(block).toContain(`--shadow-menu: ${shadow};`);
    }
  });

  it('tailwind boxShadow 映射 menu', () => {
    const config = readSource('tailwind.config.mjs');
    expect(config).toContain("menu: 'var(--shadow-menu)'");
  });

  it('菜单浮层消费方改用 shadow-menu（ContextMenu / WorkspaceAddMenu / + 菜单）', () => {
    expect(readSource('src/shared/ui/ContextMenu.tsx')).toContain('shadow-menu');
    expect(readSource('src/widgets/codex-shell/ui/WorkspaceAddMenu.tsx')).toContain('shadow-menu');
    const strip = readSource('src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip.tsx');
    expect(strip).toContain('shadow-menu');
    expect(strip).not.toContain('shadow-popover');
  });
});

describe('D4 右栏拖拽把手（Codex D4a：1px 渐变线 hover 显现）', () => {
  const chrome = readSource('src/widgets/codex-shell/ui/WorkspaceResizeChrome.tsx');

  it('right 放置线 = w-px + 垂直渐变（t9@25%）+ opacity-0 group-hover:opacity-100', () => {
    expect(chrome).toContain(
      'h-full w-px bg-gradient-to-b from-transparent via-[hsl(var(--t9)/0.25)] to-transparent'
    );
    expect(chrome).toContain("'opacity-0 group-hover:opacity-100'");
  });

  it('resize 中保持 accent 实显（isResizing 分支）', () => {
    expect(chrome).toContain("'bg-none bg-accent/45 opacity-100'");
  });

  it('旧 3px 常显线不复存在', () => {
    expect(chrome).not.toContain('w-[3px]');
  });
});

describe('D11/D17 消息流顶部渐隐（Codex _MainContentTopFade：16px z-20 滚动显现）', () => {
  const list = readSource('src/modules/chat-shell/components/MessageList.tsx');

  it('ScrollFade edge=top size=16 挂在消息壳内', () => {
    expect(list).toContain('scrollTop > 0');
    expect(list).toContain('edge="top"');
    expect(list).toContain('size={16}');
    expect(list).toContain('zIndexClassName="z-20"');
  });

  it('可见性由 scrollTop 驱动（Codex 默认 opacity 0 滚动显现）', () => {
    expect(list).toContain('visible={scrollTop > 0}');
  });
});
