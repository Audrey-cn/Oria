import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChoiceSheet } from '../../src/modules/bot-shell/components/ChoiceSheet';

afterEach(cleanup);
it('shows a pending selection and rolls it back when saving fails', async () => {
  let reject!: (reason: Error) => void;
  const save = vi.fn(
    () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      })
  );
  render(
    <ChoiceSheet
      title="Policy"
      value="a"
      options={[
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
      ]}
      onSelect={save}
      onClose={() => {}}
    />
  );
  fireEvent.click(screen.getByRole('radio', { name: 'B' }));
  expect(screen.getByRole('radio', { name: 'B' }).getAttribute('aria-checked')).toBe('true');
  reject(new Error('Save failed'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Save failed'));
  expect(screen.getByRole('radio', { name: 'A' }).getAttribute('aria-checked')).toBe('true');
});
it('closes on Escape', () => {
  const close = vi.fn();
  render(
    <ChoiceSheet
      title="Policy"
      value="a"
      options={[{ value: 'a', label: 'A' }]}
      onSelect={async () => {}}
      onClose={close}
    />
  );
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
});

it('moves by keyboard past unavailable choices', () => {
  const save = vi.fn();
  render(
    <ChoiceSheet
      title="Model"
      value="a"
      options={[
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B', disabled: true },
        { value: 'c', label: 'C' },
      ]}
      onSelect={save}
      onClose={() => {}}
    />
  );
  fireEvent.keyDown(screen.getByRole('radio', { name: 'A' }), { key: 'ArrowDown' });
  expect(save).toHaveBeenCalledExactlyOnceWith('c');
  expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'C' }));
});
