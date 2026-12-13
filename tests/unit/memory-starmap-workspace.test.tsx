import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MemoryStarmapWorkspace } from '../../src/widgets/memory-starmap';
import { MemoryStarmapGraph } from '../../src/widgets/memory-starmap/MemoryStarmapGraph';

describe('MemoryStarmapWorkspace', () => {
  it('renders the workspace controls, primary actions, and a loading state on first open', () => {
    const html = renderToStaticMarkup(<MemoryStarmapWorkspace language="zh" />);
    expect(html).toContain('记忆星图');
    expect(html).toContain('正在加载本地记忆');
    expect(html).toContain('新建记忆');
    expect(html).toContain('bg-surface-card');
    // The lens toggle and empty state only belong to a loaded/selected view.
    expect(html).not.toContain('人类视图');
    expect(html).not.toContain('去对话提炼');
    expect(html).toContain('收起右侧详情栏');
  });
});

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows a loading skeleton until the vault responds, then the empty state', async () => {
  let release!: (value: unknown) => void;
  const list = vi.fn(
    () =>
      new Promise((resolve) => {
        release = resolve;
      })
  );
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { memoryVault: { list } },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  expect(screen.getByText('Loading local memories…')).toBeTruthy();
  expect(screen.queryByText('Your Memory Starmap is empty')).toBeNull();
  expect(screen.queryByRole('button', { name: 'AI view' })).toBeNull();
  await waitFor(() => expect(list).toHaveBeenCalledOnce());
  await act(async () => {
    release({ notes: [] });
  });
  expect(await screen.findByText('Your Memory Starmap is empty')).toBeTruthy();
  expect(screen.queryByText('Loading local memories…')).toBeNull();
});

it('shows the loaded graph even when the optional sparks request is pending', async () => {
  const listSparks = vi.fn(() => new Promise(() => {}));
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      memoryVault: {
        list: async () => ({ notes: [{ id: 'a', title: 'Alpha', body: 'Alpha body' }] }),
        listSparks,
      },
    },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  await screen.findByText('Alpha body');
  expect(listSparks).toHaveBeenCalledOnce();
  expect(screen.queryByText('Loading local memories…')).toBeNull();
});

it('keeps the latest vault result when the first open overlaps a Dream refresh', async () => {
  let release!: (value: unknown) => void;
  const list = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    )
    .mockResolvedValueOnce({ notes: [{ id: 'new', title: 'New', body: 'Fresh body' }] });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { memoryVault: { list, runDream: async () => ({ ok: true }) } },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  fireEvent.click(screen.getByRole('button', { name: /Consolidate/ }));
  await screen.findByText('Fresh body');
  await act(async () => {
    release({ notes: [] });
  });
  expect(screen.getByText('Fresh body')).toBeTruthy();
  expect(screen.queryByText('Your Memory Starmap is empty')).toBeNull();
});

it('surfaces vault failures in a retry banner instead of the empty state', async () => {
  const list = vi
    .fn()
    .mockRejectedValueOnce(new Error('vault offline'))
    .mockResolvedValueOnce({
      notes: [{ id: 'a', title: 'Alpha', category: 'project', body: 'Recovered body' }],
    });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { memoryVault: { list } },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  expect((await screen.findByRole('alert')).textContent).toBe('Could not load memories.');
  expect(screen.queryByText('vault offline')).toBeNull();
  expect(screen.queryByText('Your Memory Starmap is empty')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Recovered body')).toBeTruthy();
  expect(list).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('consolidates in the selected language, reloads notes, and clears its status', async () => {
  const list = vi.fn().mockResolvedValue({ notes: [] });
  const runDream = vi.fn().mockResolvedValue({ ok: true, newLinksAdded: 2, sparksGenerated: 1 });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { memoryVault: { list, runDream } },
  });
  render(<MemoryStarmapWorkspace language="zh" />);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '整理星图' }));
  expect(await screen.findByText(/补全 2 条关联 · 产出 1 条灵感/)).toBeTruthy();
  expect(runDream).toHaveBeenCalledWith('zh');
  expect(list).toHaveBeenCalledTimes(2);
});

