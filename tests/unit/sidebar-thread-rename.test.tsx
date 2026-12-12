// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ChatSession } from '../../src/entities/session';
import { ThreadContextMenu } from '../../src/widgets/codex-shell/ui/ThreadContextMenu';

afterEach(cleanup);

const session: ChatSession = {
  id: 'thread-1',
  title: 'Before',
  description: '',
  updatedAt: new Date(0),
  messages: [],
  mode: 'auto',
};

function showMenu() {
  const rename = vi.fn();
  const close = vi.fn();
  const pin = vi.fn();
  function Host() {
    const [opened, setOpened] = useState(true);
    return opened ? (
      <ThreadContextMenu
        position={{ x: 10, y: 10 }}
        session={session}
        t={{ rename: 'Rename', pin: 'Pin' }}
        onRename={rename}
        onPin={pin}
        onClose={() => {
          close();
          setOpened(false);
        }}
      />
    ) : null;
  }
  render(<Host />);
  return { rename, close, pin };
}
it('keeps the thread menu mounted for inline rename until Enter submits the new title', () => {
  const { rename, close } = showMenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
  expect(close).not.toHaveBeenCalled();
  const input = screen.getByRole('textbox', { name: 'Rename' }) as HTMLInputElement;
  expect(input.value).toBe('Before');
  fireEvent.change(input, { target: { value: '  After  ' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(rename).toHaveBeenCalledExactlyOnceWith('thread-1', 'After');
  expect(close).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('cancels a rename without committing and still closes the menu on ordinary actions', () => {
  const { rename, close, pin } = showMenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
  const input = screen.getByRole('textbox', { name: 'Rename' });
  fireEvent.change(input, { target: { value: 'Not saved' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(rename).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Pin' }));
  expect(pin).toHaveBeenCalledExactlyOnceWith('thread-1');
  expect(close).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('does not install an outside-click listener after the rename editor unmounts', () => {
  vi.useFakeTimers();
  try {
    showMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Rename' });
    fireEvent.change(input, { target: { value: 'Saved immediately' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByRole('textbox')).toBeNull();
    const add = vi.spyOn(document, 'addEventListener');
    try {
      vi.advanceTimersByTime(1);
      expect(add.mock.calls.map(([type]) => type)).not.toContain('mousedown');
    } finally {
      add.mockRestore();
    }
  } finally {
    vi.useRealTimers();
  }
});
