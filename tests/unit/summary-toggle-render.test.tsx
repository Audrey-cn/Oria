import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CodexHeader } from '../../src/widgets/codex-shell/ui/CodexHeader';

describe('summary toggle rendering', () => {
  it('does not render the removed summary toggle', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    vi.stubGlobal('window', { localStorage: { getItem: () => null, setItem: () => undefined } });
    try {
      const html = renderToStaticMarkup(
        <CodexHeader
          title="Task"
          language="en"
          activityCount={4}
          activityStatus="running"
          isWorkspaceOpen={false}
          isProgressOpen={false}
          activeView="files"
          isSidebarOpen={true}
          threadId="thread-1"
          onToggleSidebar={() => undefined}
          onToggleProgress={() => undefined}
        />
      );
      const button = html.match(/<button[^>]*data-shell-toggle-progress[\s\S]*?<\/button>/)?.[0];

      expect(button).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
