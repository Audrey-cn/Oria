// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';
import { OutputArtifacts } from '../../src/modules/chat-shell/components/OutputArtifacts';
import {
  buildOriaCoreActivitySnapshot,
  inferOriaCoreToolArtifact,
  projectOriaCoreToolEvent,
} from '../../src/modules/oria-shell/model/oriaCoreActivityAdapter';
import { buildOriaCoreTurnOutcomeIndex } from '../../src/modules/oria-shell/model/oriaCoreTurnOutcomes';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('infers write outputs into completed turn outcomes', () => {
  const tools = projectOriaCoreToolEvent([], {
    type: 'tool.complete',
    receivedAt: 1,
    payload: {
      tool_id: 'write',
      name: 'write_file',
      args: { path: 'demo.md' },
      result: 'Wrote /workspace/demo.png',
    },
  } as Parameters<typeof projectOriaCoreToolEvent>[1]);
  const snapshot = buildOriaCoreActivitySnapshot('s', tools, []);
  const index = buildOriaCoreTurnOutcomeIndex({
    sessionId: 's',
    events: snapshot.events,
    turnStatus: 'complete',
    messages: [],
    streamingText: '',
    registeredArtifacts: [],
  });
  expect(index.latest?.outputs.map((o) => o.kind).sort()).toEqual(['file', 'image']);
});
it.each([
  ['write_file', {}, 'Wrote /path/a.md', ['/path/a.md']],
  ['save_file', {}, 'Saved /path/a.md', ['/path/a.md']],
  ['create_file', {}, 'Created /path/a.md', ['/path/a.md']],
  ['edit_file', {}, 'Updated /path/a.md', ['/path/a.md']],
  ...['path', 'file', 'filepath', 'output'].flatMap((key) => [
    ['write_file', { [key]: '/path/a.md' }, '', ['/path/a.md']],
    ['generate_image', {}, { [key]: '/path/a.png' }, ['/path/a.png']],
    ['render', {}, JSON.stringify({ [key]: '/path/a.png' }), ['/path/a.png']],
  ]),
  ...['read_file', 'grep', 'search', 'write_file'].flatMap((name) => [
    [name, {}, 'Found /workspace/a.ts and "package.json"', undefined],
  ]),
  ...['read_file', 'grep', 'search'].flatMap((name) => [
    [name, { path: '/workspace/a.ts' }, 'Wrote /path/a.md', undefined],
    [name, {}, { path: '/workspace/a.ts' }, undefined],
    [name, {}, '{"output":"package.json"}', undefined],
  ]),
])('infers only explicit write outputs (%s, %j, %j)', (name, args, result, expected) => {
  const tools = projectOriaCoreToolEvent([], {
    type: 'tool.complete',
    receivedAt: 1,
    payload: { tool_id: 'tool', name, args, result },
  } as Parameters<typeof projectOriaCoreToolEvent>[1]);
  expect(inferOriaCoreToolArtifact(tools[0]!)?.targets?.map((target) => target.value)).toEqual(
    expected
  );
});
it('loads local images through scoped bridge and refuses unsafe reads', async () => {
  const read = vi.fn().mockResolvedValue({ ok: true, dataUrl: 'data:image/png;base64,YQ==' });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { filesystem: { readFileDataUrl: read } },
  });
  const view = render(
    <MarkdownRenderer language="en" sessionId="s" content="![x](/workspace/a.png)" />
  );
  await waitFor(() =>
    expect(view.container.querySelector('img')?.src).toBe('data:image/png;base64,YQ==')
  );
  expect(read).toHaveBeenCalledWith('/workspace/a.png', 's');
  read.mockResolvedValue({ ok: false });
  view.rerender(
    <MarkdownRenderer language="en" sessionId="s" content="![secret](file:///etc/secret.png)" />
  );
  await waitFor(() => expect(read).toHaveBeenCalledWith('/etc/secret.png', 's'));
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.querySelector('[data-inline-file-chip]')).toBeTruthy();
});
it('renders remote thumbnails and file chips', () => {
  const view = render(
    <MarkdownRenderer
      language="en"
      content={'![x](https://example.com/a.png)\n\n[note](/workspace/note.md)'}
      onOpenFile={vi.fn()}
    />
  );
  expect(view.container.querySelector('img')?.src).toBe('https://example.com/a.png');
  expect(view.container.querySelector('[data-inline-file-chip]')).toBeTruthy();
});
it('opens compact artifact cards directly in the right panel without a bottom action row', () => {
  const open = vi.fn();
  const { container } = render(
    <OutputArtifacts
      taskSessionId="s"
      language="en"
      onNavigateWorkspace={open}
      outcome={{
        id: 'o',
        sessionId: 's',
        runId: 'r',
        status: 'complete',
        startedAt: new Date(),
        updatedAt: new Date(),
        outputs: [{ id: 'f', kind: 'file', value: '/workspace/note.html', title: 'note.html' }],
      }}
    />
  );
  expect(screen.queryByText('Copy path')).toBeNull();
  expect(screen.queryByText('Open with default app')).toBeNull();
  expect(screen.queryByText('Reveal in folder')).toBeNull();
  expect(container.querySelectorAll('[data-artifact-kind]')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: /^Generated file: note\.html HTML$/ }));
  expect(open).toHaveBeenCalledWith({
    view: 'file',
    source: 'task-outcome',
    artifact: { type: 'file', path: '/workspace/note.html' },
  });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['url', 'preview', 'remote-file'] as const)(
  'routes %s cards directly to the right preview panel',
  (kind) => {
    const navigate = vi.fn();
    render(
      <OutputArtifacts
        taskSessionId="s"
        language="en"
        onNavigateWorkspace={navigate}
        outcome={{
          id: 'o',
          sessionId: 's',
          status: 'complete',
          startedAt: new Date(),
          updatedAt: new Date(),
          outputs: [
            {
              id: kind === 'url' ? 'preview:web' : 'web',
              kind,
              value: 'https://example.test/report.html',
              title: 'report.html',
            },
          ],
        }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Generated|^Remote file/ }));
    expect(navigate).toHaveBeenCalledWith({
      view: 'preview',
      previewUrl: 'https://example.test/report.html',
      placement: 'right',
      source: 'task-outcome',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  }
);

it('JSON error write results do not become outputs', () => {
  const tools = projectOriaCoreToolEvent([], {
    ownerId: 1,
    receivedAt: 1,
    type: 'tool.complete',
    session_id: 's',
    payload: {
      tool_id: 'w-err',
      name: 'write_file',
      args: { path: '/workspace/denied.md' },
      result: '{"error":"permission denied"}',
    },
  } as Parameters<typeof projectOriaCoreToolEvent>[1]);
  const snapshot = buildOriaCoreActivitySnapshot('s', tools, []);
  const index = buildOriaCoreTurnOutcomeIndex({
    sessionId: 's',
    events: snapshot.events,
    turnStatus: 'complete',
    messages: [],
    streamingText: '',
    registeredArtifacts: [],
  });
  expect(index.latest?.outputs ?? []).toEqual([]);
});