it.each([
  [{ generationError: 'model-call' }, '灵感生成未完成，请重试'],
  [{ runStatus: { scannedNotes: 7, outcome: 'filtered' } }, '候选灵感未通过质量核验'],
])(
  'distinguishes a successful reindex from an unusable Dream result %j',
  async (result, reason) => {
    const list = vi.fn().mockResolvedValue({ notes: [] });
    const runDream = vi.fn().mockResolvedValue({ ok: true, sparksGenerated: 0, ...result });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { memoryVault: { list, runDream } },
    });
    render(<MemoryStarmapWorkspace language="zh" />);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '整理星图' }));
    expect(await screen.findByText(`已重建索引 · 补全 0 条关联 · ${reason}`)).toBeTruthy();
    expect(screen.queryByText(/产出 0 条灵感/)).toBeNull();
  }
);

it('loads vault notes, follows links, filters, and displays structured metadata', async () => {
  const list = vi.fn().mockResolvedValue({
    notes: [
      {
        id: 'a',
        title: 'Alpha',
        category: 'project',
        body: 'See [[Beta]]',
        confidence: 0.9,
        links: ['Beta'],
      },
      { id: 'b', title: 'Beta', category: 'preference', body: 'A preference', backlinks: ['a'] },
    ],
  });
  vi.stubGlobal('electronAPI', undefined);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { memoryVault: { list } },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  await screen.findByText('[[Beta]]');
  fireEvent.click(screen.getByText('[[Beta]]'));
  expect(screen.getByText('A preference')).toBeTruthy();
  fireEvent.click(screen.getByText('AI view'));
  expect(screen.getByText('No injection recorded for this node yet.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'Alpha' } });
  expect(screen.queryByRole('button', { name: /Beta ·/ })).toBeNull();
});

it('falls back to legacy memory when the vault is empty', async () => {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      memoryVault: { list: async () => ({ notes: [] }) },
      memory: { list: async () => [{ id: 'old', title: 'Legacy', body: 'Saved earlier' }] },
    },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  await waitFor(() => expect(screen.getByText('Saved earlier')).toBeTruthy());
});

it('returns to chat from the empty state without opening an editor', async () => {
  const handler = vi.fn();
  window.addEventListener('keydown', handler);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { memoryVault: { list: async () => ({ notes: [] }) } },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  fireEvent.click(await screen.findByText('Refine in Chat'));
  expect(handler).toHaveBeenCalledWith(expect.objectContaining({ key: 'Escape' }));
  expect(screen.queryByLabelText('Title')).toBeNull();
  window.removeEventListener('keydown', handler);
});

it('sorts the floating list and keeps the graph visible while searching and inspecting matches', async () => {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      memoryVault: {
        list: async () => ({
          notes: [
            {
              id: 'old',
              title: 'Old match',
              body: 'first body',
              category: 'project',
              updatedAt: '2026-12-01T08:45:00Z',
            },
            {
              id: 'other',
              title: 'Other',
              body: 'other body',
              category: 'preference',
              updated_at: '2026-12-03T08:45:00Z',
            },
            {
              id: 'new',
              title: 'New match',
              body: 'new body',
              category: 'project',
              updated_at: '2026-12-04T08:45:00Z',
            },
          ],
        }),
      },
    },
  });
  const { container } = render(<MemoryStarmapWorkspace language="en" />);
  await screen.findByText('first body');
  fireEvent.click(screen.getByRole('button', { name: /Connection index/ }));
  const list = container.querySelector('ul')!;
  expect(Array.from(list.querySelectorAll('button')).map((button) => button.textContent)).toEqual([
    expect.stringContaining('New match'),
    expect.stringContaining('Other'),
    expect.stringContaining('Old match'),
  ]);
  expect(list.textContent).toContain('12/04');
  expect(list.textContent).not.toContain('2026-12-04T');
  fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'match' } });
  expect(list.querySelectorAll('button')).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Other' }).getAttribute('opacity')).toBe('0.16');
  expect(screen.getByRole('button', { name: 'New match' }).getAttribute('opacity')).toBe('1');
  fireEvent.pointerEnter(screen.getByRole('button', { name: /Old match.*Project/ }));
  expect(screen.getByText('first body')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /New match.*Project/ }));
  expect(screen.getByText('new body')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Search memories'), { target: { value: 'Other' } });
  expect(screen.getByText('new body')).toBeTruthy();
  fireEvent.keyDown(screen.getByLabelText('Search memories'), { key: 'Enter' });
  expect(screen.getByText('other body')).toBeTruthy();
  expect(container.querySelectorAll('svg[role="img"] g[role="button"]')).toHaveLength(3);
});

