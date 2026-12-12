import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Butterbar, registerButterbar } from '../../src/shared/ui/Butterbar';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it('rotates notices, pauses on hover, switches dots and unregisters', () => {
  vi.useFakeTimers();
  const a = registerButterbar({ id: 'a', message: 'First' });
  const b = registerButterbar({ id: 'b', message: 'Second' });
  const { container } = render(<Butterbar />);
  expect(screen.getByText('First')).toBeTruthy();
  act(() => vi.advanceTimersByTime(3000));
  expect(screen.getByText('Second')).toBeTruthy();
  fireEvent.mouseEnter(screen.getByRole('region'));
  act(() => vi.advanceTimersByTime(6000));
  expect(screen.getByText('Second')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Notice 1' }));
  expect(screen.getByText('First')).toBeTruthy();
  act(() => {
    a();
    b();
  });
  expect(container.firstChild).toBeNull();
});
it('invokes actions and does not let an old disposer remove a replacement', () => {
  const old = registerButterbar({ id: 'same', message: 'Old' });
  const action = vi.fn();
  const dispose = registerButterbar({
    id: 'same',
    message: 'New',
    action: { label: 'Open', onClick: action },
  });
  render(<Butterbar />);
  act(() => old());
  expect(screen.getByText('New')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  expect(action).toHaveBeenCalledOnce();
  act(() => dispose());
});
