import { describe, expect, it } from 'vitest';
import {
  coalesceBotTurns,
  visibleBotAssistantText,
} from '../../src/modules/bot-shell/model/botProjection';
import {
  botShellPromptWithContext,
  botShellVisiblePrompt,
} from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import { formatRelativeTime } from '../../src/shared/utils/helpers';
import { findLocalFileReferences } from '../../src/shared/lib/localArtifacts';

describe('Bot output formatting & systemic audit fixes', () => {
  it('suppresses interim tool-calling narrations even when toolSteps attach to later parts', () => {
    const turns = coalesceBotTurns([
      {
        id: 'm1',
        role: 'assistant',
        text: '先探测工具通道是否恢复：',
        kind: 'chat',
      },
      {
        id: 'm2',
        role: 'assistant',
        text: '再补两篇关键论文证据：',
        kind: 'chat',
        toolSteps: [{ id: 't1', name: 'web_search', status: 'complete' }],
      },
      {
        id: 'm3',
        role: 'assistant',
        text: '<think>internal</think>调研完成，核心结论如下。',
        kind: 'chat',
      },
    ]);
    expect(turns).toHaveLength(1);
    expect(visibleBotAssistantText(turns[0].parts)).toBe('调研完成，核心结论如下。');
  });

  it('keeps partial failures, evidence and links even before a short final confirmation', () => {
    const parts = [
      {
        text: '登录失败，尚未上传。',
        toolSteps: [{ id: 'a', name: 'upload', status: 'error' as const }],
      },
      { text: '已核对 [周报](./report.md)。' },
      { text: '本地文件已保存。' },
    ];
    expect(visibleBotAssistantText(parts)).toBe(parts.map((part) => part.text).join('\n\n'));
  });

  it('keeps the only visible preamble during execution and does not discard earlier prose', () => {
    const steps = [{ id: 't', name: 'read', status: 'running' as const }];
    const parts = [{ text: '完整结论见下文。' }, { text: '我先检查目录：', toolSteps: steps }];
    expect(visibleBotAssistantText(parts)).toBe('完整结论见下文。\n\n我先检查目录：');
    expect(visibleBotAssistantText([...parts, { text: '目录正常。' }])).toBe(
      '完整结论见下文。\n\n目录正常。'
    );
  });

  it('coalesces an active empty streaming draft with tool activity into the same turn', () => {
    const turns = coalesceBotTurns([
      { id: 'm1', role: 'assistant', text: '先查一下：', kind: 'chat' },
      {
        id: 'streaming',
        role: 'assistant',
        text: '',
        kind: 'chat',
        toolSteps: [{ id: 't1', name: 'read_file', status: 'running' }],
      },
    ]);
    expect(turns).toHaveLength(1);
  });

  it('injects common guidance for non-Chief direct Bots and strips the wrapper cleanly', () => {
    const wire = botShellPromptWithContext('帮我调研 RPE', 'showcase-media', true, [], 'zh');
    expect(wire).toContain('<oria-bot-delegation-context>');
    expect(wire).toContain('Lead with the answer or the actual outcome');
    expect(wire).toContain('queued, failed or unverified work');
    expect(wire).toContain('Link each delivered file');
    expect(wire).not.toContain('3-5 key findings');
    expect(botShellVisiblePrompt(wire)).toBe('帮我调研 RPE');
  });

  it('localizes relative time in zh and preserves en', () => {
    const now = Date.now();
    expect(formatRelativeTime(now, 'zh')).toBe('刚刚');
    expect(formatRelativeTime(now, 'en')).toBe('now');
    expect(formatRelativeTime(now - 5 * 60_000, 'zh')).toBe('5分钟前');
    expect(formatRelativeTime(now - 5 * 60_000, 'en')).toBe('5m');
  });

  it('detects bare local file paths wrapped in CJK brackets/quotes', () => {
    const refs = findLocalFileReferences(
      '报告已写入（reports/rpe/summary.md）与「docs/plan.md」。'
    );
    expect(refs.map((r) => r.path)).toEqual(['reports/rpe/summary.md', 'docs/plan.md']);
  });
});
