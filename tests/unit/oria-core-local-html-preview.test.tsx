import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { JSDOM, VirtualConsole } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocalHtmlPreview } from '../../src/modules/oria-shell/components/LocalHtmlPreview';
import { composeOriaCoreLocalHtmlDocument } from '../../src/modules/oria-shell/model/local-html-preview';

type FileTarget = Parameters<typeof LocalHtmlPreview>[0]['target'];
const target: FileTarget = {
  kind: 'file',
  source: '/tmp/session-output/result.html',
  label: 'result.html',
  path: '/tmp/session-output/result.html',
  previewKind: 'text',
  language: 'html',
  content:
    '<button onclick="this.textContent=\'Clicked\'">Run</button>\n<script>missing()</script>',
  byteSize: 100,
  truncated: false,
};

function frame(): HTMLIFrameElement {
  return screen.getByTitle('result.html') as HTMLIFrameElement;
}

function channel(node: HTMLIFrameElement): string {
  return new DOMParser()
    .parseFromString(node.srcdoc, 'text/html')
    .querySelector('script[data-oria-core-local-html-bridge]')!
    .getAttribute('data-oria-core-local-html-bridge')!;
}

function emit(
  node: HTMLIFrameElement,
  overrides: Record<string, unknown> = {},
  source = node.contentWindow
) {
  act(() =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source,
        origin: 'null',
        data: {
          type: 'oria-core-local-html-console',
          channel: channel(node),
          message: 'missing is not defined',
          line: 2,
          ...overrides,
        },
      })
    )
  );
}

describe('local HTML preview', () => {
  let watchListener: ((event: { id: string; path: string; url: string }) => void) | undefined;
  let stopWatch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    stopWatch = vi.fn(async () => ({ ok: true }));
    Object.assign(window, {
      electronAPI: {
        watchPreviewFile: vi.fn(async () => ({ ok: true, id: 'watch-result' })),
        stopPreviewFileWatch: stopWatch,
        onPreviewFileChanged: vi.fn((listener) => {
          watchListener = listener;
          return vi.fn();
        }),
      },
    });
  });
  afterEach(() => {
    cleanup();
    watchListener = undefined;
  });

  it('renders authorized scratch HTML with scripts but without origin or file privileges and shows escaped full source', () => {
    render(<LocalHtmlPreview language="en" sessionId="s1" target={target} />);
    expect(frame().sandbox?.toString() ?? frame().getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame().srcdoc).toContain('onclick="this.textContent=\'Clicked\'"');
    expect(frame().srcdoc).toContain("default-src 'none'");
    expect(frame().srcdoc).not.toContain('<base');
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(
      [...screen.getByTestId('oria-core-local-html-source').querySelectorAll('[data-line-content]')]
        .map((line) => line.textContent)
        .join('\n')
    ).toBe(target.content);
    expect(document.querySelectorAll('script')).toHaveLength(0);
    expect(frame().hidden).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Rendered' }));
    expect(frame().hidden).toBe(false);
  });

  it('reloads through the existing watch and replaces the rendered content and error channel on new resolved contents', async () => {
    const onReload = vi.fn();
    const { rerender, unmount } = render(
      <LocalHtmlPreview language="en" sessionId="s1" target={target} onReload={onReload} />
    );
    await act(async () => {});
    const previousFrame = frame();
    const previousChannel = channel(previousFrame);
    act(() => watchListener?.({ id: 'foreign', path: target.path, url: '' }));
    expect(onReload).not.toHaveBeenCalled();
    act(() => watchListener?.({ id: 'watch-result', path: target.path, url: '' }));
    expect(onReload).toHaveBeenCalledOnce();
    rerender(
      <LocalHtmlPreview
        language="en"
        sessionId="s1"
        target={{ ...target, content: '<p>Updated</p>' }}
        onReload={onReload}
      />
    );
    expect(frame().srcdoc).toContain('<p>Updated</p>');
    expect(channel(frame())).not.toBe(previousChannel);
    unmount();
    expect(stopWatch).toHaveBeenCalledWith('watch-result');
  });

  it('refreshes the live document even when re-resolving returns the same file content', async () => {
    const onReload = vi.fn();
    render(<LocalHtmlPreview language="en" target={target} onReload={onReload} />);
    const previousChannel = channel(frame());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reload preview' }));
    });
    expect(onReload).toHaveBeenCalledOnce();
    expect(channel(frame())).not.toBe(previousChannel);
  });

  it('accepts errors only from the current frame and channel, then sends bounded errors with file and source context', () => {
    const onSendToAI = vi.fn();
    const { rerender } = render(
      <LocalHtmlPreview language="en" sessionId="s1" target={target} onSendToAI={onSendToAI} />
    );
    const current = frame();
    emit(current, {}, window);
    emit(current, { channel: 'other-tab' });
    emit(current, { type: 'another-bridge' });
    emit(current, { message: { unexpected: true } });
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          source: current.contentWindow,
          origin: 'https://foreign.example',
          data: {
            type: 'oria-core-local-html-console',
            channel: channel(current),
            message: 'wrong origin',
          },
        })
      )
    );
    expect(screen.queryByRole('button', { name: 'Send console errors to AI' })).toBeNull();
    emit(current);
    expect(
      screen
        .getByRole('button', { name: 'Send console errors to AI' })
        .closest('[data-oria-core-preview-console]')
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send console errors to AI' }));
    expect(onSendToAI).toHaveBeenLastCalledWith(
      expect.stringContaining('/tmp/session-output/result.html')
    );
    expect(onSendToAI.mock.lastCall![0]).toContain('missing is not defined');
    expect(onSendToAI.mock.lastCall![0]).toContain('2 | <script>missing()</script>');
    emit(current, { message: 'x'.repeat(100_000) });
    fireEvent.click(screen.getByRole('button', { name: 'Send console errors to AI' }));
    expect(onSendToAI.mock.lastCall![0].length).toBeLessThanOrEqual(12_000);
    const oldChannel = channel(current);
    rerender(
      <LocalHtmlPreview language="en" sessionId="s2" target={target} onSendToAI={onSendToAI} />
    );
    emit(frame(), { channel: oldChannel });
    expect(screen.queryByRole('button', { name: 'Send console errors to AI' })).toBeNull();
  });

  it('clears errors after a resolved file update and keeps capture active in source mode', async () => {
    const onSendToAI = vi.fn();
    const { rerender } = render(
      <LocalHtmlPreview language="zh" target={target} onSendToAI={onSendToAI} />
    );
    emit(frame());
    expect(screen.getByRole('button', { name: '发给 AI 修复' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '源码' }));
    const source = screen.getByTestId('oria-core-local-html-source');
    await waitFor(() => expect(source.querySelector('[data-syntax-token]')).toBeTruthy());
    emit(frame(), { message: 'source mode error' });
    fireEvent.click(screen.getByRole('button', { name: '发给 AI 修复' }));
    expect(onSendToAI.mock.lastCall![0]).toContain('source mode error');
    rerender(
      <LocalHtmlPreview
        language="zh"
        target={{ ...target, content: '<p>Fixed</p>' }}
        onSendToAI={onSendToAI}
      />
    );
    await waitFor(() => expect(source.querySelector('[data-syntax-token]')).toBeTruthy());
    expect(source.textContent).toContain('Fixed');
    expect(screen.queryByRole('button', { name: '发给 AI 修复' })).toBeNull();
  });

  it('keeps only the bounded console tail and exposes truncation from the authorized reader', () => {
    render(<LocalHtmlPreview language="en" target={{ ...target, truncated: true }} />);
    for (let index = 0; index < 205; index++) emit(frame(), { message: `problem-${index}` });
    expect(screen.getByRole('status').textContent).toContain('Preview truncated');
    fireEvent.click(screen.getByRole('button', { name: 'Expand console' }));
    expect(screen.queryByText('problem-0')).toBeNull();
    expect(screen.getByText('problem-5')).toBeTruthy();
    expect(screen.getByText('problem-204')).toBeTruthy();
  });
});

