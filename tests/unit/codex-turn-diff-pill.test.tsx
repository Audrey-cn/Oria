import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CodexTurnDiffPill,
  DiffPillTipContent,
} from '../../src/modules/chat-shell/components/CodexTurnDiffPill';
import type { DiffSummary } from '../../src/entities/run';

function changes(): DiffSummary {
  return {
    fileCount: 2,
    additions: 12,
    deletions: 4,
    hasChanges: true,
    files: [
      { path: 'src/alpha.ts', kind: 'modified', additions: 10, deletions: 2 },
      { path: 'docs/note.md', kind: 'added', additions: 2, deletions: 0 },
    ],
  };
}

describe('CodexTurnDiffPill (nk/rk in-progress variant)', () => {
  it('renders nothing when the diff has no changes (渲染门逐字)', () => {
    const html = renderToStaticMarkup(
      <CodexTurnDiffPill
        changes={{ fileCount: 0, additions: 0, deletions: 0, hasChanges: false, files: [] }}
        language="zh"
      />
    );
    expect(html).toBe('');
  });

  it('renders the R1 filesChanged label (`codex.unifiedDiff.filesChanged`, zh 逐字)', () => {
    const html = renderToStaticMarkup(<CodexTurnDiffPill changes={changes()} language="zh" />);
    expect(html).toContain('2 个文件已更改');
  });

  it('resolves the en one-file branch at the call site (NC 无 ICU plural)', () => {
    const single: DiffSummary = { ...changes(), fileCount: 1, files: changes().files.slice(0, 1) };
    const one = renderToStaticMarkup(<CodexTurnDiffPill changes={single} language="en" />);
    expect(one).toContain('1 file changed');
    const many = renderToStaticMarkup(<CodexTurnDiffPill changes={changes()} language="en" />);
    expect(many).toContain('2 files changed');
  });

  it('reuses the mirrored DiffStatBadge inside the button (+/− 值逐字)', () => {
    const html = renderToStaticMarkup(<CodexTurnDiffPill changes={changes()} language="zh" />);
    expect(html).toContain('data-diff-stat-badge');
    // animated 数字列：+ / − 符号 + aria-label 具名数值（diff-stat-digit-stack）
    expect(html).toContain('aria-label="12"');
    expect(html).toContain('aria-label="4"');
  });

  it('omits the leading separator by default and adds it with showLeadingSeparator', () => {
    const without = renderToStaticMarkup(<CodexTurnDiffPill changes={changes()} language="zh" />);
    expect(without).not.toContain('·');
    const withSeparator = renderToStaticMarkup(
      <CodexTurnDiffPill changes={changes()} language="zh" showLeadingSeparator />
    );
    expect(withSeparator).toContain('·');
    expect(withSeparator).toContain('text-text-300');
  });

  it('renders the button classes verbatim (契约 §6.3)', () => {
    const html = renderToStaticMarkup(<CodexTurnDiffPill changes={changes()} language="zh" />);
    expect(html).toContain(
      'flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-lg text-text-300 hover:text-text-100'
    );
  });
});

describe('DiffPillTipContent (ik tooltip file list)', () => {
  it('renders one row per file with displayPath dir/base split and per-file badges', () => {
    const html = renderToStaticMarkup(
      <DiffPillTipContent changes={changes()} onOpenFile={() => undefined} />
    );
    expect(html).toContain('src/');
    expect(html).toContain('alpha.ts');
    expect(html).toContain('docs/');
    expect(html).toContain('note.md');
    expect(html).toContain('data-diff-stat-badge');
    expect(html).toContain('flex max-h-72 min-w-64');
  });
});
