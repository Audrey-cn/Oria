import { describe, expect, it } from 'vitest';
import { buildOriaDesktopSelfAwareness } from '../../src/shared/lib/oriaSelfAwareness';

describe('Oria desktop self-awareness', () => {
  it.each(['zh', 'en'] as const)('covers desktop capabilities concisely in %s', (language) => {
    const context = buildOriaDesktopSelfAwareness(language);
    expect(context.length).toBeLessThan(900);
    expect(context).not.toMatch(/Codex|NewCC|Hermes/i);
    for (const term of [
      'Memory Starmap',
      'Markdown',
      '[[wiki-links]]',
      'Human/AI',
      'MCP',
      'Skills',
      'CC Switch',
      'SSH',
      '~/.ssh/config',
      'Tailscale',
      'Docker Bot-Computer',
      'gnome-clean',
      'omarchy',
      'Omarchy Android',
      'home-server-mode.sh',
      'Daemon Sync',
      'PromptCacheProof',
      'oria_connectors_list',
      'oria-connector-action',
    ]) {
      expect(context).toContain(term);
    }
    if (language === 'zh') {
      for (const term of [
        '分类器',
        '拖入文件',
        '数据迁移',
        '只读',
        '密钥脱敏',
        '历史',
        '默认禁用',
        '首次启动',
        '执行与路由',
        '深度推理',
        '设计与视觉',
        '日常编码',
        '写作与研究',
        '快速后台',
        '设置→记忆与上下文',
        '设置→项目与工作区',
        '设置→技能与插件',
        '设置→消息频道',
        '设置→口袋服务器',
        '宿主机探测',
        '自适应配额',
      ])
        expect(context).toContain(term);
    } else {
      for (const term of [
        'classifier-gated',
        'dropped files',
        'Data Migration',
        'read-only',
        'secrets redacted',
        'History',
        'disabled by default',
        'first-launch',
        'Engines & Routing',
        'Deep Reasoning',
        'Design & Vision',
        'Everyday Coding',
        'Writing & Research',
        'Fast Background Utility',
        'Settings → Memory & context',
        'Settings → Projects & workspaces',
        'Settings → Skills & plugins',
        'Settings → Message channels',
        'Settings → Pocket Server',
        'host probe',
        'adaptive quotas',
      ])
        expect(context).toContain(term);
    }
  });
});
