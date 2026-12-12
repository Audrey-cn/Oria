import { describe, expect, it, vi } from 'vitest';

import {
  emptyOriaCoreDesktopWorkspaceState,
  readWorkspacePreview,
  reduceOriaCoreDesktopWorkspaceState,
  type OriaCoreDesktopWorkspaceState,
} from '../../src/modules/oria-shell/model/desktop-workspace-state';

const urlTarget = {
  kind: 'url' as const,
  source: 'https://example.com',
  label: 'Example',
  url: 'https://example.com',
};

const fileTarget = {
  kind: 'file' as const,
  source: './notes.md',
  label: 'notes.md',
  path: '/workspace/notes.md',
  previewKind: 'text' as const,
  language: 'markdown',
  content: '# private preview source',
  byteSize: 24,
  truncated: false,
};

function reduce(
  state: OriaCoreDesktopWorkspaceState,
  action: Parameters<typeof reduceOriaCoreDesktopWorkspaceState>[1]
) {
  return reduceOriaCoreDesktopWorkspaceState(state, action);
}

describe('preview.close 定点关闭（2026-08-27 勘误 #1）', () => {
  it('按 tabId 精确移除对应 previewTab，不误删其它 tab', () => {
    let state = reduce(emptyOriaCoreDesktopWorkspaceState(), {
      type: 'preview.open',
      sessionId: 's1',
      target: urlTarget,
      focus: true,
    });
    state = reduce(state, {
      type: 'preview.open',
      sessionId: 's1',
      target: {
        ...urlTarget,
        url: 'https://other.test',
        label: 'Other',
        source: 'https://other.test',
      },
      focus: false,
    });
    expect(state.s1!.previewTabs).toHaveLength(2);

    // strip 关闭第一个 url tab：reducer payload 同点删除，active 落到剩余 tab
    const next = reduce(state, {
      type: 'preview.close',
      sessionId: 's1',
      tabId: 'url:https://example.com',
    });
    expect(next.s1!.previewTabs.map((tab) => tab.id)).toEqual(['url:https://other.test']);
    expect(next.s1!.activePreviewId).toBe('url:https://other.test');
  });

  it('关闭不存在的 tabId 是 no-op；被关的是激活 tab 时 active 落到最后一个', () => {
    let state = reduce(emptyOriaCoreDesktopWorkspaceState(), {
      type: 'preview.open',
      sessionId: 's1',
      target: urlTarget,
      focus: true,
    });
    expect(reduce(state, { type: 'preview.close', sessionId: 's1', tabId: 'url:missing' })).toBe(
      state
    );
    const next = reduce(state, {
      type: 'preview.close',
      sessionId: 's1',
      tabId: 'url:https://example.com',
    });
    expect(next.s1!.previewTabs).toEqual([]);
    expect(next.s1!.activePreviewId).toBeNull();
    expect(next.s1!.activeView).toBe('files');
  });
});

