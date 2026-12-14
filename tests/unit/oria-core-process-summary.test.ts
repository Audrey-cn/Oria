import { describe, expect, it } from 'vitest';
import {
  countToolsInSegments,
  joinedContinuedProcessText,
  shouldTimelineOwnBody,
  shouldUseOriaCoreCompletedTimeline,
  singleToolRowSummary,
  splitProcessAndFinalSegments,
  truncateToolRowTitle,
  withContinuedListNumbering,
} from '../../src/modules/chat-shell/components/oriaCoreProcessSummary';
import { continueOrderedListNumbering } from '../../src/shared/lib/oria-core/oriaCoreAssistantText';
import type { OriaCoreTurnSegment } from '../../src/shared/lib/oria-core/oriaCoreTurnSegments';
import type { RunBlock } from '../../src/entities/run/model/types';

describe('oriaCoreProcessSummary', () => {
  it('localizes a running write and shows just the file name', () => {
    const block: RunBlock = {
      id: 't1',
      kind: 'tool',
      status: 'running',
      title: 'write_file',
      toolName: 'write_file',
      input: { path: '/tmp/a.txt' },
    };
    expect(singleToolRowSummary(block, 'zh')).toBe('正在编辑 a.txt');
  });

  it('single completed tool with command shows truncated 执行了 summary', () => {
    const block: RunBlock = {
      id: 't1',
      kind: 'tool',
      status: 'complete',
      title: 'terminal',
      toolName: 'terminal',
      input: { command: "date '+%F %T %Z (%z)' && python3 --version 2>&1 && git --version 2>&1" },
    };
    const s = singleToolRowSummary(block, 'zh');
    expect(s.startsWith('执行了 ')).toBe(true);
    expect(s.includes('date')).toBe(true);
    expect(s.length).toBeLessThanOrEqual(73);
  });

  it('splits final answer out of process segments', () => {
    const segs: OriaCoreTurnSegment[] = [
      { id: 'th1', kind: 'thinking', text: 'plan', elapsedMs: 1000 },
      { id: 'to1', kind: 'tools', toolIds: ['a', 'b'] },
      { id: 'tx1', kind: 'text', text: '步骤 1', interim: true },
      { id: 'to2', kind: 'tools', toolIds: ['c'] },
      { id: 'tx2', kind: 'text', text: '最终结论表格' },
    ];
    const { processSegs, finalOutside } = splitProcessAndFinalSegments(segs, '最终结论表格');
    expect(finalOutside).toBe(true);
    expect(processSegs.map((s) => s.kind)).toEqual(['thinking', 'tools', 'text', 'tools']);
    expect(countToolsInSegments(processSegs)).toBe(3);
  });

  it('truncates long titles', () => {
    expect(truncateToolRowTitle('a'.repeat(100), 20).endsWith('…')).toBe(true);
  });

  it('prior sealed turn stays completed while next turn responds', () => {
    // Sealed prior turn: always completed fold, never timeline-owns-body —
    // even when a new turn is streaming and this id is still latest assistant.
    expect(
      shouldUseOriaCoreCompletedTimeline({
        oriaCoreTurnPresentation: true,
        hasTurnSegments: true,
        interim: false,
      })
    ).toBe(true);
    expect(
      shouldTimelineOwnBody({
        oriaCoreTurnPresentation: true,
        interim: false,
        hasTextSegment: true,
      })
    ).toBe(false);
  });

  it('live interim assistant does not use completed fold', () => {
    expect(
      shouldUseOriaCoreCompletedTimeline({
        oriaCoreTurnPresentation: true,
        hasTurnSegments: true,
        interim: true,
      })
    ).toBe(false);
    expect(
      shouldTimelineOwnBody({
        oriaCoreTurnPresentation: true,
        interim: true,
        hasTextSegment: true,
      })
    ).toBe(true);
  });

  it('idle sealed turn uses completed fold with body outside', () => {
    expect(
      shouldUseOriaCoreCompletedTimeline({
        oriaCoreTurnPresentation: true,
        hasTurnSegments: true,
        interim: false,
      })
    ).toBe(true);
    expect(
      shouldTimelineOwnBody({
        oriaCoreTurnPresentation: true,
        interim: false,
        hasTextSegment: true,
      })
    ).toBe(false);
  });

  it('continues restarted 1. lists across text segments (model markdown renumbering)', () => {
    const segs: OriaCoreTurnSegment[] = [
      { id: 't1', kind: 'text', text: '本机环境速览\n\n1. 执行 uname -a\n', interim: true },
      { id: 'to1', kind: 'tools', toolIds: ['a'] },
      { id: 't2', kind: 'text', text: '1. 执行 cat /etc/os-release\n', interim: true },
      { id: 'to2', kind: 'tools', toolIds: ['b'] },
      { id: 't3', kind: 'text', text: '1. 执行 df -h\n', interim: true },
      { id: 'to3', kind: 'tools', toolIds: ['c'] },
      { id: 't4', kind: 'text', text: '1. 执行 free -h\n', interim: true },
      { id: 'to4', kind: 'tools', toolIds: ['d'] },
      { id: 't5', kind: 'text', text: '1. 将结论写入 artifact.txt\n', interim: true },
    ];
    const out = withContinuedListNumbering(segs);
    const texts = out.filter((s) => s.kind === 'text').map((s) => (s as any).text);
    expect(texts[0]).toMatch(/1\. 执行 uname/);
    expect(texts[1]).toMatch(/2\. 执行 cat/);
    expect(texts[2]).toMatch(/3\. 执行 df/);
    expect(texts[3]).toMatch(/4\. 执行 free/);
    expect(texts[4]).toMatch(/5\. 将结论写入/);
    const prior = joinedContinuedProcessText(segs);
    expect(continueOrderedListNumbering(prior, '1. 汇总为 Markdown 表格\n')).toMatch(
      /^6\. 汇总为 Markdown 表格/m
    );
  });

  it('respects explicit model numbering 2. 3. without rewriting', () => {
    const segs: OriaCoreTurnSegment[] = [
      { id: 't1', kind: 'text', text: '1. 收集内核\n2. 收集磁盘\n', interim: true },
      { id: 'to1', kind: 'tools', toolIds: ['a'] },
      { id: 't2', kind: 'text', text: '**第二批**\n\n3. 写产物\n4. 汇总\n', interim: true },
    ];
    const out = withContinuedListNumbering(segs);
    const texts = out.filter((s) => s.kind === 'text').map((s) => (s as any).text);
    expect(texts[1]).toContain('3. 写产物');
    expect(texts[1]).toContain('4. 汇总');
    expect(texts[1]).not.toMatch(/5\. 写产物/);
  });

  it('multi-item restart across segments does not keep duplicate 1.', () => {
    const segs: OriaCoreTurnSegment[] = [
      { id: 't1', kind: 'text', text: '1. A\n', interim: true },
      { id: 'to1', kind: 'tools', toolIds: ['a'] },
      { id: 't2', kind: 'text', text: '1. B\n2. C\n', interim: true },
    ];
    const texts = withContinuedListNumbering(segs)
      .filter((s) => s.kind === 'text')
      .map((s) => (s as any).text);
    expect(texts[1]).toBe('2. B\n3. C\n');
  });

  it('renders readable bilingual process summaries for connector, settings, memory, and delegated tool_call blocks', () => {
    const makeBlock = (
      toolName: string,
      input?: Record<string, unknown>,
      status: RunBlock['status'] = 'complete'
    ): RunBlock => ({
      id: 't-' + toolName,
      kind: 'tool',
      status,
      title: toolName,
      toolName,
      input,
    });

    expect(
      singleToolRowSummary(makeBlock('oria_connectors_list', { query: 'gmail' }, 'running'), 'zh')
    ).toBe('正在检查能力中心连接器 · gmail');
    expect(
      singleToolRowSummary(makeBlock('oria_connectors_list', { query: 'gmail' }, 'complete'), 'en')
    ).toBe('Checked connectors · gmail');
    expect(
      singleToolRowSummary(
        makeBlock('tool_call', {
          calls: [{ name: 'oria_connectors_list', arguments: { query: 'notion' } }],
        }),
        'zh'
      )
    ).toBe('检查了能力中心连接器 · notion');
    expect(
      singleToolRowSummary(makeBlock('tool_describe', { names: ['oria_connectors_list'] }), 'zh')
    ).toBe('查看了工具说明 · oria_connectors_list');
    expect(singleToolRowSummary(makeBlock('oria_settings_get', {}), 'zh')).toBe('查看了桌面设置');
    expect(singleToolRowSummary(makeBlock('memory', {}), 'zh')).toBe('访问了长期记忆');
    expect(singleToolRowSummary(makeBlock('mcp__gmail__send_email', {}), 'zh')).toBe(
      '调用了 gmail'
    );
  });
});
