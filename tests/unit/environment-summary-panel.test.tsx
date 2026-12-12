import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  buildGitCompareUrl,
  parseGitNumstat,
  parseGitPorcelainSummary,
  gitPanelService,
} from '../../electron/modules/git-panel/service';
import { EnvironmentSummarySectionView } from '../../src/widgets/codex-shell/ui/EnvironmentSummarySection';

describe('Codex environment summary panel', () => {
  it('projects Git status and diff statistics without parsing them in the renderer', () => {
    expect(parseGitPorcelainSummary(' M src/App.tsx\nA  src/new.ts\n?? notes.md\n')).toEqual({
      fileCount: 3,
      stagedFileCount: 1,
    });
    expect(parseGitPorcelainSummary('R  old-name.ts\0new-name.ts\0?? notes.md\0')).toEqual({
      fileCount: 2,
      stagedFileCount: 1,
    });
    expect(parseGitNumstat('12\t3\tsrc/App.tsx\n4\t0\tsrc/new.ts\n-\t-\tasset.bin\n')).toEqual({
      additions: 16,
      deletions: 3,
    });
    expect(
      buildGitCompareUrl('git@github.com:openai/codex.git', 'main', 'codex/environment-summary')
    ).toBe('https://github.com/openai/codex/compare/main...codex%2Fenvironment-summary');
  });

  it('commits only the staged index and leaves unrelated working files untouched', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-environment-summary-'));
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    try {
      git('init');
      git('config', 'user.name', 'New CC Test');
      git('config', 'user.email', 'newcc@example.test');
      await writeFile(join(root, 'tracked.txt'), 'base\n');
      git('add', 'tracked.txt');
      git('commit', '-m', 'base');

      await writeFile(join(root, 'tracked.txt'), 'base\nstaged\n');
      await writeFile(join(root, 'unrelated.txt'), 'must remain untracked\n');
      git('add', 'tracked.txt');

      const summary = await gitPanelService.getSummary(root);
      expect(summary).toMatchObject({
        isRepository: true,
        fileCount: 2,
        stagedFileCount: 1,
        additions: 1,
        deletions: 0,
      });

      await expect(gitPanelService.commit(root, 'commit staged only')).resolves.toMatchObject({
        ok: true,
      });
      expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('tracked.txt');
      expect(git('status', '--porcelain')).toContain('?? unrelated.txt');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('renders the current Codex environment hierarchy ahead of run-log content', () => {
    const html = renderToStaticMarkup(
      <EnvironmentSummarySectionView
        language="zh"
        snapshot={{
          state: 'ready',
          isRepository: true,
          branch: 'codex/environment-summary',
          defaultBranch: 'main',
          originUrl: 'git@github.com:openai/codex.git',
          compareUrl: 'https://github.com/openai/codex/compare/main...codex%2Fenvironment-summary',
          fileCount: 3,
          stagedFileCount: 1,
          additions: 16,
          deletions: 3,
          ghReady: true,
          pullRequest: {
            number: 40150,
            state: 'OPEN',
            url: 'https://github.com/openai/codex/pull/40150',
            checks: [{ name: 'lint', status: 'success' }],
            mergeable: 'MERGEABLE',
            commentCount: 2,
            comments: [{ id: 'c1', author: 'octocat', body: 'looks good', url: undefined }],
          },
        }}
        branches={[
          { name: 'main', current: false },
          { name: 'codex/environment-summary', current: true },
        ]}
        onOpenChanges={() => undefined}
        onOpenTerminal={() => undefined}
        onRefresh={() => undefined}
        onSwitchBranch={() => undefined}
        onCommit={() => undefined}
        onPush={() => undefined}
        onOpenCompare={() => undefined}
        onCreatePullRequest={() => undefined}
      />
    );

    expect(html).toContain('环境信息');
    expect(html).toContain('变更');
    expect(html).toContain('+16');
    expect(html).toContain('-3');
    expect(html).toContain('本地');
    expect(html).toContain('codex/environment-summary');
    expect(html).toContain('提交或推送');
    expect(html).toContain('比较分支');
    expect(html).toContain('PR #40150');
    expect(html).toContain('检查已通过');
    expect(html).toContain('2 条评论');
    expect(html).toContain('data-environment-summary-row');
    expect(html).toContain('data-slot="thread-summary-panel-item-button"');
    expect(html).toContain('data-slot="thread-summary-panel-item-label"');
    expect(html).toContain('data-slot="thread-summary-panel-item-meta"');
    expect(html).toContain('min-h-7');
    expect(html).toContain('px-3.5');
    expect(html.indexOf('变更')).toBeLessThan(html.indexOf('本地'));
    expect(html.indexOf('本地')).toBeLessThan(html.indexOf('codex/environment-summary'));
  });
});
