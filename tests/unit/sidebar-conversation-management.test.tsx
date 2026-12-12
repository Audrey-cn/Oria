import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/widgets/codex-shell/ui/SidebarActionMenu', () => ({
  SidebarActionMenu: ({
    sections,
  }: {
    sections: Array<
      { id: string; items?: Array<{ id: string; label: string }> } | { id: string; type: string }
    >;
  }) => (
    <div>
      {sections.map((section) =>
        'items' in section
          ? section.items?.map((item) => (
              <button key={item.id} type="button" data-menu-item={item.id}>
                {item.label}
              </button>
            ))
          : null
      )}
    </div>
  ),
}));

import type { ChatSession } from '../../src/entities/session';
import {
  retainConversationSelection,
  selectVisibleConversations,
  toggleConversationSelection,
} from '../../src/widgets/codex-shell/model/conversation-management';
import { ThreadRow } from '../../src/widgets/codex-shell/ui/ThreadRow';
import { ThreadContextMenu } from '../../src/widgets/codex-shell/ui/ThreadContextMenu';
import { shellCopy } from '../../src/widgets/codex-shell/ui/shell.utils';

const session: ChatSession = {
  id: 'one',
  title: 'First conversation',
  description: '',
  updatedAt: new Date('2026-08-11T00:00:00Z'),
  messages: [],
  mode: 'auto',
};

describe('sidebar conversation management', () => {
  it('keeps selection unique and prunes only conversations that no longer exist', () => {
    expect([...selectVisibleConversations(['one', 'one', 'two'])]).toEqual(['one', 'two']);
    expect([...toggleConversationSelection(new Set(['one']), 'one')]).toEqual([]);
    expect([...toggleConversationSelection(new Set(['one']), 'two')]).toEqual(['one', 'two']);
    expect([
      ...retainConversationSelection(new Set(['one', 'hidden', 'deleted']), [
        'one',
        'hidden',
        'other',
      ]),
    ]).toEqual(['one', 'hidden']);
  });

  it('renders an accessible selected checkbox and suppresses normal row actions', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session,
          currentSessionId: '',
          language: 'en',
          actionsLabel: 'Thread actions',
          selectionLabel: 'Select conversation',
          isManaging: true,
          isSelected: true,
          onSelect: vi.fn(),
          onToggleSelection: vi.fn(),
          onContextMenu: vi.fn(),
        } as React.ComponentProps<typeof ThreadRow> & {
          selectionLabel: string;
          isManaging: boolean;
          isSelected: boolean;
          onToggleSelection: (id: string) => void;
        })}
      />
    );

    expect(html).toContain('role="checkbox"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-label="Select conversation: First conversation"');
    expect(html).not.toContain('aria-label="Thread actions"');
  });

  it('can omit permanent deletion while retaining the archive action', () => {
    const html = renderToStaticMarkup(
      <ThreadContextMenu
        session={session}
        position={{ x: 0, y: 0 }}
        t={shellCopy.en}
        onClose={vi.fn()}
        onRename={vi.fn()}
        onArchive={vi.fn()}
      />
    );

    expect(html).toContain('Archive thread');
    expect(html).not.toContain('Delete thread');
  });

  it('places delete directly below archive inside the primary thread actions', () => {
    const html = renderToStaticMarkup(
      <ThreadContextMenu
        session={session}
        position={{ x: 0, y: 0 }}
        t={shellCopy.en}
        onClose={vi.fn()}
        onArchive={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    const menuItems = Array.from(html.matchAll(/data-menu-item="([^"]+)"/g), (match) => match[1]);
    expect(menuItems).toEqual([
      'pin',
      'mark-unread',
      'archive',
      'delete',
      'move-project',
      'create-section',
      'share',
    ]);
  });

  it('uses non-destructive archive copy for conversation management', () => {
    expect(shellCopy.en.archiveSelectedConversations).toBe('Archive');
    expect(shellCopy.zh.archiveSelectedConversations).toBe('\u5f52\u6863');
    expect(shellCopy.en).not.toHaveProperty('confirmDeleteSelectedConversations');
  });
});
