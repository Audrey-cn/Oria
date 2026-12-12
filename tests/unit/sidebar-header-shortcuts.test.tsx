/** @vitest-environment jsdom */

import { act } from 'react';
import { fireEvent, screen } from '@testing-library/react';
import type { ChatSession } from '../../src/entities/session';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppSettings } from '../../src/types';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
// renderer-public-api-boundary: sidebar surfaces through the widget public entry.
import { ChatSearchPalette, CodexSidebar, SidebarHeader } from '../../src/widgets/codex-shell';
import { ShellModeTabs } from '../../src/modules/bot-shell';

const settings = { language: 'en' } as AppSettings;
const originalScrollIntoView = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'scrollIntoView'
);

function pressKey(key: string, init: KeyboardEventInit = {}) {
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  );
}

describe('sidebar header keyboard shortcuts', () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    useSidebarStore.setState({
      activityFilter: 'all',
      isActivityMode: false,
      chatSearchOpen: false,
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.replaceChildren();
    useSidebarStore.setState({
      activityFilter: 'all',
      isActivityMode: false,
      chatSearchOpen: false,
    });
    vi.restoreAllMocks();
    if (originalScrollIntoView) {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
    vi.unstubAllGlobals();
  });

  it.each([
    {
      language: 'en',
      labels: ['New chat', 'Memory Starmap', 'Automations', 'Extensions'],
    },
    { language: 'zh', labels: ['新对话', '记忆星图', '自动化', '扩展中心'] },
  ] as const)(
    'uses the prescribed icons and matching flat rows in $language',
    async ({ language, labels }) => {
      await act(async () => {
        root.render(<SidebarHeader settings={{ ...settings, language }} onNew={vi.fn()} />);
      });

      const buttons = Array.from(host.querySelectorAll('button'));
      expect(buttons).toHaveLength(4);
      expect(buttons.map((button) => button.querySelector('span.truncate')?.textContent)).toEqual(
        labels
      );
      expect(buttons.map((button) => button.querySelector('svg')?.getAttribute('class'))).toEqual([
        expect.stringContaining('lucide-square-pen'),
        expect.stringContaining('lucide-orbit'),
        expect.stringContaining('lucide-calendar-clock'),
        expect.stringContaining('lucide-blocks'),
      ]);
      expect(new Set(buttons.map((button) => button.className)).size).toBe(1);
      for (const button of buttons) {
        expect(button.className).toContain('hover:bg-control-hover');
        expect(
          button.className.split(/\s+/).some((token) => /^(bg-|border|shadow)/.test(token))
        ).toBe(false);
        expect(button.querySelector('svg')?.getAttribute('width')).toBe('16');
        expect(button.querySelector('svg')?.getAttribute('height')).toBe('16');
      }
    }
  );

  it.each([
    { platform: 'MacIntel', label: '⌘N' },
    { platform: 'Win32', label: 'Ctrl+N' },
  ])(
    'keeps the $platform new-chat shortcut faint and hidden until hover or focus',
    async ({ platform, label }) => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      await act(async () => root.render(<SidebarHeader settings={settings} onNew={vi.fn()} />));

      const button = host.querySelector('button')!;
      const hint = button.querySelector('kbd');
      expect(hint?.textContent).toBe(label);
      expect(hint?.getAttribute('aria-hidden')).toBe('true');
      expect(button.className.split(/\s+/)).toContain('group');
      expect(hint?.className).toContain('opacity-0');
      expect(hint?.className).toContain('group-hover:opacity-100');
      expect(hint?.className).toContain('group-focus-visible:opacity-100');
      expect(hint?.className).toContain('text-text-500');
    }
  );

  it('leaves the retired CmdOrCtrl+Alt+U Activity shortcut unbound', async () => {
    await act(async () => {
      root.render(<SidebarHeader settings={settings} onNew={vi.fn()} />);
    });

    expect(useSidebarStore.getState().isActivityMode).toBe(false);
    await act(async () => pressKey('u', { ctrlKey: true, altKey: true }));
    expect(useSidebarStore.getState().isActivityMode).toBe(false);
    await act(async () => pressKey('u', { ctrlKey: true, altKey: true }));
    expect(useSidebarStore.getState().isActivityMode).toBe(false);
  });

  it('does not bind CmdOrCtrl+K — the chat-search single source lives at the shell (batch-2 contract §2.1)', async () => {
    await act(async () => {
      root.render(<SidebarHeader settings={settings} onNew={vi.fn()} />);
    });

    expect(useSidebarStore.getState().chatSearchOpen).toBe(false);
    await act(async () => pressKey('k', { ctrlKey: true }));
    expect(useSidebarStore.getState().chatSearchOpen).toBe(false);
  });

  it('does not hijack the Activity shortcut from inside a text input', async () => {
    await act(async () => {
      root.render(<SidebarHeader settings={settings} onNew={vi.fn()} />);
    });
    const input = document.createElement('input');
    document.body.append(input);

    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'u',
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        altKey: true,
      })
    );
    expect(useSidebarStore.getState().isActivityMode).toBe(false);
    input.remove();
  });

  function sidebar(overrides: Partial<React.ComponentProps<typeof CodexSidebar>> = {}) {
    return (
      <CodexSidebar
        sessions={[]}
        projects={[]}
        currentSessionId=""
        settings={settings}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        onOpenSettings={vi.fn()}
        onCreateProject={vi.fn()}
        onSelectProject={vi.fn()}
        {...overrides}
      />
    );
  }

  it('opens Conversation history for the thread in the sidebar menu', async () => {
    const session: ChatSession = {
      id: 'history-session',
      title: 'Saved conversation',
      workspaceKind: 'projectless',
      description: '',
      mode: 'act',
      messages: [],
      updatedAt: new Date(),
    };
    const onOpenThreadHistory = vi.fn();
    const onSelect = vi.fn();
    await act(async () =>
      root.render(sidebar({ sessions: [session], onOpenThreadHistory, onSelect }))
    );
    const row = host.querySelector('[data-sidebar-session-id="history-session"]')!;
    await act(async () => fireEvent.contextMenu(row));
    await act(async () =>
      fireEvent.click(screen.getByRole('menuitem', { name: 'Conversation history' }))
    );
    expect(onOpenThreadHistory).toHaveBeenCalledExactlyOnceWith(session.id);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it.each([true, false])(
    'places the mode pill beside the avatar and places Search immediately left of collapse with floating header = %s',
    async (floatingWindowHeader) => {
      const onToggleSidebar = vi.fn();
      await act(async () =>
        root.render(
          sidebar({
            floatingWindowHeader,
            onToggleSidebar,
            modeToggle: <ShellModeTabs mode="workbench" language="en" onSelect={vi.fn()} />,
          })
        )
      );
      const topbar = host.querySelector('[data-shell-sidebar-topbar]')!;
      const search = topbar.querySelector<HTMLButtonElement>('[data-sidebar-search-trigger]')!;
      const collapse = topbar.querySelector<HTMLButtonElement>('[data-shell-toggle-sidebar]')!;
      const userRow = host.querySelector('.shell-dock-user-row')!;
      const modes = userRow.querySelector('[role="group"]')!;
      expect(search).toBeTruthy();
      expect(topbar.className).toContain('shell-sidebar-topbar');
      expect(topbar.className).toContain('-mx-2');
      expect(topbar.firstElementChild).toBe(search);
      expect(topbar.lastElementChild).toBe(collapse);
      expect(topbar.childElementCount).toBe(2);
      expect(userRow.firstElementChild?.classList.contains('shell-dock-user-button')).toBe(true);
      expect(userRow.lastElementChild).toBe(modes);
      expect(modes?.getAttribute('aria-label')).toBe('Shell mode');
      expect(topbar.querySelector('[data-gateway-status-trigger]')).toBeNull();
      expect(search.className).toContain('h-8 w-8');
      expect(collapse.className).toContain('h-8 w-8');
      expect(search.title).toMatch(/^Search · (Ctrl\+K|⌘K)$/);
      expect(host.querySelector('[data-sidebar-brand-row]')).toBeNull();
      expect(host.querySelector('[data-sidebar-activity-trigger]')).toBeNull();
      expect(host.querySelector('[data-shell-sidebar-header]')?.contains(search)).toBe(false);
      expect(host.querySelector('.shell-bottom-dock [role="group"]')).toBe(modes);
      await act(async () => collapse.click());
      expect(onToggleSidebar).toHaveBeenCalledOnce();
    }
  );

  it('keeps thread hover quiet and opens Pin and Archive from the overflow menu', async () => {
    vi.useFakeTimers();
    try {
      const session: ChatSession = {
        id: 'recent',
        title: 'Recent conversation',
        description: '',
        updatedAt: new Date(),
        messages: [],
        mode: 'act',
        workspaceKind: 'projectless',
      };
      const onPinSession = vi.fn();
      const onArchive = vi.fn();
      await act(async () => root.render(sidebar({ sessions: [session], onPinSession, onArchive })));
      const row = host.querySelector('[data-sidebar-thread-row]')!;
      await act(async () => {
        fireEvent.mouseEnter(row);
        vi.advanceTimersByTime(500);
      });
      expect(document.querySelector('[data-sidebar-hover-card]')).toBeNull();

      const more = row.querySelector<HTMLButtonElement>('[data-sidebar-thread-more]')!;
      await act(async () => {
        more.focus();
        more.click();
      });
      await act(async () => screen.getByRole('menuitem', { name: 'Pin', exact: true }).click());
      expect(onPinSession).toHaveBeenCalledExactlyOnceWith(session.id);

      await act(async () => more.click());
      await act(async () => screen.getByRole('menuitem', { name: 'Archive thread' }).click());
      expect(onArchive).toHaveBeenCalledExactlyOnceWith(session.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['en', 'zh'] as const)(
    'removes archive and gateway shortcuts from the %s topbar',
    async (language) => {
      await act(async () =>
        root.render(
          sidebar({
            settings: { language } as AppSettings,
            onToggleSidebar: vi.fn(),
            onOpenArchivedSessions: vi.fn(),
          })
        )
      );
      const topbar = host.querySelector('[data-shell-sidebar-topbar]')!;
      expect(topbar.querySelectorAll('button')).toHaveLength(2);
      expect(topbar.querySelector('[data-sidebar-search-trigger]')).toBeTruthy();
      expect(topbar.querySelector('[data-sidebar-archived-shortcut]')).toBeNull();
      expect(topbar.querySelector('[data-gateway-status-trigger]')).toBeNull();
    }
  );

  it.each([
    { platform: 'MacIntel', shortcut: '⌘K' },
    { platform: 'Win32', shortcut: 'Ctrl+K' },
  ])(
    'labels search and reserves traffic light spacing on $platform',
    async ({ platform, shortcut }) => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      await act(async () =>
        root.render(
          sidebar({
            floatingWindowHeader: true,
            settings: { language: 'zh' } as AppSettings,
          })
        )
      );
      const topbar = host.querySelector<HTMLElement>('[data-shell-sidebar-topbar]')!;
      const search = host.querySelector<HTMLButtonElement>('[data-sidebar-search-trigger]')!;
      expect(search.title).toBe(`搜索 · ${shortcut}`);
      expect(search.getAttribute('aria-label')).toBe('搜索');
      expect(topbar.className).toContain('shell-sidebar-topbar');
      // Negative frame margins let the shared topbar padding start at the outer edge.
      expect(topbar.style.paddingLeft).toBe('98px');
    }
  );

  it('keeps search available without a collapse control and closes context menus when opened', async () => {
    await act(async () => root.render(sidebar()));
    const topbar = host.querySelector('[data-shell-sidebar-topbar]')!;
    expect(topbar).toBeTruthy();
    expect(topbar.querySelector('[data-shell-toggle-sidebar]')).toBeNull();
    const search = host.querySelector<HTMLButtonElement>('[data-sidebar-search-trigger]')!;
    await act(async () => {
      useSidebarStore
        .getState()
        .openContextMenu({ type: 'thread', targetId: 'missing', x: 0, y: 0 });
      search.click();
    });
    expect(useSidebarStore.getState().contextMenu).toBeNull();
    expect(useSidebarStore.getState().chatSearchOpen).toBe(true);
    expect(search.getAttribute('aria-expanded')).toBe('true');
    expect(search.getAttribute('aria-haspopup')).toBe('dialog');
    await act(async () => search.click());
    expect(useSidebarStore.getState().chatSearchOpen).toBe(true);
  });

  it('opens the top-anchored search dialog outside the sidebar with a centered horizontal position', async () => {
    function SearchHarness() {
      const open = useSidebarStore((state) => state.chatSearchOpen);
      return (
        <>
          {sidebar()}
          <ChatSearchPalette
            isOpen={open}
            onClose={() => useSidebarStore.getState().setChatSearchOpen(false)}
            sessions={[]}
            projects={[]}
            language="en"
            onSelectSession={vi.fn()}
            onCreateChat={vi.fn()}
            onStopCurrentTask={vi.fn()}
          />
        </>
      );
    }
    await act(async () => root.render(<SearchHarness />));
    const search = host.querySelector<HTMLButtonElement>('[data-sidebar-search-trigger]')!;
    await act(async () => search.click());
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    expect(dialog.parentElement?.classList.contains('items-start')).toBe(true);
    expect(dialog.parentElement?.classList.contains('justify-center')).toBe(true);
    expect(dialog.parentElement?.className).toContain('pt-[clamp(16px,25dvh,240px)]');
    expect(dialog.className).toContain('max-h-[min(640px,100%)]');
    expect(dialog.parentElement?.className).toContain('backdrop-blur-sm');
    const input = dialog.querySelector<HTMLInputElement>('[role="combobox"]')!;
    expect(host.querySelector('[data-shell-sidebar]')?.contains(input)).toBe(false);
    await act(async () => {
      input.value = 'query';
      search.click();
    });
    expect(document.activeElement).toBe(input);
    expect(useSidebarStore.getState().chatSearchOpen).toBe(true);
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        })
      )
    );
    expect(useSidebarStore.getState().chatSearchOpen).toBe(false);
  });
});
