/** @vitest-environment jsdom */

import { act } from 'react';
import type { ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageList } from '../../src/modules/chat-shell/components/MessageList';

vi.mock('../../src/features/usage-tracking', () => ({
  UsageWelcomeDashboard: () => <div data-usage-welcome />,
}));

describe('MessageList first-turn welcome gate', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function renderList(props: Partial<ComponentProps<typeof MessageList>> = {}) {
    await act(async () => {
      root.render(
        <MessageList
          sessionId="first-turn"
          messages={[]}
          isResponding={false}
          isStreaming={false}
          streamingText=""
          language="zh"
          {...props}
        />
      );
    });
  }

  it('shows the welcome dashboard only for a truly idle empty conversation', async () => {
    await renderList();

    expect(host.querySelector('[data-usage-welcome]')).not.toBeNull();
    expect(host.querySelector('[data-first-turn-pending]')).toBeNull();
  });

  it.each([
    { name: 'responding', props: { isResponding: true } },
    { name: 'suppressed', props: { suppressWelcome: true } },
  ])('shows a pending surface instead of welcome when $name', async ({ props }) => {
    await renderList(props);

    expect(host.querySelector('[data-usage-welcome]')).toBeNull();
    expect(host.querySelector('[data-first-turn-pending]')).not.toBeNull();
    expect(host.querySelector('[data-first-turn-pending]')?.textContent).toContain('Oria Core');
  });
});
