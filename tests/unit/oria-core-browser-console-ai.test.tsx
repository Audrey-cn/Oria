import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OriaCoreBrowserTab } from '../../src/modules/oria-shell/components/OriaCoreBrowserTab';

type ConsoleEvent = {
  scopeId: string;
  level: number;
  message: string;
  line: number;
  sourceId: string;
};
const scopeId = 'oria-core-preview:s1:tab1';

// The native view is an Electron boundary; preserve the real React toolbar,
// console subscription, navigation handlers and callback action.
vi.mock('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace', () => ({
  OriaCorePreviewBoundsGate: class {
    setVisible() {}
    beginOpen() {
      return 1;
    }
    markReady() {}
    isCurrent() {
      return true;
    }
    fail() {}
    reportBounds() {}
    invalidate() {}
  },
  openOriaCoreUrlPreview: vi.fn(async () => undefined),
}));

describe('browser console errors to AI', () => {
  let consoleListeners: Set<(event: ConsoleEvent) => void>;
  let urlListeners: Set<(event: { scopeId: string; url: string }) => void>;
  beforeEach(() => {
    consoleListeners = new Set();
    urlListeners = new Set();
    Object.assign(window, {
      electronAPI: {
        browserView: {
          setBounds: vi.fn(async () => ({ ok: true })),
          onConsoleMessage: (listener: (event: ConsoleEvent) => void) => {
            consoleListeners.add(listener);
            return () => consoleListeners.delete(listener);
          },
          onUrlChanged: (listener: (event: { scopeId: string; url: string }) => void) => {
            urlListeners.add(listener);
            return () => urlListeners.delete(listener);
          },
        },
      },
    });
  });
  afterEach(cleanup);

  function emit(overrides: Partial<ConsoleEvent> = {}) {
    act(() =>
      consoleListeners.forEach((listener) =>
        listener({
          scopeId,
          level: 3,
          message: 'Cannot read title',
          line: 17,
          sourceId: 'http://localhost:3000/app.js',
          ...overrides,
        })
      )
    );
  }

  function renderBrowser(url: string) {
    return render(
      <OriaCoreBrowserTab
        sessionId="s1"
        tabId="tab1"
        language="en"
        target={{ kind: 'url', source: url, label: 'Example', url }}
      />
    );
  }

  it.each([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://[::1]:3000',
    'file:///tmp/page.html',
  ])('docks a collapsed console by default for %s', (url) => {
    const { container } = renderBrowser(url);
    expect(container.querySelector('[data-oria-core-preview-console]')).not.toBeNull();
    expect(container.querySelector('[data-oria-core-preview-console-list]')).toBeNull();
  });

  it('opens the collapsed console through Site Settings and shows only scoped logs', () => {
    const { container } = renderBrowser('https://github.com');
    const list = () => container.querySelector('[data-oria-core-preview-console-list]');
    expect(list()).toBeNull();
    emit({ scopeId: 'foreign', message: 'Foreign log' });
    emit({ level: 1, message: 'Page log' });
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show console' }));
    expect(list()).not.toBeNull();
    expect(screen.queryByText('Page log')).not.toBeNull();
    expect(screen.queryByText('Foreign log')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Site settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide console' }));
    expect(list()).toBeNull();
  });

  it('shows no action for warnings or foreign tabs and sends errors through its dedicated composer callback', () => {
    const onSendToAI = vi.fn();
    const evidence = vi.fn();
    render(
      <OriaCoreBrowserTab
        sessionId="s1"
        tabId="tab1"
        language="en"
        target={{
          kind: 'url',
          source: 'http://localhost:3000',
          label: 'Example',
          url: 'http://localhost:3000',
        }}
        onSendToAI={onSendToAI}
        onBrowserEvidence={evidence}
      />
    );
    emit({ level: 2, message: 'warning' });
    emit({ scopeId: 'oria-core-preview:s1:another-tab' });
    expect(screen.queryByRole('button', { name: 'Send console errors to AI' })).toBeNull();
    emit();
    fireEvent.click(screen.getByRole('button', { name: 'Send console errors to AI' }));
    expect(onSendToAI.mock.lastCall![0]).toContain('http://localhost:3000');
    expect(onSendToAI.mock.lastCall![0]).toContain('Cannot read title');
    expect(onSendToAI.mock.lastCall![0]).toContain('app.js:17');
    expect(onSendToAI.mock.lastCall![0]).not.toContain('warning');
    expect(evidence).not.toHaveBeenCalled();
  });

  it('collects errors while hidden, clears at scoped navigation and isolates a changed session', () => {
    const onSendToAI = vi.fn();
    const { rerender } = render(
      <OriaCoreBrowserTab
        sessionId="s1"
        tabId="tab1"
        language="zh"
        previewVisible={false}
        target={{
          kind: 'url',
          source: 'http://localhost:3000',
          label: 'App',
          url: 'http://localhost:3000',
        }}
        onSendToAI={onSendToAI}
      />
    );
    emit();
    expect(screen.getByRole('button', { name: '发给 AI 修复' })).toBeTruthy();
    act(() =>
      urlListeners.forEach((listener) =>
        listener({ scopeId: 'foreign', url: 'https://next.example' })
      )
    );
    expect(screen.getByRole('button', { name: '发给 AI 修复' })).toBeTruthy();
    act(() =>
      urlListeners.forEach((listener) => listener({ scopeId, url: 'https://next.example' }))
    );
    expect(screen.queryByRole('button', { name: '发给 AI 修复' })).toBeNull();
    emit();
    rerender(
      <OriaCoreBrowserTab sessionId="s2" tabId="tab1" language="zh" onSendToAI={onSendToAI} />
    );
    emit();
    expect(screen.queryByRole('button', { name: '发给 AI 修复' })).toBeNull();
  });

  it('offers repair only in the console for local pages, never for public sites or typed draft URLs', () => {
    const onSendToAI = vi.fn();
    const { rerender } = render(
      <OriaCoreBrowserTab
        sessionId="s1"
        tabId="tab1"
        language="zh"
        target={{
          kind: 'url',
          source: 'https://www.python.org',
          label: 'Python',
          url: 'https://www.python.org',
        }}
        onSendToAI={onSendToAI}
      />
    );
    emit();
    expect(screen.queryByRole('button', { name: '发给 AI 修复' })).toBeNull();
    fireEvent.change(screen.getByDisplayValue('https://www.python.org'), {
      target: { value: 'http://localhost:3000' },
    });
    expect(screen.queryByRole('button', { name: '发给 AI 修复' })).toBeNull();
    rerender(
      <OriaCoreBrowserTab
        sessionId="s1"
        tabId="tab1"
        language="zh"
        target={{
          kind: 'url',
          source: 'http://localhost:3000',
          label: 'App',
          url: 'http://localhost:3000',
        }}
        onSendToAI={onSendToAI}
      />
    );
    emit();
    const action = screen.getByRole('button', { name: '发给 AI 修复' });
    expect(action.closest('[data-oria-core-preview-console]')).toBeTruthy();
    expect(action.closest('[data-preview-toolbar]')).toBeNull();
  });

  it('caps error payload size and clears errors when the toolbar begins a navigation', () => {
    const onSendToAI = vi.fn();
    render(
      <OriaCoreBrowserTab
        sessionId="s1"
        tabId="tab1"
        language="en"
        target={{
          kind: 'url',
          source: 'http://localhost:3000',
          label: 'Example',
          url: 'http://localhost:3000',
        }}
        onSendToAI={onSendToAI}
      />
    );
    for (let index = 0; index < 15; index++)
      emit({ message: `problem-${index}: ${'x'.repeat(4000)}` });
    fireEvent.click(screen.getByRole('button', { name: 'Send console errors to AI' }));
    expect(onSendToAI.mock.lastCall![0].length).toBeLessThanOrEqual(12_000);
    expect(onSendToAI.mock.lastCall![0]).toContain('problem-14');
    expect(onSendToAI.mock.lastCall![0]).not.toContain('problem-0:');
    const address = screen.getByDisplayValue('http://localhost:3000');
    fireEvent.change(address, { target: { value: 'https://next.example' } });
    fireEvent.keyDown(address, { key: 'Enter' });
    expect(screen.queryByRole('button', { name: 'Send console errors to AI' })).toBeNull();
  });
});