it('scales hubs, reveals secondary labels on hover, and changes layout', async () => {
  const notes = Array.from({ length: 16 }, (_, i) => ({
    id: `note-${i}`,
    title: `Note ${i}`,
    category: i === 0 ? 'project' : 'preference',
    body: '',
    links: i === 0 ? ['note-1', 'note-2', 'note-3', 'note-4', 'note-5'] : [],
    backlinks: i === 1 ? ['note-0'] : [],
  }));
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { memoryVault: { list: async () => ({ notes }) } },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  const hub = await screen.findByRole('button', { name: 'Note 0' });
  const leaf = screen.getByRole('button', { name: 'Note 15' });
  expect(Number(hub.querySelector('.starmap-core')?.getAttribute('r'))).toBeGreaterThan(
    Number(leaf.querySelector('.starmap-core')?.getAttribute('r'))
  );
  expect(leaf.querySelector('text')?.getAttribute('opacity')).toBe('0');
  fireEvent.pointerEnter(leaf);
  expect(leaf.querySelector('text')?.getAttribute('opacity')).toBe('1');
  const svg = screen.getByRole('img', { name: 'Memory map' });
  await waitFor(() =>
    expect(svg.querySelector('g[transform]')?.getAttribute('transform')).not.toBe(
      'translate(320 210) scale(1)'
    )
  );
  const initial = svg.querySelector('g[transform]')?.getAttribute('transform');
  fireEvent.wheel(svg, { deltaY: -100 });
  expect(svg.querySelector('g[transform]')?.getAttribute('transform')).not.toBe(initial);
  const before = leaf.querySelector('circle')?.getAttribute('cx');
  const toggle = screen.getByRole('button', { name: 'Toggle ring layout' });
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(leaf.querySelector('circle')?.getAttribute('cx')).not.toBe(before);
});

async function renderLoadedStarmap() {
  vi.stubGlobal('electronAPI', {
    memoryVault: {
      list: async () => ({ notes: [{ id: 'a', title: 'Alpha', body: 'Alpha body' }] }),
    },
  });
  const view = render(<MemoryStarmapWorkspace language="en" />);
  await screen.findByText('Alpha body');
  return view;
}

