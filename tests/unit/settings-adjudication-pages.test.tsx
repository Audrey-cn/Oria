import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitSettingsSection } from '../../src/widgets/settings-shell/ui/GitSettingsSection';
import { UsageSettingsSection } from '../../src/widgets/settings-shell/ui/UsageSettingsSection';
import { VoiceSettingsSection } from '../../src/widgets/settings-shell/ui/VoiceSettingsSection';
import { WorktreesSettingsSection } from '../../src/widgets/settings-shell/ui/WorktreesSettingsSection';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import type { AppSettings } from '../../src/types';

afterEach(() => vi.unstubAllGlobals());

const t = { ...i18n.en, ...i18n.zh } as Record<string, string>;
const base = {
  language: 'zh',
  gitBranchPrefix: 'newcc/',
  voiceDictationEnabled: false,
  worktreeRoot: '',
  worktreeAutoCleanup: true,
  worktreeKeepCount: 10,
  worktreeUpstreamRefresh: false,
} as unknown as AppSettings;

describe('adjudication batch pages (Git/Worktrees/Usage/Voice)', () => {
  it('renders the Codex git rows with prefix input and draft-PR toggle', () => {
    const html = renderToStaticMarkup(
      <GitSettingsSection settings={base} t={t} onUpdate={vi.fn()} onActionError={vi.fn()} />
    );
    expect(html).toContain('data-settings-view="git"');
    expect(html).toContain('data-settings-row-id="git.branch-prefix"');
    expect(html).toContain('data-settings-row-id="git.create-draft-pr"');
    expect(html).toContain('分支前缀');
    expect(html).toContain('创建草稿拉取请求');
    expect(html).toContain('data-settings-row-id="git.commit-instructions"');
    expect(html).toContain('data-settings-row-id="git.pr-instructions"');
    expect(html).not.toContain('data-settings-row-id="git.force-push"');
    expect(html).not.toContain('data-settings-row-id="git.pr-merge-method"');
    expect(html).not.toContain('data-settings-row-id="git.review-mode"');
  });

  it('does not flag the default branch prefix as invalid (trailing slash must be legal)', () => {
    // 回归锚：旧正则 [a-z0-9._-]+ 不含 /，默认值 newcc/ 被误判 invalid，
    // 红色报错"保存分支前缀失败"常驻且保存按钮恒禁用。
    const html = renderToStaticMarkup(
      <GitSettingsSection settings={base} t={t} onUpdate={vi.fn()} onActionError={vi.fn()} />
    );
    expect(html).not.toContain('保存分支前缀失败');
  });

  it('renders the usage loading skeleton before analytics resolve', () => {
    const html = renderToStaticMarkup(<UsageSettingsSection settings={base} t={t} />);
    expect(html).toContain('data-settings-view="usage"');
    expect(html).toContain('role="status"');
    expect(html).toContain('正在加载用量记录');
    expect(html).not.toContain('用量数据准备中');
    expect(html).not.toMatch(/data-usage-grid|data-usage-models/);
  });

  it('renders the voice dictation toggle and microphone selector', () => {
    const html = renderToStaticMarkup(
      <VoiceSettingsSection settings={base} t={t} onUpdate={vi.fn()} />
    );
    expect(html).toContain('data-settings-view="voice"');
    expect(html).toContain('data-settings-row-id="voice.dictation"');
    expect(html).toContain('data-settings-row-id="voice.microphone"');
    expect(html).toContain('data-settings-row-id="voice.endpoint"');
    // 2026-09-10 起转写端点引擎随 endpointDictation 工厂上线，原「引擎开发中」提示已移除。
    expect(html).toContain('data-settings-row-id="voice.api-key"');
  });

  it('shows the localized empty state after analytics return zero usage', async () => {
    const getHubUsageAnalytics = vi.fn(async () => ({
      totals: { totalSessions: 0, totalInput: 0, totalOutput: 0 },
      daily: [],
      byModel: [],
    }));
    vi.stubGlobal('electronAPI', { oriaCore: { getHubUsageAnalytics } });
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(<UsageSettingsSection settings={base} t={t} />);
    });
    const html = JSON.stringify(renderer.toJSON());
    expect(html).toContain('暂无用量记录');
    expect(html).toContain('暂无用量记录。开始对话后，用量将显示在这里。');
    expect(html).not.toContain('animate-pulse');
    expect(html).not.toContain('data-usage-grid');
    expect(getHubUsageAnalytics).toHaveBeenCalledExactlyOnceWith({ profile: null, days: 30 });
    act(() => renderer.unmount());
  });

  it('renders live worktree bindings and omits the removed preferences', async () => {
    const binding = {
      id: 'active-worktree',
      worktreeRoot: '/repo/.worktrees/feature',
      branch: 'feature',
      state: 'ready',
    };
    const listAll = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, bindings: [binding] })
      .mockResolvedValueOnce({ ok: true, bindings: [] });
    vi.stubGlobal('electronAPI', { worktree: { oriaCore: { listAll } } });
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(<WorktreesSettingsSection t={t} />);
    });
    const row = renderer.root.findByProps({ 'data-worktree-row': binding.id });
    expect(row.findAllByType('span').map((span) => span.children.join(''))).toEqual([
      binding.branch,
      binding.worktreeRoot,
      binding.state,
    ]);
    expect(renderer.root.findAllByType('input')).toHaveLength(0);
    const refresh = renderer.root
      .findAllByType('button')
      .find((button) => button.children.includes(t.worktreeRefresh ?? 'Refresh'));
    expect(refresh).toBeDefined();
    await act(async () => refresh!.props.onClick());
    expect(listAll).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(renderer.toJSON())).toContain('尚无工作树');
    act(() => renderer.unmount());
  });
});
