import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ToolCard,
  resolveToolActivity,
  splitActivityMessage,
  truncateToolActivityContent,
  TOOL_ACTIVITY_TRUNCATE_LIMIT,
} from '../../src/modules/chat-shell/components/ToolCard';

function partText(parts: Array<{ kind: string; text: string }>): string {
  return parts.map((part) => part.text).join('');
}

describe('tool activity dispatch (Codex I dispatcher mirror)', () => {
  it('maps read to run-command icon with basename target', () => {
    const activity = resolveToolActivity('read', { path: 'src/auth/login.ts' }, 'running');
    expect(activity.icon).toBe('run-command');
    expect(activity.tone).toBe('default');
    expect(partText(activity.parts)).toBe('正在读取 login.ts');
    expect(activity.parts[0]).toMatchObject({ kind: 'action', text: '正在读取' });
    expect(activity.parts[2]).toMatchObject({ kind: 'detail', text: 'login.ts' });
  });

  it('uses the English default when language=en (read)', () => {
    const activity = resolveToolActivity('read', { path: 'src/auth/login.ts' }, 'running', 'en');
    expect(partText(activity.parts)).toBe('Reading login.ts');
  });

  it('maps search with a query to the query message', () => {
    const activity = resolveToolActivity('grep', { pattern: 'useCallback' }, 'running');
    expect(activity.icon).toBe('code-searching');
    expect(partText(activity.parts)).toBe('正在搜索 useCallback');
  });

  it('prefers folder over query for search when a path is present', () => {
    const activity = resolveToolActivity(
      'search',
      { path: 'packages/api/src', query: 'route' },
      'running'
    );
    expect(partText(activity.parts)).toBe('正在搜索 src 文件夹中的文件');
  });

  it('falls back to the files message when search carries neither path nor query', () => {
    const activity = resolveToolActivity('grep', {}, 'running');
    expect(partText(activity.parts)).toBe('正在搜索文件');
  });

  it('maps web_search to the search query activity row', () => {
    const activity = resolveToolActivity('web_search', { query: 'vitest setup' }, 'running');
    expect(activity.icon).toBe('code-searching');
    expect(partText(activity.parts)).toBe('正在搜索 vitest setup');
  });

  it('maps ls with a path to the list folder message', () => {
    const activity = resolveToolActivity('ls', { path: 'src/' }, 'running');
    expect(activity.icon).toBe('list-files');
    expect(partText(activity.parts)).toBe('正在列出 src 文件夹中的文件');
  });

  it('maps ls without a path to the list files message', () => {
    const activity = resolveToolActivity('ls', {}, 'running');
    expect(partText(activity.parts)).toBe('正在列出文件');
  });

  it('maps bash to the command state machine with detail', () => {
    const running = resolveToolActivity('bash', { command: 'npm run build' }, 'running');
    expect(running.icon).toBe('run-command');
    expect(partText(running.parts)).toBe('正在运行 npm run build');

    const ran = resolveToolActivity('bash', { command: 'npm run build' }, 'ran');
    expect(partText(ran.parts)).toBe('已运行 npm run build');
  });

  it('renders tool name · path when no command field exists (write/edit)', () => {
    const ran = resolveToolActivity('write', { path: 'src/auth/login.ts' }, 'ran');
    expect(partText(ran.parts)).toBe('已运行 write · login.ts');
  });

  it('marks failed tools with the ran text and a warning tone', () => {
    const failed = resolveToolActivity('bash', { command: 'npm run build' }, 'failed');
    expect(failed.tone).toBe('warning');
    expect(partText(failed.parts)).toBe('已运行 npm run build');
  });

  it('supports the stopped phase for future interrupted signals', () => {
    const stopped = resolveToolActivity('bash', { command: 'npm run dev' }, 'stopped');
    expect(stopped.icon).toBe('stop');
    expect(partText(stopped.parts)).toBe('已停止 npm run dev');
  });

  it('keeps bare <action> messages as a single action part', () => {
    const parts = splitActivityMessage('<action>已运行命令</action>');
    expect(parts).toEqual([{ kind: 'action', text: '已运行命令' }]);
  });

  it('preserves the inter-tag whitespace as a text part', () => {
    const parts = splitActivityMessage('<action>已运行</action> <detail>git status</detail>');
    expect(parts).toEqual([
      { kind: 'action', text: '已运行' },
      { kind: 'text', text: ' ' },
      { kind: 'detail', text: 'git status' },
    ]);
  });

  it('truncates over-limit content and flags the truncated state', () => {
    const long = 'x'.repeat(TOOL_ACTIVITY_TRUNCATE_LIMIT + 10);
    const truncated = truncateToolActivityContent(long);
    expect(truncated.truncated).toBe(true);
    expect(truncated.text.length).toBe(TOOL_ACTIVITY_TRUNCATE_LIMIT + 2); // + "\n…"
    expect(truncateToolActivityContent('short').truncated).toBe(false);
  });
});

describe('ToolCard rendering (ivs/evs chrome mirror)', () => {
  it('renders the activity header row with data attributes', () => {
    const html = renderToStaticMarkup(
      <ToolCard toolName="read" toolInput={{ path: 'src/auth/login.ts' }} isRunning />
    );

    expect(html).toContain('data-tool-activity-card');
    expect(html).toContain('data-tool-name="read"');
    expect(html).toContain('正在读取');
    expect(html).toContain('login.ts');
    expect(html).toContain('aria-expanded="false"');
  });

  it('renders Tool/Result code block labels when expanded (zh)', () => {
    const html = renderToStaticMarkup(
      <ToolCard
        toolName="bash"
        toolInput={{ command: 'npm run build' }}
        toolOutput="Build succeeded"
        isComplete
        defaultExpanded
      />
    );

    // 富文本按 <action>/<detail> 分段渲染（H_s 语义），文本片段间有 span 边界
    expect(html).toContain('已运行');
    expect(html).toContain('npm run build');
    expect(html).toContain('工具');
    expect(html).toContain('结果');
    expect(html).toContain('Build succeeded');
    expect(html).not.toContain('已截断');
  });

  it('switches the label to the truncated variant for long content', () => {
    const html = renderToStaticMarkup(
      <ToolCard
        toolName="bash"
        toolInput={{ command: 'npm run build' }}
        toolOutput={'y'.repeat(TOOL_ACTIVITY_TRUNCATE_LIMIT + 1)}
        isComplete
        defaultExpanded
      />
    );

    expect(html).toContain('结果（已截断）');
  });

  it('renders toolActivity copy in English when language=en', () => {
    const html = renderToStaticMarkup(
      <ToolCard toolName="read" toolInput={{ path: 'src/auth/login.ts' }} isRunning language="en" />
    );

    expect(html).toContain('Reading');
    expect(html).toContain('login.ts');
    expect(html).toContain('font-semibold">Reading');
  });

  it('omits the output segment when there is no tool output', () => {
    const html = renderToStaticMarkup(
      <ToolCard toolName="bash" toolInput={{ command: 'npm run build' }} isRunning defaultExpanded />
    );

    expect(html).toContain('工具');
    expect(html).not.toContain('结果');
  });

  it('keeps the collapse chevron rotation state while expanded', () => {
    const html = renderToStaticMarkup(
      <ToolCard toolName="bash" toolInput={{ command: 'npm run build' }} isComplete defaultExpanded />
    );

    expect(html).toContain('rotate-90');
    expect(html).toContain('aria-expanded="true"');
  });
});