it('opens a help popover and closes it with Escape or an outside pointer event', async () => {
  await renderLoadedStarmap();
  const trigger = screen.getByRole('button', { name: 'How memories are distilled' });
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'How memories are distilled' });
  // Primary actions live in the HUD, not buried in the help popover.
  expect(within(dialog).queryByRole('button', { name: /Consolidate/ })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Open memory folder' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Open memory folder' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'New memory' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(trigger);
  fireEvent.pointerDown(screen.getByRole('img', { name: 'Memory map' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('opens the memory folder from the HUD and surfaces a failed open', async () => {
  const openFolder = vi.fn().mockResolvedValue({ ok: false, error: 'Folder unavailable' });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { memoryVault: { list: async () => ({ notes: [] }), openFolder } },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  fireEvent.click(screen.getByRole('button', { name: 'Open memory folder' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Could not open the memory folder.');
  expect(screen.queryByText('Folder unavailable')).toBeNull();
  expect(openFolder).toHaveBeenCalledOnce();
});

it('keeps the closed details panel mounted but inaccessible', async () => {
  const { container } = await renderLoadedStarmap();
  const panel = container.querySelector('aside')!;
  fireEvent.click(screen.getByRole('button', { name: 'Hide details panel' }));
  expect(container.querySelector('aside')).toBe(panel);
  expect(panel.getAttribute('aria-hidden')).toBe('true');
  expect(panel.hasAttribute('inert')).toBe(true);
});

it('persists the automatic Dream preference across settings rehydration', async () => {
  const { MemorySettingsSection } =
    await import('../../src/widgets/settings-shell/ui/MemorySettingsSection');
  const { useAppStore } = await import('../../src/stores/useAppStore');
  const previous = localStorage.getItem('new-cc-settings');
  const settings = useAppStore.getState().settings;
  useAppStore
    .getState()
    .updateSettings({ autoDreamEnabled: true, dreamConsolidationMode: 'light-model' });
  render(<MemorySettingsSection language="en" />);
  expect(screen.getByRole('button', { name: 'Light Model' }).getAttribute('aria-pressed')).toBe(
    'true'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Off' }));
  expect(useAppStore.getState().settings.autoDreamEnabled).toBe(false);
  expect(JSON.parse(localStorage.getItem('new-cc-settings')!).dreamConsolidationMode).toBe('off');
  await useAppStore.persist.rehydrate();
  expect(useAppStore.getState().settings.dreamConsolidationMode).toBe('off');
  useAppStore.setState({ settings });
  if (previous === null) localStorage.removeItem('new-cc-settings');
  else localStorage.setItem('new-cc-settings', previous);
});

it('localizes memory categories in the Chinese list', async () => {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      memoryVault: {
        list: async () => ({
          notes: [{ id: 'p', title: 'Example', category: 'project', body: '' }],
        }),
      },
    },
  });
  render(<MemoryStarmapWorkspace language="zh" />);
  fireEvent.click(screen.getByRole('button', { name: /关联索引/ }));
  expect(await screen.findByRole('button', { name: 'Example · 项目 · 0 条关联' })).toBeTruthy();
});

it('offers creation in both entry points and saves an aligned workflow category', async () => {
  const list = vi
    .fn()
    .mockResolvedValueOnce({ notes: [] })
    .mockResolvedValue({
      notes: [{ id: 'n', title: 'My flow', category: 'workflow', body: 'Rule body' }],
    });
  const save = vi.fn().mockResolvedValue({ ok: true });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { memoryVault: { list, save } },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  const empty = (await screen.findByText('Your Memory Starmap is empty')).closest(
    '.starmap-empty'
  )!;
  expect(screen.getAllByRole('button', { name: 'New memory' })).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Hide details panel' }));
  fireEvent.click(within(empty as HTMLElement).getByRole('button', { name: 'New memory' }));
  expect(screen.queryByRole('button', { name: 'AI view' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My flow' } });
  fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'workflow' } });
  fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'Rule body' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      title: 'My flow',
      category: 'workflow',
      body: 'Rule body',
      userCreated: true,
    })
  );
  expect(await screen.findByText('Memory created')).toBeTruthy();
});

it('deletes with an inline two-step confirmation instead of a native confirm', async () => {
  const list = vi.fn().mockResolvedValue({
    notes: [{ id: 'a', title: 'Alpha', category: 'project', body: 'Alpha body' }],
  });
  const del = vi.fn().mockResolvedValue({ ok: true });
  const confirm = vi.spyOn(window, 'confirm');
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { memoryVault: { list, delete: del } },
  });
  render(<MemoryStarmapWorkspace language="zh" />);
  await screen.findByText('Alpha body');
  fireEvent.click(screen.getByRole('button', { name: '删除' }));
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '确认删除' })).toBeTruthy();
  expect(del).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('button', { name: '确认删除' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '删除' }));
  fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
  await waitFor(() => expect(del).toHaveBeenCalledWith('a'));
  expect(await screen.findByText('已删除记忆')).toBeTruthy();
  confirm.mockRestore();
});

