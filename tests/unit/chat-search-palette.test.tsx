/** @vitest-environment jsdom */

import { act, create, type RenderedTree } from '../helpers/render-tree';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '../../src/entities/session';
// renderer-public-api-boundary: the palette surfaces through the widget public entry.
import { ChatSearchPalette } from '../../src/widgets/codex-shell';

function session(id: string, overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id,
    title: `${id} title`,
    description: '',
    updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    messages: [],
    mode: 'act',
    workspaceKind: 'projectless',
    ...overrides,
  };
}

function paletteProps(overrides: Partial<Parameters<typeof ChatSearchPalette>[0]> = {}) {
  return {
    isOpen: true,
    onClose: vi.fn(),
    sessions: [],
    projects: [],
    language: 'en',
    onSelectSession: vi.fn(),
    onCreateChat: vi.fn(),
    onStopCurrentTask: vi.fn(),
    ...overrides,
  };
}

let renderer: RenderedTree | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

describe('chat-search command palette', () => {
  it('renders the Codex command menu with the unified placeholder when the query is empty', () => {
    const html = renderToStaticMarkup(
      <ChatSearchPalette {...paletteProps({ sessions: [session('one')] })} />
    );

    expect(html).toContain('data-chat-search-palette');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-label="Command menu"');
    expect(html).toContain('placeholder="Search chats or run a command"');
    expect(html).toContain('Search commands and past chats.');
  });

  it('swaps to the dedicated chat placeholder and shows the Conversations group once a query is typed', async () => {
    const pinned = session('pinned', { pinned: true });
    await act(async () => {
      renderer = create(<ChatSearchPalette {...paletteProps({ sessions: [pinned] })} />);
    });
    const input = renderer!.root.findByProps({ role: 'combobox' });
    expect(input.props.placeholder).toBe('Search chats or run a command');
    expect(input.props['aria-expanded']).toBe('true');
    expect(input.props['aria-controls']).toEqual(expect.any(String));

    await act(async () => {
      input.props.onChange({ target: { value: 'q' } });
    });
    const updated = renderer!.root.findByProps({ role: 'combobox' });
    expect(updated.props.placeholder).toBe('Search chats');
  });

  it('anchors a constrained glass dialog above center and closes on Escape', async () => {
    const close = vi.fn();
    await act(async () => {
      renderer = create(<ChatSearchPalette {...paletteProps({ onClose: close })} />);
    });
    const dialog = renderer!.root.findByProps({ role: 'dialog' });
    expect(dialog.props.className).toContain('bg-[var(--oria-surface-floating)]');
    const scrim = renderer!.root.findAll(
      (node) => typeof node.type === 'string' && node.props.className?.includes('scrim-modal')
    )[0];
    expect(scrim.props.className).toContain('items-start');
    expect(scrim.props.className).toContain('justify-center');
    expect(scrim.props.className).toContain('pt-[clamp(16px,25dvh,240px)]');
    expect(dialog.props.className).toContain('max-h-[min(640px,100%)]');
    expect(scrim.props.className).toContain('backdrop-blur-sm');
    expect(scrim.props.className).not.toContain('pt-[15vh]');
    await act(async () =>
      renderer!.root
        .findByProps({ role: 'combobox' })
        .props.onKeyDown({ key: 'Escape', preventDefault: vi.fn() })
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows the no-chats empty state only when the app has no sessions at all', async () => {
    await act(async () => {
      renderer = create(<ChatSearchPalette {...paletteProps()} />);
    });
    await act(async () => {
      renderer!.root.findByProps({ role: 'combobox' }).props.onChange({
        target: { value: 'anything' },
      });
    });
    expect(
      renderer!.root.findAll((node) => node.props.children === 'Create a chat to get started!')
    ).toHaveLength(1);
    act(() => renderer!.unmount());
    renderer = undefined;

    await act(async () => {
      renderer = create(<ChatSearchPalette {...paletteProps({ sessions: [session('one')] })} />);
    });
    await act(async () => {
      renderer!.root.findByProps({ role: 'combobox' }).props.onChange({
        target: { value: 'no such thing' },
      });
    });
    expect(renderer!.root.findAll((node) => node.props.children === 'No matches')).toHaveLength(1);
  });

  it('announces chat rows on selection change but stays silent for quick actions', async () => {
    const pinned = session('pinned', { pinned: true, title: 'Pinned one' });
    const recent = session('recent', { title: 'Recent two' });
    await act(async () => {
      renderer = create(<ChatSearchPalette {...paletteProps({ sessions: [pinned, recent] })} />);
    });

    const input = renderer!.root.findByProps({ role: 'combobox' });
    const status = renderer!.root.findByProps({ role: 'status' });
    // Quick action active → nothing announced.
    expect(status.props.children).toBe('');

    await act(async () => {
      input.props.onKeyDown({ key: 'ArrowDown', preventDefault: vi.fn() });
    });
    // Restart opens the gateway confirmation and stays silent like other quick actions.
    expect(renderer!.root.findByProps({ role: 'status' }).props.children).toBe('');
    await act(async () => {
      input.props.onKeyDown({ key: 'ArrowDown', preventDefault: vi.fn() });
    });
    expect(renderer!.root.findByProps({ role: 'status' }).props.children).toBe(
      'Pinned one, 3 of 4'
    );

    await act(async () => {
      input.props.onKeyDown({ key: 'ArrowDown', preventDefault: vi.fn() });
    });
    expect(renderer!.root.findByProps({ role: 'status' }).props.children).toBe(
      'Recent two, 4 of 4'
    );
  });

  it('selects the active row on Enter and closes before the handler runs', async () => {
    const select = vi.fn();
    const close = vi.fn();
    await act(async () => {
      renderer = create(
        <ChatSearchPalette
          {...paletteProps({
            sessions: [session('one')],
            onSelectSession: select,
            onClose: close,
          })}
        />
      );
    });
    const input = renderer!.root.findByProps({ role: 'combobox' });

    // First option is the Create chat quick action — Enter fires create, not select.
    await act(async () => {
      input.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() });
    });
    expect(close).toHaveBeenCalledOnce();
    act(() => renderer!.unmount());
    renderer = undefined;

    await act(async () => {
      renderer = create(
        <ChatSearchPalette
          {...paletteProps({
            sessions: [session('one')],
            onSelectSession: select,
            onClose: close,
          })}
        />
      );
    });
    const reopenedInput = renderer!.root.findByProps({ role: 'combobox' });
    await act(async () => {
      reopenedInput.props.onKeyDown({ key: 'ArrowDown', preventDefault: vi.fn() });
      reopenedInput.props.onKeyDown({ key: 'ArrowDown', preventDefault: vi.fn() });
    });
    await act(async () => {
      reopenedInput.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() });
    });
    expect(select).toHaveBeenCalledWith('one', undefined);
  });
});