describe('local HTML error instrumentation', () => {
  it('preserves real button interaction and catches initial user script errors in an executing document', () => {
    const postMessage = vi.fn();
    const guest = new JSDOM(
      composeOriaCoreLocalHtmlDocument(
        '<button onclick="this.textContent=\'Clicked\'">Run</button>\n<script>console.error("boot error"); throw new Error("initial failure")</script>',
        'executing-document'
      ),
      {
        runScripts: 'dangerously',
        includeNodeLocations: true,
        virtualConsole: new VirtualConsole(),
        beforeParse(window) {
          Object.defineProperty(window, 'parent', { value: { postMessage } });
        },
      }
    );
    try {
      const button = guest.window.document.querySelector('button')!;
      button.click();
      expect(button.textContent).toBe('Clicked');
      const messages = postMessage.mock.calls.map(([message]) => message);
      expect(messages.some((message) => message.message === 'boot error')).toBe(true);
      expect(messages.find((message) => message.message.includes('initial failure'))).toMatchObject(
        { channel: 'executing-document', line: 2 }
      );
    } finally {
      guest.window.close();
    }
  });

  it('runs before user scripts and forwards console errors, uncaught errors and rejections without forwarding warnings', () => {
    const html = composeOriaCoreLocalHtmlDocument(
      '<script>throw new Error("user error")</script>',
      'channel-1'
    );
    const document = new DOMParser().parseFromString(html, 'text/html');
    const scripts = [...document.querySelectorAll('script')];
    const handlers: Record<string, (event: Record<string, unknown>) => void> = {};
    const postMessage = vi.fn();
    const console = { error: vi.fn(), warn: vi.fn() };
    const guest = {
      console,
      addEventListener: (name: string, callback: (typeof handlers)[string]) => {
        handlers[name] = callback;
      },
    };
    expect(scripts[1].textContent).toContain('throw new Error("user error")');
    new Function('window', 'parent', scripts[0].textContent!)(guest, { postMessage });
    console.error('console error', { state: 'failed' });
    handlers.error({ message: 'uncaught', lineno: 10, filename: 'about:srcdoc' });
    handlers.unhandledrejection({ reason: new Error('rejected') });
    console.warn('warning only');
    const messages = postMessage.mock.calls.map(([message]) => message);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatchObject({
      type: 'oria-core-local-html-console',
      channel: 'channel-1',
      message: 'console error {"state":"failed"}',
    });
    expect(messages[1].message).toBe('uncaught');
    expect(messages[2].message).toContain('rejected');
    expect(messages[1].line).toBe(1);
  });

  it('does not move full-document source lines when installing the error bridge', () => {
    const html = composeOriaCoreLocalHtmlDocument(
      '<!DOCTYPE html>\n<html><head></head>\n<body>\n<script>missing()</script></body></html>',
      'full-document'
    );
    const bridge = new DOMParser().parseFromString(html, 'text/html').querySelector('script')!;
    const handlers: Record<string, (event: Record<string, unknown>) => void> = {};
    const postMessage = vi.fn();
    new Function('window', 'parent', bridge.textContent!)(
      {
        console: { error() {} },
        addEventListener: (name: string, handler: (typeof handlers)[string]) => {
          handlers[name] = handler;
        },
      },
      { postMessage }
    );
    handlers.error({ message: 'missing is not defined', lineno: 4 });
    expect(postMessage.mock.lastCall![0]).toMatchObject({
      message: 'missing is not defined',
      line: 4,
    });
  });
});