it('ignores unrepresentable note timestamps without throwing', async () => {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      memoryVault: {
        list: async () => ({
          notes: [
            {
              id: 'bad',
              title: 'Bad time',
              category: 'project',
              body: 'Bad time body',
              updatedAt: 8.64e15 + 1,
            },
          ],
        }),
      },
    },
  });
  const { container } = render(<MemoryStarmapWorkspace language="en" />);
  await screen.findByText('Bad time body');
  expect(container.querySelector('time')).toBeNull();
});

it('reviews proposals from the header and keeps history available at zero pending', async () => {
  const proposal = {
    id: 'rsi-test',
    kind: 'routing-tune',
    status: 'pending',
    slot: 'coding',
    currentTarget: 'oria-default',
    recommendedTarget: 'cli:codex-cli',
    evidence: {
      current: { successRate: 0.6 },
      recommended: { successRate: 0.9 },
    },
  };
  const list = vi.fn().mockResolvedValue({ proposals: [proposal], archiveCount: 0 });
  const resolve = vi.fn(async (_id: string, action: string) => {
    list.mockResolvedValue(
      action === 'accept'
        ? {
            proposals: [{ ...proposal, status: 'accepted', previousTarget: 'oria-default' }],
            archiveCount: 1,
          }
        : { proposals: [proposal], archiveCount: 2 }
    );
    return { ok: true };
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { rsiListProposals: list, rsiResolveProposal: resolve },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  const trigger = await screen.findByRole('button', { name: 'Evolution proposals · Pending 1' });
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: 'Evolution proposals' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
  expect(await screen.findByText('Archive entries · 1')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Evolution proposals' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Roll back' }));
  expect(await screen.findByText('Archive entries · 2')).toBeTruthy();
  expect(resolve.mock.calls).toEqual([
    ['rsi-test', 'accept'],
    ['rsi-test', 'rollback'],
  ]);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each([false, true])('fits the settled viewport only before user zoom (zoomed: %s)', (zoomed) => {
  vi.useFakeTimers();
  let notify!: () => void;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        notify = callback;
      }
      observe() {}
      disconnect() {}
    }
  );
  let width = 240;
  const measure = vi
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockImplementation(() => new DOMRect(0, 0, width, 420));

  try {
    const notes = Array.from({ length: 16 }, (_, i) => ({
      id: `note-${i}`,
      title: `Note ${i}`,
      category: 'project',
      body: '',
    }));
    const { unmount } = render(
      <MemoryStarmapGraph
        zh={false}
        notes={notes}
        edges={[]}
        matches={undefined}
        selected=""
        local={false}
        focus={null}
        previewNodes={[]}
        onSelect={() => {}}
        onClear={() => {}}
      />
    );
    const svg = screen.getByRole('img', { name: 'Memory map' });
    const scale = () =>
      Number(
        svg
          .querySelector('.starmap-camera')
          ?.getAttribute('transform')
          ?.match(/scale\(([^)]+)/)?.[1]
      );
    if (zoomed) fireEvent.wheel(svg, { deltaY: -100 });
    const initialScale = scale();
    width = 0;
    act(() => {
      notify();
      vi.runOnlyPendingTimers();
    });
    expect(svg.getAttribute('viewBox')).toBe('0 0 640 420');
    expect(scale()).toBe(initialScale);

    width = 360;
    act(() => {
      notify();
      vi.runOnlyPendingTimers();
    });
    expect(svg.getAttribute('viewBox')).toBe('0 0 360 420');
    if (zoomed) expect(scale()).toBe(initialScale);
    else expect(scale()).toBeLessThan(initialScale);

    const settledScale = scale();
    width = 800;
    act(() => {
      notify();
      vi.runOnlyPendingTimers();
    });
    expect(svg.getAttribute('viewBox')).toBe('0 0 800 420');
    expect(scale()).toBe(settledScale);
    width = 180;
    act(() => {
      notify();
      vi.runOnlyPendingTimers();
    });
    if (zoomed) expect(scale()).toBe(settledScale);
    else expect(scale()).toBeLessThan(settledScale);
    unmount();
  } finally {
    measure.mockRestore();
    vi.useRealTimers();
  }
});

