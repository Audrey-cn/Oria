import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';

/**
 * 右侧边栏对齐战役 batch-1 契约锚定（只读 source-contract）。
 * 契约：docs/codex-alignment/2026-08-24-right-sidebar-contract.md
 *   §2.1 右栏 AppShell 容器 className 字面量（$6a / 背景层 / 软阴影头发线）
 *   §2.3 数据 token（--color-border dark #ffffff14；--thread-floating-content-top-inset 58px）
 *   §3   几何测量表（摘要面板 surface radius 24 / 浮层定位 58）
 *   §4   分割线三层机制
 */

// 锚定到本文件所在仓库根（worktree），避免依赖进程 cwd（vitest --root 不改 cwd）。
const REPO_ROOT = resolveRepoRoot(import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

function matches(source: string, re: RegExp) {
  return source.match(re) ?? [];
}

describe('right sidebar batch-1 · 右栏默认宽度（任务 1）', () => {
  it('pins the active workspace width limits and ratio persistence contract', () => {
    const topology = readSource('src/modules/oria-shell/model/oria-core-workspace-topology.ts');
    expect(topology).toContain(
      "export const ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY = 'new-cc:right-panel-width-ratio:v2';"
    );
    expect(topology).toContain("storage.getItem('new-cc:right-panel-width:v1')");
    expect(topology).toContain('export const ORIA_CORE_RIGHT_PANEL_DEFAULT_WIDTH = 640;');
    expect(topology).toContain('export const ORIA_CORE_RIGHT_PANEL_MIN_WIDTH = 360;');
    expect(topology).toContain('export const ORIA_CORE_RIGHT_PANEL_MAX_WIDTH = 920;');
  });
});

describe('right sidebar batch-1 · 分割线三层机制（任务 4，最高优先级）', () => {
  it('fits the workspace inside the bordered canvas while keeping the resize handle', () => {
    const workspace = readSource('src/modules/oria-shell/components/OriaCoreDesktopWorkspace.tsx');
    expect(workspace).toContain(
      'flex h-full w-full min-h-0 min-w-0 shrink-0 flex-col overflow-visible'
    );
    expect(workspace).not.toContain('w-px shadow-workspace');
    expect(workspace).toContain('<WorkspaceResizeChrome');
  });

  it('wires the border-default color token (dark = 8% white)', () => {
    const config = readSource('tailwind.config.mjs');
    expect(config).toMatch(/border: \{[^}]*default: 'var\(--border-default\)'/s);

    const css = readSource('src/index.css');
    // Light retains its foreground 7.8%; Obsidian rounds dark #ffffff14 to 8%.
    expect(css).toContain('--border-default: var(--oria-border-hairline);');
    expect(matches(css, /--border-default: rgba\(255, 255, 255, 0\.08\);/g)).toHaveLength(2);
    expect(matches(css, /--border-default-color: rgba\(255, 255, 255, 0\.08\);/g)).toHaveLength(2);
  });
});

describe('right sidebar batch-1 · 摘要面板 surface 圆角 24px（任务 2）', () => {
  it('floating popover: surfaceRadius 24 on the Codex rounded-3xl surface (契约 §2.2 mws / §3)', () => {
    const popover = readSource('src/widgets/codex-shell/ui/CodexProgressPopover.tsx');
    expect(popover).toContain('surfaceRadius={24}');
  });

  it('pinned dock shares the same 24px radius (same mws Content surface)', () => {
    const dock = readSource('src/widgets/codex-shell/ui/CodexProgressDock.tsx');
    expect(dock).toContain('borderRadius: 24');
  });
});

describe('right sidebar batch-1 · 浮层 top inset 58px（任务 3）', () => {
  it('derives 58 from the Codex token (46px toolbar + 12px)', () => {
    const state = readSource('src/widgets/codex-shell/model/summary-panel-state.ts');
    expect(state).toContain('export const SUMMARY_PANEL_FLOATING_TOP_INSET = 58;');
  });

  it('popover keeps the fws top-inset contract value as its default', () => {
    const popover = readSource('src/widgets/codex-shell/ui/CodexProgressPopover.tsx');
    expect(popover).toContain('topInset = SUMMARY_PANEL_FLOATING_TOP_INSET');
    expect(popover).toContain('topInset={topInset}');
    expect(popover).not.toContain('sideOffset');
  });

  it('Popover supports a fixed top inset with a null anchor (CodexShell passes {current:null})', () => {
    const popover = readSource('src/shared/ui/Popover.tsx');
    expect(popover).toContain('topInset?: number');
    expect(popover).toContain('if (!anchorRef?.current && topInset === undefined) return;');
    expect(popover).toContain('top = topInset;');
  });
});
