import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';
import {
  EnvironmentSummarySectionView,
  countPrChecks,
} from '../../src/widgets/codex-shell/ui/EnvironmentSummarySection';
import { PullRequestChecksDetail } from '../../src/widgets/codex-shell/ui/PullRequestChecksDetail';

/**
 * 环境信息窗 A 批（CI 检查/合并冲突/评论 + PR 详情视图）契约锚定（只读 source-contract）。
 * 契约：docs/codex-alignment/2026-08-25-env-summary-tier1.md
 *   §2.1 A 批 i18n 键表（zh 逐字）  §3.1 数据契约（gh → 快照 → 详情视图）
 *   §5 验收测试（本文件）
 * 复核对账：§0 —— 本批 zh 文案 R1 逐字复用（bundle zh-CN-BQr_ouOR.js）；
 * checks 行 + PR 详情视图 R3 镜像重写（Codex 组件仅 minified，无源形态）。
 */

const REPO_ROOT = resolveRepoRoot(import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

const baseSnapshot = {
  state: 'ready' as const,
  isRepository: true,
  branch: 'feature/checks',
  defaultBranch: 'main',
  originUrl: 'git@github.com:o/r.git',
  compareUrl: null,
  fileCount: 0,
  stagedFileCount: 0,
  additions: 0,
  deletions: 0,
  ghReady: true,
};

function renderView(
  pullRequest: Parameters<typeof EnvironmentSummarySectionView>[0]['snapshot']['pullRequest']
) {
  return renderToStaticMarkup(
    <EnvironmentSummarySectionView
      language="zh"
      snapshot={{ ...baseSnapshot, pullRequest }}
      branches={[]}
      onRefresh={() => undefined}
      onSwitchBranch={() => undefined}
      onCommit={() => undefined}
      onPush={() => undefined}
      onOpenCompare={() => undefined}
      onCreatePullRequest={() => undefined}
    />
  );
}

describe('A 批 · gh → 快照 数据链（契约 §3.1）', () => {
  it('reviewShipInfo third call asks gh for the check rollup, mergeable and comments fields', () => {
    const ops = readSource('electron/modules/git-panel/git-review-ops.ts');
    expect(ops).toContain('url,state,number,statusCheckRollup,mergeable,comments');
    expect(ops).toContain('export function parsePrChecksPayload');
  });

  it('snapshot pullRequest shape carries checks/mergeable/commentCount/comments', () => {
    const section = readSource('src/widgets/codex-shell/ui/EnvironmentSummarySection.tsx');
    const shape = section.slice(section.indexOf('export interface EnvironmentPullRequestInfo'));
    expect(shape).toContain('checks: EnvironmentPrChecks[] | null;');
    expect(shape).toContain("mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null;");
    expect(shape).toContain('commentCount: number;');
    expect(shape).toContain('comments: EnvironmentPrComment[];');
  });

  it('countPrChecks groups failure/pending/unknown/other exactly once', () => {
    expect(
      countPrChecks([
        { name: 'a', status: 'failure' },
        { name: 'b', status: 'pending' },
        { name: 'c', status: 'unknown' },
        { name: 'd', status: 'success' },
        { name: 'e', status: 'skipped' },
        { name: 'f', status: 'neutral' },
      ])
    ).toEqual({ failing: 1, passing: 3, pending: 2 });
    expect(countPrChecks(null)).toEqual({ failing: 0, passing: 0, pending: 0 });
    expect(countPrChecks([])).toEqual({ failing: 0, passing: 0, pending: 0 });
  });
});

describe('A 批 · 文案 R1 逐字锚定（契约 §2.1）', () => {
  it('anchors the git checks status values and summary row strings', () => {
    const section = readSource('src/widgets/codex-shell/ui/EnvironmentSummarySection.tsx');
    const zh = section.slice(section.indexOf('export const copy'));
    for (const literal of [
      "checkFailed: '失败'",
      "checkSucceeded: '成功'",
      "checkRunning: '运行中'",
      "checkSkipped: '已跳过'",
      "checkNeutral: '中性'",
      "checkUnknown: '未知'",
      "checksFailing: '检查未通过'",
      "checksSuccessful: '检查已通过'",
      "pendingChecks: '待定检查'",
      "noChecks: '无 CI 检查'",
      '项检查未通过',
      '项待检查',
      "checkingPullRequest: '正在检查拉取请求'",
      "pullRequestUnavailable: '无法获取拉取请求状态'",
      "mergeConflicts: '合并冲突'",
      "fix: '修复'",
      "commentsTitle: '评论'",
      "commentsEmpty: '暂无评论'",
      '条评论',
      "openInBrowser: '在浏览器中打开'",
    ]) {
      expect(zh).toContain(literal);
    }
  });

  it('anchors the PR detail view strings in the mirrored component', () => {
    const detail = readSource('src/widgets/codex-shell/ui/PullRequestChecksDetail.tsx');
    expect(detail).toContain('镜像自 Codex v26.818.41509');
    expect(detail).toContain('data-pr-checks-detail');
    expect(detail).toContain('data-pr-checks-back');
  });
});

describe('A 批 · PR 行 pill 态（契约 §3.1 降级链）', () => {
  it('failures win over pending and passing; empty rollup shows 无 CI 检查; null hides the pill', () => {
    const failing = renderView({
      url: 'https://github.com/o/r/pull/1',
      state: 'OPEN',
      number: 1,
      checks: [{ name: 'lint', status: 'failure' }],
      mergeable: null,
      commentCount: 0,
      comments: [],
    });
    expect(failing).toContain('检查未通过');

    const passing = renderView({
      url: 'https://github.com/o/r/pull/2',
      state: 'OPEN',
      number: 2,
      checks: [
        { name: 'build', status: 'success' },
        { name: 'docs', status: 'skipped' },
      ],
      mergeable: null,
      commentCount: 2,
      comments: [],
    });
    expect(passing).toContain('检查已通过');
    expect(passing).toContain('2 条评论');

    const pending = renderView({
      url: 'https://github.com/o/r/pull/3',
      state: 'OPEN',
      number: 3,
      checks: [{ name: 'deploy', status: 'pending' }],
      mergeable: null,
      commentCount: 0,
      comments: [],
    });
    expect(pending).toContain('待定检查');
    expect(pending).not.toContain('检查已通过');

    const empty = renderView({
      url: 'https://github.com/o/r/pull/4',
      state: 'OPEN',
      number: 4,
      checks: [],
      mergeable: null,
      commentCount: 0,
      comments: [],
    });
    expect(empty).toContain('无 CI 检查');
    expect(empty).not.toContain('0 条评论');

    const unavailable = renderView(null);
    expect(unavailable).not.toContain('无 CI 检查');
    expect(unavailable).toContain('创建拉取请求');
  });
});

describe('A 批 · PR 详情视图（契约 §3.1）', () => {
  const pr = {
    url: 'https://github.com/o/r/pull/5',
    state: 'OPEN',
    number: 5,
    checks: [
      {
        name: 'build',
        workflow: 'CI',
        status: 'success' as const,
        detailsUrl: 'https://github.com/o/r/actions/runs/1',
      },
      { name: 'lint', status: 'failure' as const },
    ],
    mergeable: 'CONFLICTING' as const,
    commentCount: 2,
    comments: [
      { id: 'c1', author: 'octocat', body: 'lgtm', url: undefined },
      { id: 'c2', author: 'alice', body: 'nit', url: undefined },
    ],
  };

  it('renders checks rows with status values, per-check 修复, the conflict row and comments', () => {
    const html = renderToStaticMarkup(
      <PullRequestChecksDetail language="zh" pullRequest={pr} onBack={() => undefined} />
    );
    expect(html).toContain('PR #5');
    expect(html).toContain('检查');
    expect(html).toContain('build');
    expect(html).toContain('CI');
    expect(html).toContain('成功');
    expect(html).toContain('失败');
    expect(html).toContain('修复');
    expect(html).toContain('合并冲突');
    expect(html).toContain('评论');
    expect(html).toContain('octocat');
    expect(html).toContain('lgtm');
    expect(html).toContain('在浏览器中打开');
    expect(html).toContain('data-pr-checks-detail');
  });

  it('shows 暂无评论 / 未报告检查项 and hides the conflict row for a quiet PR', () => {
    const html = renderToStaticMarkup(
      <PullRequestChecksDetail
        language="zh"
        pullRequest={{
          url: 'https://github.com/o/r/pull/6',
          state: 'OPEN',
          number: 6,
          checks: [],
          mergeable: 'MERGEABLE',
          commentCount: 0,
          comments: [],
        }}
        onBack={() => undefined}
      />
    );
    expect(html).toContain('暂无评论');
    expect(html).toContain('未报告检查项');
    expect(html).not.toContain('合并冲突');
  });

  it('shows the unavailable state when checks could not be loaded', () => {
    const html = renderToStaticMarkup(
      <PullRequestChecksDetail
        language="zh"
        pullRequest={{
          url: 'https://github.com/o/r/pull/7',
          state: 'OPEN',
          number: 7,
          checks: null,
          mergeable: null,
          commentCount: 0,
          comments: [],
        }}
        onBack={() => undefined}
      />
    );
    expect(html).toContain('无法获取拉取请求状态');
  });
});

describe('A 批 · Detail 视图挂点（契约 §3.1）', () => {
  it('ProgressInspectorContent wires onPullRequestDetail into the environment section and mounts pr-checks', () => {
    const content = readSource('src/widgets/codex-shell/ui/ProgressInspectorContent.tsx');
    expect(content).toContain("useState<'sources' | 'pr-checks'>()");
    expect(content).toContain("setDetailView('pr-checks')");
    expect(content).toContain('onPullRequestDetail={(pullRequest) => {');
    expect(content).toContain(
      "import { PullRequestChecksDetail } from './PullRequestChecksDetail';"
    );
    expect(content).toContain('<PullRequestChecksDetail');
  });

  it('restoreSummary and the session switch reset the pr detail state', () => {
    const content = readSource('src/widgets/codex-shell/ui/ProgressInspectorContent.tsx');
    const restored = content.slice(content.indexOf('const restoreSummary'));
    expect(restored).toContain('setPrDetail(undefined);');
    const sessionReset = content.slice(
      content.indexOf('[sessionId]);', content.indexOf('returnFocusRowIdRef.current = undefined;'))
    );
    expect(sessionReset).toContain('setPrDetail(undefined);');
  });
});
