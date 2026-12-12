import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { ChatSession } from '../../src/entities/session';
import { ThreadRow } from '../../src/widgets/codex-shell/ui/ThreadRow';
import { fireEvent, render, within } from '@testing-library/react';

const noOp = () => undefined;

function session(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'test-session',
    title: 'Test conversation',
    description: '',
    updatedAt: new Date('2026-11-25T18:06:00Z'),
    messages: [],
    mode: 'act',
    workspaceKind: 'projectless',
    ...overrides,
  };
}

describe('sidebar session row — 4-state right-slot priority', () => {
  it('shows 2×2 pulse dots for running state', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session: session(),
          currentSessionId: 'test-session',
          taskStatus: 'running',
          language: 'en',
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ThreadRow>)}
      />
    );
    expect(html).toContain('data-thread-task-status="running"');
    expect(html).toContain('ncc-dot-orbit');
    expect(html).toContain('motion-reduce:animate-none');
    expect(html).not.toContain('>Running</span>');
  });

  it('shows terminal glyph for background process (subagent running)', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session: session(),
          currentSessionId: 'other',
          taskStatus: 'running',
          subagentSummary: { total: 2, queued: 0, running: 1, needsAttention: 0, finished: 1 },
          language: 'en',
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ThreadRow>)}
      />
    );
    // background process takes priority over running when subagent.running > 0
    expect(html).toContain('ncc-blink');
    expect(html).toContain('motion-reduce:animate-none');
  });

  it('shows breathing warning dot for needs-approval', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session: session(),
          currentSessionId: 'other',
          taskStatus: 'needs-approval',
          language: 'en',
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ThreadRow>)}
      />
    );
    expect(html).toContain('data-thread-task-status="needs-approval"');
    expect(html).toContain('bg-warning');
    expect(html).toContain('animate-pulse');
    expect(html).toContain('text-warning');
  });

  it('shows breathing ice-blue dot for needs-input', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session: session(),
          currentSessionId: 'other',
          taskStatus: 'needs-input',
          language: 'en',
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ThreadRow>)}
      />
    );
    expect(html).toContain('data-thread-task-status="needs-input"');
    expect(html).toContain('bg-sky-400');
    expect(html).toContain('animate-pulse');
  });

  it('shows timestamp for idle rows', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session: session(),
          currentSessionId: 'other',
          taskStatus: 'idle',
          language: 'en',
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ThreadRow>)}
      />
    );
    expect(html).toContain('data-sidebar-thread-time');
    expect(html).toContain('tabular-nums');
    expect(html).not.toContain('data-thread-task-status');
  });
});

describe('sidebar session row — hover actions', () => {
  it('opens the thread menu from the only hover action on a pinned thread', () => {
    const onContextMenu = vi.fn();
    const onSelect = vi.fn();
    const { container } = render(
      <ThreadRow
        session={session({ pinned: true })}
        currentSessionId="test-session"
        language="en"
        onSelect={onSelect}
        onContextMenu={onContextMenu}
      />
    );
    const actions = container.querySelector<HTMLElement>('[data-sidebar-thread-hover-actions]')!;
    const more = within(actions).getByRole('button', { name: 'Thread actions' });
    expect(within(actions).getAllByRole('button')).toEqual([more]);
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(more);
    expect(onContextMenu).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'test-session');
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('sidebar session row — gradient title mask', () => {
  it('applies gradient mask to prevent abrupt title truncation', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session: session({
            title: 'Very long conversation title that should fade out gracefully',
          }),
          currentSessionId: 'other',
          taskStatus: 'idle',
          language: 'en',
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ThreadRow>)}
      />
    );
    expect(html).toContain(
      'group-hover:[mask-image:linear-gradient(to_right,black_72%,transparent_100%)]'
    );
    expect(html).toContain('data-sidebar-thread-title');
  });
});