describe('Hermes desktop workspace state', () => {
  it('replaces one stable browser payload through redirects instead of retaining URL-derived records', () => {
    let state = emptyOriaCoreDesktopWorkspaceState();
    for (const url of ['https://one.test/', 'https://two.test/', 'https://three.test/']) {
      state = reduce(state, {
        type: 'preview.open',
        sessionId: 'stable',
        target: { ...urlTarget, url },
        focus: true,
        origin: 'tab-nav',
        tabId: 'preview',
      });
    }
    expect(state.stable.previewTabs).toHaveLength(1);
    expect(state.stable.activePreviewId).toBe('preview');
    expect(state.stable.previewTabs[0]).toMatchObject({
      id: 'preview',
      target: { url: 'https://three.test/' },
    });
  });
  it('opens resolved URL and file targets as immutable session-scoped tabs', () => {
    const empty = emptyOriaCoreDesktopWorkspaceState();
    const withUrl = reduce(empty, {
      type: 'preview.open',
      sessionId: 's1',
      target: urlTarget,
      focus: true,
    });
    const withFile = reduce(withUrl, {
      type: 'preview.open',
      sessionId: 's2',
      target: fileTarget,
      label: 'Notes',
      focus: false,
    });

    expect(empty).toEqual({});
    expect(withUrl.s1).toMatchObject({
      activeView: 'preview',
      activePreviewId: 'url:https://example.com',
      previewTabs: [{ id: 'url:https://example.com', target: urlTarget, label: 'Example' }],
    });
    expect(withFile.s2).toMatchObject({
      activeView: 'files',
      activePreviewId: 'file:/workspace/notes.md',
      previewTabs: [{ id: 'file:/workspace/notes.md', target: fileTarget, label: 'Notes' }],
    });
    expect(withFile.s1).toBe(withUrl.s1);
  });

  it('re-fronts an existing preview without duplicating the tab', () => {
    let state = emptyOriaCoreDesktopWorkspaceState();
    state = reduce(state, {
      type: 'preview.open',
      sessionId: 's1',
      target: urlTarget,
      focus: false,
    });
    state = reduce(state, {
      type: 'preview.open',
      sessionId: 's1',
      target: { ...urlTarget, label: 'Updated label' },
      focus: false,
    });

    expect(state.s1.previewTabs).toHaveLength(1);
    expect(state.s1.previewTabs[0]).toMatchObject({ label: 'Updated label' });
    expect(state.s1.activePreviewId).toBe('url:https://example.com');
    expect(state.s1.activeView).toBe('files');
  });

  it('stores a background active preview without changing its view or the visible session', () => {
    let state = reduce(emptyOriaCoreDesktopWorkspaceState(), {
      type: 'preview.open',
      sessionId: 'visible',
      target: urlTarget,
      focus: true,
    });
    const visible = state.visible;

    state = reduce(state, {
      type: 'preview.open',
      sessionId: 'background',
      target: fileTarget,
      focus: false,
    });

    expect(state.visible).toBe(visible);
    expect(state.visible.activeView).toBe('preview');
    expect(state.background.activeView).toBe('files');
    expect(state.background.activePreviewId).toBe('file:/workspace/notes.md');
  });

  it('reveals only an explicitly focused pane and maps review to changes', () => {
    let state = emptyOriaCoreDesktopWorkspaceState();
    state = reduce(state, {
      type: 'pane.reveal',
      sessionId: 'background',
      pane: 'terminal',
      focus: false,
    });
    state = reduce(state, {
      type: 'pane.reveal',
      sessionId: 'active',
      pane: 'review',
      focus: true,
    });
    const beforeChat = state;
    state = reduce(state, {
      type: 'pane.reveal',
      sessionId: 'active',
      pane: 'chat',
      focus: true,
    });

    expect(state.background.activeView).toBe('files');
    expect(state.active.activeView).toBe('changes');
    expect(state).toBe(beforeChat);
  });

  it('keeps explicit workspace and terminal selection in the session reducer', () => {
    let state = reduce(emptyOriaCoreDesktopWorkspaceState(), {
      type: 'view.select',
      sessionId: 's1',
      view: 'preview',
    });
    state = reduce(state, {
      type: 'terminal.select',
      sessionId: 's1',
      terminalId: 'interactive-1',
    });

    expect(state.s1.activeView).toBe('preview');
    expect(state.s1.activeTerminalId).toBe('interactive-1');
  });

  it('keeps only the newest 400 chunks for each Agent terminal', () => {
    let state = emptyOriaCoreDesktopWorkspaceState();
    for (let index = 0; index < 401; index += 1) {
      state = reduce(state, {
        type: 'agent.terminal.output',
        sessionId: 's1',
        processId: 'proc-1',
        chunk: `chunk-${index}`,
      });
    }
    state = reduce(state, {
      type: 'agent.terminal.output',
      sessionId: 's1',
      processId: 'proc-2',
      chunk: 'other',
    });

    expect(state.s1.agentTerminals).toEqual([
      {
        processId: 'proc-1',
        chunks: expect.arrayContaining(['chunk-1', 'chunk-400']),
      },
      { processId: 'proc-2', chunks: ['other'] },
    ]);
    expect(state.s1.agentTerminals[0].chunks).toHaveLength(400);
    expect(state.s1.agentTerminals[0].chunks[0]).toBe('chunk-1');
    expect(state.s1.activeTerminalId).toBe('proc-2');
  });

  it('closes only the terminal presentation and accepts later output from the live process', () => {
    let state = reduce(emptyOriaCoreDesktopWorkspaceState(), {
      type: 'agent.terminal.output',
      sessionId: 's1',
      processId: 'proc-1',
      chunk: 'before close',
    });
    state = reduce(state, {
      type: 'terminal.close',
      sessionId: 's1',
      processId: 'proc-1',
    });

    expect(state.s1.agentTerminals).toEqual([]);
    expect(state.s1.activeTerminalId).toBeNull();

    state = reduce(state, {
      type: 'agent.terminal.output',
      sessionId: 's1',
      processId: 'proc-1',
      chunk: 'process still alive',
    });
    expect(state.s1.agentTerminals).toEqual([
      { processId: 'proc-1', chunks: ['process still alive'] },
    ]);
  });

  it('releases one complete session without touching another session', () => {
    let state = emptyOriaCoreDesktopWorkspaceState();
    for (const sessionId of ['s1', 's2']) {
      state = reduce(state, {
        type: 'preview.open',
        sessionId,
        target: urlTarget,
        focus: true,
      });
      state = reduce(state, {
        type: 'agent.terminal.output',
        sessionId,
        processId: `proc-${sessionId}`,
        chunk: sessionId,
      });
    }
    const untouched = state.s2;

    state = reduce(state, { type: 'session.release', sessionId: 's1' });

    expect(state.s1).toBeUndefined();
    expect(state.s2).toBe(untouched);
  });

  it('returns only file identity and a read_file note for a selected file preview', async () => {
    const state = reduce(emptyOriaCoreDesktopWorkspaceState(), {
      type: 'preview.open',
      sessionId: 's1',
      target: fileTarget,
      focus: true,
    });

    await expect(readWorkspacePreview(state, 's1', {}, async () => null)).resolves.toEqual({
      kind: 'file',
      path: '/workspace/notes.md',
      title: 'notes.md',
      url: 'file:///workspace/notes.md',
      text: '',
      start: 0,
      end: 0,
      total_chars: 0,
      note: 'File preview — read the file itself with read_file.',
    });
  });

  it('delegates URL reads with the exact session and requested window', async () => {
    const state = reduce(emptyOriaCoreDesktopWorkspaceState(), {
      type: 'preview.open',
      sessionId: 's1',
      target: urlTarget,
      focus: true,
    });
    const calls: unknown[] = [];
    const page = {
      kind: 'url' as const,
      url: 'https://example.com',
      title: 'Example',
      text: 'visible text',
      start: 4,
      end: 16,
      total_chars: 20,
    };

    const result = await readWorkspacePreview(
      state,
      's1',
      { start: 4, count: 12 },
      async (...args) => {
        calls.push(args);
        return page;
      }
    );

    expect(result).toEqual(page);
    expect(calls).toEqual([
      ['s1', 'url:https://example.com', 'https://example.com', { start: 4, count: 12 }],
    ]);
  });

  it('captures the background session selected URL identity for its native read', async () => {
    const urlTwo = {
      kind: 'url' as const,
      source: 'https://two.test',
      label: 'Two',
      url: 'https://two.test/',
    };
    const state = reduce(emptyOriaCoreDesktopWorkspaceState(), {
      type: 'preview.open',
      sessionId: 'background',
      target: urlTwo,
      focus: false,
    });
    const readUrl = vi.fn(async () => null);

    await readWorkspacePreview(state, 'background', { start: 2 }, readUrl);

    expect(readUrl).toHaveBeenCalledWith(
      'background',
      'url:https://two.test/',
      'https://two.test/',
      { start: 2 }
    );
  });
});
