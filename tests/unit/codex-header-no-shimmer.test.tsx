import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CodexHeader } from '../../src/widgets/codex-shell/ui/CodexHeader';
import type { ChatMessage } from '../../src/entities/session';

describe('CodexHeader title during a running turn', () => {
  const messages: ChatMessage[] = [
    { id: 'm1', role: 'user', content: 'Inspect', timestamp: new Date(0) },
  ];

  it.each([
    ['title-menu branch', messages],
    ['plain title branch', [] as ChatMessage[]],
  ])('keeps a single title without status text or shimmer bars (%s)', (_branch, threadMessages) => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    vi.stubGlobal('window', { localStorage: { getItem: () => null, setItem: () => undefined } });
    try {
      const html = renderToStaticMarkup(
        <CodexHeader
          title="Task"
          language="zh"
          activityCount={24}
          activityStatus="running"
          isWorkspaceOpen={false}
          isProgressOpen={false}
          activeView={null}
          isSidebarOpen
          threadId="thread-1"
          messages={threadMessages}
          onToggleSidebar={() => undefined}
        />
      );
      const header = new DOMParser().parseFromString(html, 'text/html');
      expect(header.querySelector('[data-shell-header-title]')?.textContent).toBe('Task');
      expect(html).not.toContain('正在执行 (24)');
      expect(html).not.toContain('shimmer-line');
      expect(html).not.toContain('animate-ping');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
