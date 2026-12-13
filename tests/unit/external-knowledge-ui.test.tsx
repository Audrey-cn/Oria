import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalKnowledgeSources } from '../../src/widgets/memory-starmap/ExternalKnowledgeSources';
import { MemoryStarmapWorkspace } from '../../src/widgets/memory-starmap';
import type { KnowledgeSource, KnowledgeSourcesApi } from '../../src/types/knowledge-sources';

const source = { id: 'notes', root: '/Project/Notes', canCreate: false };
function install(initial: KnowledgeSource[] = []) {
  let sources = initial;
  const changed = new Set<(profile: string | null) => void>();
  const api = {
    discard: vi.fn(async () => undefined),
    list: vi.fn(async (profile: string | null) => (profile === 'studio' ? sources : [])),
    preview: vi.fn<KnowledgeSourcesApi['preview']>().mockResolvedValue({
      token: 'private-preview',
      root: source.root,
      count: 2,
      partial: false,
    }),
    attach: vi.fn(async (_profile: string | null, _token: string, canCreate: boolean) => {
      const added = { ...source, canCreate };
      sources = [added];
      return added;
    }),
    detach: vi.fn(async () => {
      sources = [];
    }),
    search: vi.fn(async () => ({ paths: ['Plan.md'], partial: false })),
    read: vi.fn(async (_profile: string | null, _id: string, path: string) => ({
      path,
      text: 'Draft of ' + path,
      links: path === 'Plan.md' ? ['Other.md'] : [],
    })),
    create: vi.fn(async () => 'New.md'),
    onChanged: vi.fn((listener: (profile: string | null) => void) => {
      changed.add(listener);
      return () => changed.delete(listener);
    }),
  } satisfies KnowledgeSourcesApi;
  vi.stubGlobal('electronAPI', {
    knowledgeSources: api,
    memoryVault: { list: vi.fn(async () => ({ notes: [] })) },
  });
  return { api, changed };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('External Markdown sources UI', () => {
  it('keeps the draft on a cancelled picker, defaults to read only and attaches only on explicit confirmation', async () => {
    const { api } = install();
    render(<ExternalKnowledgeSources language="en" profile="studio" />);
    const picker = screen.getByRole('button', { name: 'Choose folder' });
    fireEvent.click(picker);
    expect((await screen.findByRole('switch')).getAttribute('aria-checked')).toBe('false');
    expect(api.attach).not.toHaveBeenCalled();
    expect(api.search).not.toHaveBeenCalled();
    api.preview.mockResolvedValueOnce(null);
    await act(async () => {
      fireEvent.click(picker);
    });
    expect(screen.getByText(source.root)).toBeTruthy();
    fireEvent.click(screen.getByText('Cancel'));
    expect(api.discard).toHaveBeenCalledWith('private-preview');
    expect(screen.queryByText(source.root)).toBeNull();
    expect(api.attach).not.toHaveBeenCalled();
    fireEvent.click(picker);
    fireEvent.click(await screen.findByText('Connect read-only'));
    fireEvent.click(await screen.findByText('Plan.md'));
    expect(api.attach).toHaveBeenCalledWith('studio', 'private-preview', false);
    expect(screen.queryByText('New note')).toBeNull();
    fireEvent.click(await screen.findByText('Other.md'));
    await screen.findByText('Draft of Other.md');
    fireEvent.click(screen.getByText('Back to notes'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByText('Search'));
    await screen.findByText('Plan.md');
    expect(api.search).toHaveBeenLastCalledWith('studio', 'notes', 'abc');
    await act(async () => {
      fireEvent.click(screen.getByText('Disconnect'));
    });
    expect(api.detach).toHaveBeenCalledWith('studio', 'notes');
    expect(screen.queryByText(source.root)).toBeNull();
  });

  it('offers optional creation and preserves the new note draft after a conflict', async () => {
    const { api } = install();
    render(<ExternalKnowledgeSources language="zh" profile="studio" />);
    fireEvent.click(screen.getByText('选择文件夹'));
    fireEvent.click(await screen.findByRole('switch'));
    fireEvent.click(screen.getByText('连接并允许新建'));
    fireEvent.click(await screen.findByText('新建笔记'));
    expect(api.attach).toHaveBeenCalledWith('studio', 'private-preview', true);
    fireEvent.change(screen.getByLabelText('笔记名称'), { target: { value: 'New' } });
    fireEvent.change(screen.getByLabelText('笔记正文'), { target: { value: 'My draft' } });
    api.create.mockRejectedValueOnce(new Error('file exists'));
    fireEvent.click(screen.getByText('保存为新文件'));
    await screen.findByRole('alert');
    expect(screen.getByDisplayValue('My draft')).toBeTruthy();
    fireEvent.click(screen.getByText('保存为新文件'));
    await screen.findByText('Draft of New.md');
    expect(api.create).toHaveBeenCalledWith('studio', 'notes', 'New', 'My draft');
  });

  it('hides stale content after detaching elsewhere and isolates late reads after partner switches', async () => {
    const { api, changed } = install([source]);
    const { rerender, unmount } = render(
      <ExternalKnowledgeSources language="en" profile="studio" />
    );
    fireEvent.click(await screen.findByText(source.root));
    fireEvent.click(await screen.findByText('Plan.md'));
    await screen.findByText('Draft of Plan.md');
    api.list.mockResolvedValueOnce([]);
    await act(async () => {
      for (const notify of changed) notify('studio');
    });
    expect(screen.queryByText('Draft of Plan.md')).toBeNull();
    fireEvent.click(screen.getByLabelText('Refresh folders'));
    fireEvent.click(await screen.findByText(source.root));
    let finish!: () => void;
    api.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ text: 'late personal content', path: 'Plan.md', links: [] });
        })
    );
    fireEvent.click(await screen.findByText('Plan.md'));
    rerender(<ExternalKnowledgeSources language="en" profile={null} />);
    await act(async () => {
      finish();
    });
    expect(screen.queryByText('late personal content')).toBeNull();
    expect(screen.queryByText(source.root)).toBeNull();
    expect(api.list).toHaveBeenLastCalledWith(null);
    unmount();
    expect(changed.size).toBe(0);
  });

  it('exposes a scoped dialog in the Starmap and recovers from a failed list without leaking details', async () => {
    const { api } = install([source]);
    api.list.mockRejectedValueOnce(new Error('private diagnostic'));
    render(<MemoryStarmapWorkspace language="zh" profile="studio" />);
    fireEvent.click(screen.getByRole('button', { name: '外部知识库' }));
    const dialog = within(await screen.findByRole('dialog', { name: '外部知识库' }));
    expect((await dialog.findByRole('alert')).textContent).not.toContain('private diagnostic');
    fireEvent.click(dialog.getByLabelText('刷新知识库'));
    await dialog.findByText(source.root);
    expect(api.list).toHaveBeenCalledWith('studio');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '外部知识库' })).toBeNull();
  });
});
