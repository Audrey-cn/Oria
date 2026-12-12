import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ToolCard,
  splitActivityMessage,
  stripActivityMarkup,
  resolveToolActivity,
  toolActivityCopy,
} from '../../src/modules/chat-shell/components/ToolCard';
import { collapseConsecutiveToolBlocks } from '../../src/modules/chat-shell/components/runActivityPresentation';
import { RunNarrativeHeader } from '../../src/modules/chat-shell/components/RunNarrativeHeader';
import { splitAtSafeMarkdownBoundary } from '../../src/shared/lib/oria-core/safeMarkdownBoundary';
import type { RunBlock } from '../../src/entities/run';
import type { RunThreadView } from '../../src/features/run-activity';

function toolBlock(id: string, status: RunBlock['status'] = 'complete'): RunBlock {
  return {
    id,
    kind: 'tool',
    status,
    title: 'bash',
    toolName: 'bash',
    input: { command: `echo ${id}` },
  };
}

const LONG_CMD =
  "system_profiler SPPowerDataType | sed -n '/Battery/,/^$/p'; echo '=== 内存当前状态 ==='; vm_stat | head -8; echo '=== 单核 CPU 基准 ==='; openssl speed -seconds 3 -evp sha256";
const RAW_OUT = '-seconds  openssl speed -evp sha256 ... sha256';

describe('splitActivityMessage / stripActivityMarkup', () => {
  it('parses multiline <detail> commands without leaking raw tags', () => {
    const cmd = "echo '=== a ===';\nopenssl speed -evp sha256";
    const parts = splitActivityMessage(`<action>已运行</action> <detail>${cmd}</detail>`);
    const joined = parts.map((p) => p.text).join('');
    expect(joined).toContain('openssl speed');
    expect(joined).not.toMatch(/<\/?detail>/i);
    expect(joined).not.toMatch(/<\/?action>/i);
  });

  it('strips unclosed <detail> leftovers safely', () => {
    const parts = splitActivityMessage(`<action>已运行</action> <detail>echo '=== 单核 CPU 基准`);
    const joined = parts.map((p) => p.text).join('');
    expect(joined).not.toContain('<detail>');
    expect(joined).toContain('单核');
  });

  it('stripActivityMarkup removes raw tags', () => {
    expect(stripActivityMarkup('<detail>hi</detail>')).toBe('hi');
  });
});

describe('collapseConsecutiveToolBlocks', () => {
  it('collapses multiple command tools into one default-collapsed group', () => {
    const blocks = [toolBlock('a'), toolBlock('b', 'running'), toolBlock('c')];
    const result = collapseConsecutiveToolBlocks(blocks, 'zh', { includeRunning: true });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: 'collapsed' });
    if (result[0] && 'kind' in result[0] && result[0].kind === 'collapsed') {
      expect(result[0].blocks).toHaveLength(3);
      expect(result[0].summary).toMatch(/正在运行命令/);
    }
  });

  it('does not duplicate a single tool as a group', () => {
    const result = collapseConsecutiveToolBlocks([toolBlock('only')], 'zh');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: 'collapsed-tools-only', kind: 'collapsed' });
    expect((result[0] as { summary?: string }).summary).toBeTruthy();
  });
});

describe('RunNarrativeHeader status vs turn running', () => {
  it('never shows 任务已完成 while isRunning; localizes steps summary', () => {
    const threadView = {
      id: 'run-1',
      status: 'complete',
      title: 'Task complete',
      titleKey: 'narrative.complete',
      summary: '5 steps completed.',
      completedCount: 5,
      totalCount: 5,
      hiddenCount: 0,
      hasActivity: true,
      hasChanges: false,
      hasErrors: false,
      items: [],
    } satisfies RunThreadView;

    const html = renderToStaticMarkup(
      <RunNarrativeHeader threadView={threadView} language="zh" isRunning />
    );
    expect(html).not.toContain('任务已完成');
    expect(html).toMatch(/任务动态|正在执行|运行/);
    expect(html).toContain('5 个步骤已完成');
    expect(html).not.toContain('steps completed');
    expect(html).toContain('data-oria-mascot-state="tool"');
  });
});

