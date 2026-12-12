import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';

/**
 * 主界面颜色值契约（只读 source-contract）。
 * 27d329979 / 4333aca1e 有意采用 Alabaster / Sage Mist 与 Obsidian Teal；
 * 颜色断言锚定新主题，保留显式暗色与系统暗色各一份的约束。
 * 契约：docs/codex-alignment/2026-08-25-main-interface-appearance-contract.md §2.1
 * 复核对账：R1 逐字（Codex app-BY4JAmsE.css :root/.electron-dark 块全部暗色值），
 *           仅定位符从 --color-* 桥接为 NC --token 名（值级一致 R2）；
 *           ANSI 16 色 = Codex 同一 CSS file block 0 逐字（R1）。
 */

const REPO_ROOT = resolveRepoRoot(import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('暗色语义令牌 · Obsidian dark 块 + media 块各一份', () => {
  const css = readSource('src/index.css');
  const pairs: Array<[string, string]> = [
    ['--border', '--border: 0 0% 100% / 0.08;'],
    ['--border-subtle', '--border-subtle: 0 0% 100% / 0.068;'],
    ['--border-hairline', '--border-hairline: 0 0% 100% / 0.04;'],
    ['--control-bg', '--control-bg: 0 0% 100% / 0.05;'],
    ['--control-bg-hover', '--control-bg-hover: var(--accent) / 0.08;'],
    ['--control-bg-active', '--control-bg-active: var(--accent) / 0.12;'],
    ['--list-active', '--list-active: var(--accent) / 0.08;'],
    [
      '--surface-input-docked',
      '--surface-input-docked: from var(--oria-surface-composer) h s l / 0.94;',
    ],
    ['--terminal-bg', '--terminal-bg: 220 21.4286% 5.4902%;'],
    ['--terminal-border', '--terminal-border: 0 0% 100% / 0.07;'],
    ['--terminal-fg', '--terminal-fg: 0 0% 87.5%;'],
  ] as const;

  it.each(pairs)('%s 在 dark 与 media 两块各 1 处', (_name, literal) => {
    for (const selector of ["[data-mode='dark']", "[data-mode='auto']"]) {
      const block = css.slice(css.indexOf(selector)).split('}')[0];
      expect(countOccurrences(block, literal), selector).toBe(1);
    }
  });

  it('--blur-input 16px 覆盖全部 3 块（light/dark/media）', () => {
    expect(countOccurrences(css, '--blur-input: 16px;')).toBe(3);
  });
});

describe('Alabaster / Sage Mist light 块校准值', () => {
  const css = readSource('src/index.css');
  const singles: Array<[string, string]> = [
    ['--control-bg', '--control-bg: 216 8.8% 11.2% / 0.05;'],
    ['--control-bg-hover', '--control-bg-hover: var(--accent) / 0.07;'],
    ['--control-bg-active', '--control-bg-active: var(--accent) / 0.10;'],
    ['--list-active', '--list-active: var(--accent) / 0.08;'],
    ['--terminal-bg', '--terminal-bg: var(--z0);'],
    ['--terminal-fg', '--terminal-fg: 216 8.8% 11.2%;'],
  ] as const;

  it.each(singles)('%s 恰 1 处（light 块）', (_name, literal) => {
    const lightBlock = css.slice(css.indexOf("[data-mode='light']")).split('}')[0];
    expect(countOccurrences(lightBlock, literal)).toBe(1);
  });
});

describe('旧值回归防护（B2 替换前的非 Codex 值不得再出现）', () => {
  const css = readSource('src/index.css');
  const banned: Array<[string, string]> = [
    ['--control-bg 0.049', '--control-bg: 216 8.8% 11.2% / 0.049;'],
    ['--control-bg-hover 0.053', '--control-bg-hover: 216 8.8% 11.2% / 0.053;'],
    ['--control-bg-active 0.039', '--control-bg-active: 216 8.8% 11.2% / 0.039;'],
    ['media --border 0.25 旧值', '--border: 0 0% 100% / 0.25;'],
  ] as const;

  it.each(banned)('%s 已不存在', (_name, literal) => {
    expect(css).not.toContain(literal);
  });
});

describe('tailwind 映射 · list-active 令牌进 config', () => {
  it("'list-active': 'hsl(var(--list-active))' 已注册", () => {
    const config = readSource('tailwind.config.mjs');
    expect(config).toContain("'list-active': 'hsl(var(--list-active))'");
  });
});

describe('左侧边栏行选中态 · rowActive 用列表选中 5%（Codex rowActive），非按钮 12%', () => {
  it('rowActive = bg-list-active，不再用 bg-control-active', () => {
    const rail = readSource('src/widgets/codex-shell/ui/sidebarRail.ts');
    expect(rail).toContain("rowActive: 'bg-list-active text-text-100 shadow-control");
    expect(rail).not.toContain("rowActive: 'bg-control-active");
  });
});

describe('终端 ANSI 16 色（Codex app-BY4JAmsE.css block 0 逐字，R1）', () => {
  const theme = readSource('src/widgets/terminal/ui/TerminalView.tsx');
  const expected: Array<[string, string]> = [
    ['black', "'#fff'"],
    ['red', "'#f67576'"],
    ['green', "'#85df7b'"],
    ['yellow', "'#fa994c'"],
    ['blue', "'#3d8dff'"],
    ['magenta', "'#b06dff'"],
    ['cyan', "'#6dcbf4'"],
    ['white', "'#999'"],
    ['brightBlack', "'#000'"],
    ['brightRed', "'#f44a4c'"],
    ['brightGreen', "'#59d24e'"],
    ['brightYellow', "'#f87915'"],
    ['brightBlue', "'#006aff'"],
    ['brightMagenta', "'#9840ff'"],
    ['brightCyan', "'#20b8ff'"],
    ['brightWhite', "'#828282'"],
    ['selectionBackground', "'#ffffff1a'"],
  ] as const;

  it.each(expected)('%s = Codex 逐字值', (name, literal) => {
    expect(theme).toContain(`${name}: ${literal}`);
  });

  it('前色替换后的旧 ANSI 表不残留', () => {
    expect(theme).not.toContain("'#0b0d10'");
    expect(theme).not.toContain("'#ffd240'");
    expect(theme).not.toContain("'#d7dee8'");
    expect(theme).not.toContain('hsl(var(--accent) / 0.3)');
  });

  it('foreground/background 仍走 var 桥（--terminal-fg/--terminal-bg）', () => {
    expect(theme).toContain("foreground: 'hsl(var(--terminal-fg))'");
    expect(theme).toContain("background: 'hsl(var(--terminal-bg))'");
  });
});

// Shared aliases inherit the selected Oria palette in every color mode.
describe('shared palette aliases', () => {
  const css = readSource('src/index.css');
  it.each([
    '--t9: from var(--oria-text-primary) h s l;',
    '--surface-floating: from var(--oria-surface-floating) h s l / 0.94;',
  ])('%s is declared once at the shared root', (literal) => {
    const root = css.slice(css.indexOf(':root {')).split('}')[0];
    expect(countOccurrences(root, literal)).toBe(1);
  });
});
