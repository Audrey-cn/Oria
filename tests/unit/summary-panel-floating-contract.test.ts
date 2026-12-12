import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';

/**
 * 环境信息浮层四边距（fws 定位）契约锚定（只读 source-contract）。
 * 契约：docs/codex-alignment/2026-08-24-right-sidebar-contract.md
 *   §2.3 数据 token（--thread-floating-content-top-inset 58px /
 *        --thread-floating-content-bottom-inset = spacing*3 = 12px）
 *   §3   几何测量表 · 浮层定位（top-58px right-0 bottom-12px z-40）
 * 关键量纲（host 勘误 2026-08-25）：58px 是「窗口顶」位置。Codex 默认布局 =
 * frame-top-offset 46（工具行）+ inset 12；thread-edge-scroll = offset 0 +
 * inset 58（in-flow 工具行）——两布局浮层 document 坐标恒为 58，因此 overlay
 * Popover（portal 到 body，document 坐标系）直接取契约值，**不叠加窗口行**。
 * 证据：app-initial-CaQrAMKA.css 两规则 + app-BY4JAmsE.css 16px 覆盖类未被
 * 任何 JS 引用（桌面 bundle 死代码）。
 * 勘误（2026-08-25 · 波 2 G6）：上述 58/12 与 dock 边距在波 2 后**仅 legacy-dev
 * 生效**——生产 hermes 摘要已迁右栏 digest tab（浮层+置顶全退役），hermes 面
 * dock/popover 断言删除；共享件（summary-panel-state token、Popover 原语）保留。
 */

const REPO_ROOT = resolveRepoRoot(import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

describe('环境信息浮层四边距 · fws 定位 token（契约 §2.3 / §3）', () => {
  it('keeps the top inset = 58px and adds the bottom inset = 12px token', () => {
    const state = readSource('src/widgets/codex-shell/model/summary-panel-state.ts');
    expect(state).toContain('export const SUMMARY_PANEL_FLOATING_TOP_INSET = 58;');
    expect(state).toContain('export const SUMMARY_PANEL_FLOATING_BOTTOM_INSET = 12;');
  });

  it('popover: document-coordinate top = contract inset (58), no window-row offset (shared primitive)', () => {
    // 波 2 后 Popover 由 legacy-dev 消费；hermes 面不再引用（摘要已 tab 化）。
    const popover = readSource('src/widgets/codex-shell/ui/CodexProgressPopover.tsx');
    expect(popover).toContain('topInset = SUMMARY_PANEL_FLOATING_TOP_INSET');
  });

  it('popover content max-height reserves topInset + bottom inset from 100vh (fws semantics)', () => {
    const popover = readSource('src/widgets/codex-shell/ui/CodexProgressPopover.tsx');
    expect(popover).toContain(
      'const contentMaxHeightReserve = topInset + SUMMARY_PANEL_FLOATING_BOTTOM_INSET;'
    );
    expect(popover).toContain('max-h-[calc(100vh-${contentMaxHeightReserve}px)]');
    expect(popover).toContain('bottomPadding={SUMMARY_PANEL_FLOATING_BOTTOM_INSET}');
  });

  it('Popover primitive keeps the 16px horizontal padding but clamps the bottom at bottomPadding', () => {
    const popover = readSource('src/shared/ui/Popover.tsx');
    expect(popover).toContain('bottomPadding?: number;');
    expect(popover).toContain('bottomPadding = viewportPadding');
    expect(popover).toContain('Math.min(top, viewportHeight - popoverRect.height - bottomPadding)');
    // horizontal clamps stay on viewportPadding (pe-4 = 16px)
    expect(popover).toContain('effectiveWidth - popoverRect.width - viewportPadding');
  });
});