it('zooms around the cursor and filters local graph to two hops', async () => {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      memoryVault: {
        list: async () => ({
          notes: [
            { id: 'a', title: 'A', body: '[[B]]', category: 'project' },
            { id: 'b', title: 'B', body: '', links: ['c'], category: 'project' },
            { id: 'c', title: 'C', body: '', backlinks: ['b'], category: 'project' },
            { id: 'd', title: 'D', body: '', category: 'project' },
          ],
        }),
      },
    },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  const svg = await screen.findByRole('img', { name: 'Memory map' });
  const transform = () => svg.querySelector('g[transform]')!.getAttribute('transform')!;
  const parse = () =>
    transform()
      .match(/translate\(([^ ]+) ([^)]+)\) scale\(([^)]+)\)/)!
      .slice(1)
      .map(Number);
  await waitFor(() => expect(parse()[2]).toBe(1.35));
  const [x, y, scale] = parse();
  const event = new WheelEvent('wheel', {
    deltaY: -100,
    clientX: 200,
    clientY: 100,
    cancelable: true,
  });
  fireEvent(svg, event);
  expect(event.defaultPrevented).toBe(true);
  const [nx, ny, ns] = parse();
  expect((200 - nx) / ns).toBeCloseTo((200 - x) / scale);
  expect((100 - ny) / ns).toBeCloseTo((100 - y) / scale);
  expect(svg.querySelectorAll('.starmap-node text[opacity="1"]')).toHaveLength(4);
  expect(screen.getByRole('button', { name: 'C' }).getAttribute('opacity')).toBe('1');
  fireEvent.pointerEnter(screen.getByRole('button', { name: 'A' }));
  expect(screen.getByRole('button', { name: 'C' }).getAttribute('opacity')).toBe('0.16');
  fireEvent.pointerLeave(screen.getByRole('button', { name: 'A' }));
  expect(svg.querySelector('.starmap-node')?.classList.contains('outline-none')).toBe(true);
  expect(svg.querySelector('g[pointer-events="none"]')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Local' }));
  expect(svg.querySelectorAll('.starmap-node')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'D' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Global' }));
  expect(svg.querySelectorAll('.starmap-node')).toHaveLength(4);
});

it('auto-focuses focusNodeId from Dream sparks and filters to spark-linked nodes', async () => {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      memoryVault: {
        list: async () => ({
          notes: [
            { id: 'n1', title: 'Alpha Note', category: 'project', body: 'Alpha details' },
            { id: 'n2', title: 'Beta Note', category: 'preference', body: 'Beta details' },
            { id: 'n3', title: 'Unlinked Note', category: 'conversation', body: 'Unlinked body' },
          ],
        }),
        listSparks: async () => [
          { id: 's1', linkedNodeIds: ['n1', 'n2'], dismissed: false },
          { id: 's2', linkedNodeIds: ['n3'], dismissed: true },
        ],
      },
    },
  });
  const { container } = render(<MemoryStarmapWorkspace language="zh" focusNodeId="n2" />);
  await screen.findByText('Beta details');
  const sparkFilter = await screen.findByRole('button', { name: '✨ 灵感关联 (2)' });
  expect(sparkFilter.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(sparkFilter);
  expect(sparkFilter.getAttribute('aria-pressed')).toBe('true');
  expect(container.querySelectorAll('.starmap-node')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Unlinked Note' })).toBeNull();
});

