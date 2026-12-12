import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';

const REPO_ROOT = resolveRepoRoot(import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

describe('滚动条层 0 · 全局规则废除（Codex 无全局 webkit 滚动条样式）', () => {
  const css = readSource('src/index.css');

  it('不存在全局 *::-webkit-scrollbar 宽度规则', () => {
    expect(css).not.toContain('*::-webkit-scrollbar');
  });

  it('不存在已删除的 --scrollbar-* 令牌', () => {
    expect(css).not.toContain('--scrollbar-thumb');
    expect(css).not.toContain('--scrollbar-track');
  });
});

describe('Auto-hiding scrollbars', () => {
  const css = readSource('src/index.css');

  it('shares transparent scrollbar styles across ordinary scroll areas', () => {
    expect(css).toMatch(
      /:where\([\s\S]*?\.overflow-y-auto,[\s\S]*?\.scrollbar-auto-hide,[\s\S]*?\) \{\s*scrollbar-width: thin;\s*scrollbar-color: transparent transparent;/
    );
    expect(css).toMatch(/::-webkit-scrollbar \{\s*width: 6px;\s*height: 6px;/);
  });

  it('reveals the thumb on scroll activity or while dragging it', () => {
    expect(css).toContain('&[data-scrolling="true"]::-webkit-scrollbar-thumb,');
    expect(css).toContain('&::-webkit-scrollbar-thumb:active');
    expect(css).not.toContain('.overflow-y-auto:hover');
    expect(css).not.toContain('.overflow-y-auto:active');
  });
});

describe('滚动条层 2 · 隐藏工具保留', () => {
  const css = readSource('src/index.css');

  it('hide-scrollbar 与 scrollbar-hide 共享隐藏规则（scrollbar-width: none + webkit display:none）', () => {
    expect(css).toContain('.scrollbar-hide,');
    expect(css).toContain('.hide-scrollbar {');
    expect(css).toContain('  -ms-overflow-style: none;');
    expect(css).toContain('  scrollbar-width: none;');
    expect(css).toContain('.scrollbar-hide::-webkit-scrollbar,');
    expect(css).toContain('.hide-scrollbar::-webkit-scrollbar {');
    expect(css).toContain('  display: none;');
  });

  it('[data-codex-manage-tabs] 隐藏规则保留', () => {
    expect(css).toContain('[data-codex-manage-tabs] {');
  });
});

describe('滚动条层 3 · 终端常显 10px（Codex terminal-panel CSS 镜像）', () => {
  const css = readSource('src/index.css');

  it('xterm-viewport 默认 thumb=border / track=终端背景', () => {
    expect(css).toContain('[data-terminal-view] .xterm-viewport {');
    expect(css).toContain('scrollbar-color: var(--border-default) hsl(var(--terminal-bg));');
  });

  it('xterm-viewport hover/active → border-strong', () => {
    expect(css).toContain('[data-terminal-view] .xterm-viewport:hover,');
    expect(css).toContain('scrollbar-color: hsl(var(--border-hairline)) hsl(var(--terminal-bg));');
  });

  it('webkit 10px 常显 + thumb hover/active 变深 + track/corner=终端背景', () => {
    expect(css).toContain('[data-terminal-view] .xterm-viewport::-webkit-scrollbar {');
    expect(css).toContain('width: 10px;');
    expect(css).toContain('[data-terminal-view] .xterm-viewport::-webkit-scrollbar-track,');
    expect(css).toContain('[data-terminal-view] .xterm-viewport::-webkit-scrollbar-corner {');
    expect(css).toContain('background: hsl(var(--terminal-bg));');
    expect(css).toContain('[data-terminal-view] .xterm-viewport::-webkit-scrollbar-thumb {');
    expect(css).toContain('background-color: var(--border-default);');
    expect(css).toContain('[data-terminal-view] .xterm-viewport::-webkit-scrollbar-thumb:hover,');
    expect(css).toContain('[data-terminal-view] .xterm-viewport::-webkit-scrollbar-thumb:active {');
    expect(css).toContain('background-color: hsl(var(--border-hairline));');
  });
});

describe('滚动区域容器契约（四大滚动区 + 横向条）', () => {
  it('lets the message scroller reach the outer edge of the pane', () => {
    const list = readSource('src/modules/chat-shell/components/MessageList.tsx');
    expect(list).toContain('w-full overflow-y-auto');
    expect(list).not.toContain('scrollbar-gutter');
  });

  it('右侧边栏 body：scrollbar-stable（gutter stable）', () => {
    const workspace = readSource('src/modules/oria-shell/components/OriaCoreDesktopWorkspace.tsx');
    expect(workspace).toContain(
      'min-h-0 min-w-0 flex-1 overflow-y-auto bg-transparent p-0 outline-none scrollbar-stable'
    );
  });

  it('右栏 Tab 条：hide-scrollbar（横向条隐藏）', () => {
    const strip = readSource('src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip.tsx');
    // 2026-08-25 tab strip 视觉重写后类序变化（hide-scrollbar 提前）：按语义断言
    expect(strip).toContain('hide-scrollbar');
    expect(strip).toContain('overflow-x-auto overflow-y-hidden');
  });

  it('左侧会话列表：当前契约使用隐藏滚动条（overflow-y-auto + scrollbar-hide）', () => {
    const content = readSource('src/widgets/codex-shell/ui/SidebarContent.tsx');
    expect(content).toContain('overflow-y-auto py-1 scrollbar-hide');
    expect(content).not.toContain('scrollbar-stable');
  });

  it('终端容器：data-terminal-view（层 3 选择器挂点）', () => {
    const terminal = readSource('src/widgets/terminal/ui/TerminalView.tsx');
    expect(terminal).toContain('data-terminal-view={sessionId}');
  });
});