describe('(a)(b) ToolCard long command + raw output containment', () => {
  it('collapsed: single-line ellipsis classes, no raw output, no overflow class gaps', () => {
    const collapsed = renderToStaticMarkup(
      <ToolCard
        toolName="bash"
        toolInput={{ command: LONG_CMD }}
        toolOutput={RAW_OUT}
        isComplete
        language="zh"
      />
    );
    expect(collapsed).toContain('data-tool-expanded="false"');
    expect(collapsed).toContain('data-tool-activity-summary');
    expect(collapsed).toMatch(/truncate/);
    expect(collapsed).toMatch(/overflow-hidden/);
    expect(collapsed).toMatch(/text-ellipsis|truncate/);
    expect(collapsed).toContain('aria-expanded="false"');
    expect(collapsed).not.toContain('data-tool-code-block');
    expect(collapsed).not.toContain('<detail>');
    expect(collapsed).not.toContain(RAW_OUT);
    expect(collapsed).not.toContain('openssl speed -evp');
  });

  it('expanded: raw output only in bounded scrollable code block', () => {
    const expanded = renderToStaticMarkup(
      <ToolCard
        toolName="bash"
        toolInput={{ command: LONG_CMD }}
        toolOutput={RAW_OUT}
        isComplete
        defaultExpanded
        language="zh"
      />
    );
    expect(expanded).toContain('data-tool-expanded="true"');
    expect(expanded).toContain('data-tool-code-block');
    expect(expanded).toContain('data-tool-code-pre');
    expect(expanded).toContain('max-h-48');
    expect(expanded).toContain('overflow-auto');
    expect(expanded).toContain('whitespace-pre-wrap');
    expect(expanded).toContain('break-words');
    expect(expanded).toContain(RAW_OUT);
    expect(expanded).toContain('结果');
    expect(expanded).not.toContain('Result');
  });
});

describe('(c) Tool card Chinese copy', () => {
  it('zh activity + code labels have no English Running/Ran/Tool/Result/steps completed', () => {
    const zh = toolActivityCopy.zh;
    const samples = [
      zh.commandRunning,
      zh.commandRunningDetail,
      zh.commandRan,
      zh.commandRanDetail,
      zh.toolLabel(false),
      zh.toolLabel(true),
      zh.resultLabel(false),
      zh.resultLabel(true),
    ].join('\n');
    expect(samples).not.toMatch(/\bRunning\b/);
    expect(samples).not.toMatch(/\bRan\b/);
    expect(samples).not.toMatch(/\bTool\b/);
    expect(samples).not.toMatch(/\bResult\b/);
    expect(samples).not.toMatch(/steps completed/i);
    expect(zh.toolLabel(false)).toBe('工具');
    expect(zh.resultLabel(false)).toBe('结果');

    const html = renderToStaticMarkup(
      <ToolCard
        toolName="bash"
        toolInput={{ command: 'uname -a' }}
        toolOutput="Darwin"
        isComplete
        defaultExpanded
        language="zh"
      />
    );
    expect(html).toContain('已运行');
    expect(html).toContain('工具');
    expect(html).toContain('结果');
    expect(html).not.toContain('Running');
    expect(html).not.toContain('Ran ');
    expect(html).not.toContain('>Tool<');
    expect(html).not.toContain('>Result<');
  });

  it('resolves Chinese command labels', () => {
    const activity = resolveToolActivity('bash', { command: 'uname -a' }, 'ran', 'zh');
    expect(activity.parts.some((p) => p.kind === 'action' && p.text === '已运行')).toBe(true);
  });
});

describe('splitAtSafeMarkdownBoundary', () => {
  it('carries bare numbered list markers so tools cannot orphan them', () => {
    const text = '第 1 步：采集\n\n第 2 步：测试\n\n4.\n5.';
    const { sealed, carry } = splitAtSafeMarkdownBoundary(text);
    expect(sealed).toContain('第 2 步');
    expect(carry).toMatch(/4\./);
    expect(carry).toMatch(/5\./);
  });

  it('carries an unclosed fence', () => {
    const { sealed, carry } = splitAtSafeMarkdownBoundary('intro\n```\ncode');
    expect(sealed).toBe('intro');
    expect(carry.startsWith('```')).toBe(true);
  });
});
