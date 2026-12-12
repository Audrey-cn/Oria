import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';
import { progressPopoverCopy } from '../../src/widgets/codex-shell/ui/ProgressSteps';

/**
 * 环境信息窗 C 批（来源区活动标注）契约锚定（只读 source-contract）。
 * 契约：docs/codex-alignment/2026-08-25-env-summary-tier1.md
 *   §2.1 C 批 i18n 键表  §3.3 派生规则  §5 验收测试（本文件）
 * 复核对账：§0 —— 句式语义对齐（值级 R2：Codex bundle 仅 `sources.panel.activity.provided`
 * 在对话中提供 / `sources.panel.webSearchCount` 已搜索 {N} 次，聚合句式「N 项」为本仓库派生；
 * 分类正则 R3 复用 describeEvent.ts:418-435 classifyToolAction（本批 export）。
 * read/created/updated 为显式缺口：断言三串不渲染。
 */

const REPO_ROOT = resolveRepoRoot(import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

describe('C 批 · 派生函数导出与句式（契约 §3.3）', () => {
  it('buildSourceActivityRows is exported from ProgressSteps', () => {
    const steps = readSource('src/widgets/codex-shell/ui/ProgressSteps.tsx');
    expect(steps).toContain('export function buildSourceActivityRows(');
    expect(steps).toContain("item.source === 'current-turn'");
    expect(steps).toContain("event.kind === 'tool'");
    expect(steps).toContain(
      "classifyToolAction((event.toolName || event.title || 'tool').toLowerCase())"
    );
  });

  it('classifyToolAction is exported through the features barrel (grep-able provenance)', () => {
    expect(readSource('src/features/run-activity/model/describeEvent.ts')).toContain(
      'export function classifyToolAction(toolName: string) {'
    );
    expect(readSource('src/features/run-activity/model/describeEvent.ts')).toContain(
      'if (/search|grep|rg|find/.test(toolName)) {'
    );
    expect(readSource('src/features/run-activity/model/index.ts')).toContain(
      'export { describeEvent, classifyToolAction }'
    );
  });

  it('zh activity strings match the contract 句式 verbatim', () => {
    expect(progressPopoverCopy.zh.sourcesActivity.providedCount(2)).toBe('在对话中提供 2 项');
    expect(progressPopoverCopy.zh.sourcesActivity.providedCount(1)).toBe('在对话中提供 1 项');
    expect(progressPopoverCopy.zh.sourcesActivity.searchedCount(1)).toBe('已搜索 1 次');
    expect(progressPopoverCopy.zh.sourcesActivity.searchedCount(3)).toBe('已搜索 3 次');
  });

  it('the zh copy literals are anchored in ProgressSteps source', () => {
    const steps = readSource('src/widgets/codex-shell/ui/ProgressSteps.tsx');
    expect(steps).toContain('providedCount: (count: number) => `在对话中提供 ${count} 项`');
    expect(steps).toContain('searchedCount: (count: number) => `已搜索 ${count} 次`');
  });

  it('the en mirror strings exist for the non-zh render path', () => {
    expect(progressPopoverCopy.en.sourcesActivity.providedCount(2)).toBe(
      'Provided 2 items in conversation'
    );
    expect(progressPopoverCopy.en.sourcesActivity.searchedCount(1)).toBe('Searched 1 time');
  });
});

describe('C 批 · 缺口显式化：read/created/updated 不渲染（契约 §3.3/§4.1）', () => {
  it('the three gap strings never appear in the sources-activity code path', () => {
    const steps = readSource('src/widgets/codex-shell/ui/ProgressSteps.tsx');
    expect(steps).not.toContain('聊天期间读取');
    expect(steps).not.toContain('聊天期间创建');
    expect(steps).not.toContain('聊天期间已更新');
  });
});

describe('C 批 · 落点：来源详情视图（契约 §3.3）', () => {
  it('activity rows are computed from runEvents + collected context items', () => {
    const inspector = readSource('src/widgets/codex-shell/ui/ProgressInspectorContent.tsx');
    expect(inspector).toContain('buildSourceActivityRows,');
    expect(inspector).toContain('buildSourceActivityRows(runEvents, sourceItems, language)');
    expect(inspector).toContain('const detailSourceRows = [...sourceActivityRows, ...sourceRows];');
    expect(inspector).toContain('.map((row) => row.contextItem)');
  });

  it('activity rows render as non-interactive info rows; header count stays item-only', () => {
    const inspector = readSource('src/widgets/codex-shell/ui/ProgressInspectorContent.tsx');
    const detailBlock = inspector.slice(
      inspector.indexOf('{detailSourceRows.map((row) =>'),
      inspector.indexOf('</div>\n        </div>\n      </div>\n    );')
    );
    expect(detailBlock).toContain('row.contextItem ? (');
    expect(detailBlock).toContain('<SummaryPanelItemButton');
    expect(detailBlock).toContain('<SummaryPanelItem>');
    expect(detailBlock).toContain('text-text-300');
    // header 计数不动：仍显示来源条目行数（不含活动标注行）
    expect(inspector).toContain('{sourceRows.length}');
    expect(inspector).not.toContain('{detailSourceRows.length}');
  });
});