function dreamCatalog() {
  const models = [
    ['deepseek-chat', 'DeepSeek Chat'],
    ['deepseek-reasoner', 'DeepSeek Reasoner'],
    ['text-embedding-3', 'Embedding'],
    ['whisper-large', 'Transcription'],
  ].map(([model, name]) => ({ provider: 'deepseek', model, name }));
  return {
    profile: null,
    current: { provider: 'deepseek', model: 'deepseek-reasoner' },
    sessionCurrent: { provider: 'other', model: 'other-chat' },
    providers: [
      { slug: 'deepseek', name: 'DeepSeek', configured: true, models },
      {
        slug: 'other',
        name: 'Other',
        configured: true,
        models: [{ provider: 'other', model: 'other-chat', name: 'Other chat' }],
      },
    ],
  };
}

it('treats stored local-rules as Off and supports the light-model option', async () => {
  const { MemorySettingsSection } =
    await import('../../src/widgets/settings-shell/ui/MemorySettingsSection');
  const { useAppStore } = await import('../../src/stores/useAppStore');
  const previous = useAppStore.getState().settings;
  const listModelOptions = vi.fn(async () => dreamCatalog());
  vi.stubGlobal('electronAPI', {
    oriaCore: { listModelOptions, getMemoryConfig: async () => ({ values: {} }) },
  });

  localStorage.setItem(
    'new-cc-settings',
    JSON.stringify({
      ...previous,
      autoDreamEnabled: true,
      dreamConsolidationMode: 'local-rules',
      dreamLightModelId: '',
    })
  );
  await useAppStore.persist.rehydrate();
  try {
    render(<MemorySettingsSection language="zh" />);
    const offBtn = screen.getByRole('button', { name: '关闭' });
    expect(screen.queryByText(/纯本地规则/)).toBeNull();
    const lightBtn = screen.getByRole('button', { name: '轻量模型' });
    expect(offBtn.getAttribute('aria-pressed')).toBe('true');
    expect(lightBtn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('combobox', { name: '灵感模型' })).toBeNull();
    expect(screen.queryByText(/比对证据/)).toBeNull();
    expect(listModelOptions).not.toHaveBeenCalled();

    fireEvent.click(lightBtn);
    expect(useAppStore.getState().settings.dreamConsolidationMode).toBe('light-model');
    const modelInput = screen.getByRole('combobox', { name: '灵感模型' }) as HTMLSelectElement;
    await screen.findByRole('option', { name: 'DeepSeek Chat' });
    const qualityHint = /比对证据、遵循指令.*较弱的模型.*依据不足.*可能被过滤/;
    expect(screen.getByRole('combobox', { description: qualityHint })).toBe(modelInput);
    expect(listModelOptions).toHaveBeenCalledWith({ profile: null, explicitOnly: true });
    expect(modelInput.value).toBe('');
    expect([...modelInput.options].map((o) => o.label)).toEqual([
      '跟随默认模型 · DeepSeek Reasoner',
      'DeepSeek Chat',
      'DeepSeek Reasoner',
    ]);
    fireEvent.change(modelInput, { target: { value: 'deepseek-chat' } });
    expect(useAppStore.getState().settings.dreamLightModelId).toBe('deepseek-chat');
    fireEvent.click(screen.getByRole('button', { name: '深度研报' }));
    expect(modelInput.value).toBe('deepseek-chat');
    expect(screen.getByRole('combobox', { description: qualityHint })).toBe(modelInput);
    fireEvent.change(modelInput, { target: { value: '' } });
    expect(useAppStore.getState().settings.dreamLightModelId).toBe('');
  } finally {
    act(() => useAppStore.setState({ settings: previous }));
  }
});

it('explains the Dream quality tradeoff alongside the default provider in English', async () => {
  const { DreamModelSelect } = await import('../../src/widgets/settings-shell/ui/DreamModelSelect');
  vi.stubGlobal('electronAPI', { oriaCore: { listModelOptions: async () => dreamCatalog() } });
  render(<DreamModelSelect language="en" value="" onChange={vi.fn()} />);
  await screen.findByRole('option', { name: 'DeepSeek Chat' });
  expect(
    screen.getByRole('combobox', {
      name: 'Dream model',
      description:
        /DeepSeek.*compares evidence.*follows instructions.*Weaker models.*may filter out/,
    })
  ).toBeTruthy();
});

