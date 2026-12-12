import { afterEach, expect, it } from 'vitest';
import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { PrivacyMaskControl } from '../../src/modules/oria-shell/components/PrivacyMaskControl';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  document.documentElement.removeAttribute('data-privacy-mask');
});

it('toggles the mask with the shortcut and the status control', () => {
  render(<PrivacyMaskControl language="en" />);
  fireEvent.keyDown(window, { key: 'P', altKey: true, shiftKey: true });
  expect(document.documentElement.dataset.privacyMask).toBe('true');
  fireEvent.click(screen.getByText('Privacy mask on'));
  expect(document.documentElement.hasAttribute('data-privacy-mask')).toBe(false);
});
