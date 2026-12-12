import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { McpSourcePanel, parseMcpSourceCommand } from '@/features/mcp-config';

function render(command: string, language = 'en') {
  const result = parseMcpSourceCommand(command);
  return renderToStaticMarkup(
    <McpSourcePanel isOpen result={result} language={language} onClose={vi.fn()} />
  );
}

describe('McpSourcePanel', () => {
  it('renders a resolved template with its command preview on first paint', () => {
    const html = render('/source filesystem ~/项目');
    expect(html).toContain('Filesystem');
    expect(html).toContain('stdio');
    // Command preview includes the npx server package and the folder arg.
    expect(html).toContain('@modelcontextprotocol/server-filesystem');
    expect(html).toContain('~/项目');
    expect(html).toContain('Add source');
  });

  it('collects a Notion token as a password field, never a plain text input', () => {
    const html = render('/source notion');
    expect(html).toContain('Notion integration token');
    expect(html).toContain('type="password"');
    expect(html).toContain('Credentials stay on this machine');
  });

  it('requires a GitHub token instead of offering the unsupported stdio OAuth path', () => {
    const html = render('/source github');
    expect(html).toContain('GitHub');
    expect(html).toContain('GitHub personal access token');
    expect(html).toContain('type="password"');
    expect(html).toContain('Add with token');
    expect(html).not.toContain('OAuth');
  });

  it('renders a custom HTTP source from a bare URL', () => {
    const html = render('/source https://example.com/mcp');
    expect(html).toContain('Custom HTTP');
    expect(html).toContain('https://example.com/mcp');
  });

  it('shows a picker when the command is ambiguous', () => {
    const html = render('/source');
    expect(html).toContain('pick one');
    expect(html).toContain('Filesystem');
    expect(html).toContain('GitHub');
  });

  it('localizes to Chinese', () => {
    const html = render('/source filesystem ~/项目', 'zh');
    expect(html).toContain('添加 MCP 数据源');
    expect(html).toContain('添加数据源');
  });
});