it('keeps a saved override when the model library is unavailable and rejects a different profile', async () => {
  const { DreamModelSelect } = await import('../../src/widgets/settings-shell/ui/DreamModelSelect');
  const onChange = vi.fn();
  const onOpenModels = vi.fn();
  const listModelOptions = vi
    .fn()
    .mockResolvedValueOnce({ ...dreamCatalog(), profile: 'other' })
    .mockResolvedValueOnce(dreamCatalog());
  vi.stubGlobal('electronAPI', { oriaCore: { listModelOptions } });
  render(
    <DreamModelSelect
      language="en"
      value="legacy-chat"
      onChange={onChange}
      onOpenModels={onOpenModels}
    />
  );
  const select = screen.getByRole('combobox', { name: 'Dream model' }) as HTMLSelectElement;
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(select.value).toBe('legacy-chat');
  fireEvent.click(await screen.findByRole('button', { name: 'Manage models' }));
  expect(onOpenModels).toHaveBeenCalledOnce();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: '' } });
  expect(onChange).toHaveBeenCalledExactlyOnceWith('');
});

it('respects disabled models and keeps the default usable on an empty catalog', async () => {
  const { DreamModelSelect } = await import('../../src/widgets/settings-shell/ui/DreamModelSelect');
  const listModelOptions = vi
    .fn()
    .mockResolvedValueOnce(dreamCatalog())
    .mockResolvedValueOnce({ profile: null, current: null, providers: [] });
  vi.stubGlobal('electronAPI', { oriaCore: { listModelOptions } });
  const key = 'oria.model-curation.v1.deepseek';
  localStorage.setItem(key, JSON.stringify({ enabled: ['deepseek-chat', 'text-embedding-3'] }));
  try {
    const onChange = vi.fn();
    render(<DreamModelSelect language="zh" value="" onChange={onChange} onOpenModels={() => {}} />);
    await screen.findByRole('option', { name: 'DeepSeek Chat' });
    expect(screen.queryByRole('option', { name: 'DeepSeek Reasoner' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Embedding' })).toBeNull();
    act(() => {
      window.dispatchEvent(new CustomEvent('oria-core:invalidated', { detail: ['config'] }));
    });
    await screen.findByRole('button', { name: '管理模型' });
    expect((screen.getByRole('combobox', { name: '灵感模型' }) as HTMLSelectElement).disabled).toBe(
      true
    );
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    localStorage.removeItem(key);
  }
});

it('lets a compact map open a node without losing the wide panel preference or a draft', async () => {
  let resize!: (width: number) => void;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly notify: ResizeObserverCallback) {}
      observe(element: Element) {
        if (!element.hasAttribute('data-memory-starmap-workspace')) return;
        resize = (width) => {
          this.notify(
            [{ target: element, contentRect: { width } } as ResizeObserverEntry],
            this as unknown as ResizeObserver
          );
        };
      }
      disconnect() {}
    }
  );
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      memoryVault: {
        list: async () => ({ notes: [{ id: 'one', title: 'Alpha', body: 'Saved note' }] }),
        save: vi.fn(),
      },
    },
  });
  render(<MemoryStarmapWorkspace language="en" />);
  const note = await screen.findByRole('button', { name: 'Alpha' });
  const toggle = (name: string) => screen.getByRole('button', { name });
  act(() => resize(859));
  expect(toggle('Show details panel').getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(note);
  expect(screen.getByRole('dialog', { name: 'Memory inspector' })).toBeTruthy();
  expect(screen.getByText('Saved note')).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  act(() => resize(860));
  fireEvent.click(toggle('Hide details panel'));
  act(() => resize(600));
  fireEvent.click(toggle('New memory'));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My draft' } });
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Hide details panel' })
  );
  fireEvent.click(toggle('Show details panel'));
  expect(screen.getByDisplayValue('My draft')).toBeTruthy();
  fireEvent.click(toggle('Cancel'));
  act(() => resize(980));
  expect(toggle('Show details panel').getAttribute('aria-expanded')).toBe('false');
});
