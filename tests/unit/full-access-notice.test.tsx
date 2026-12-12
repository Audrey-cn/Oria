import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

it('keeps dismissal across session changes and remounts, away from the top toolbar', async () => {
  sessionStorage.clear();
  localStorage.clear();
  vi.resetModules();
  const { FullAccessNotice } = await import('../../src/shared/ui/FullAccessNotice');
  const props = {
    fullAccess: true,
    visible: true,
    hasMessages: true,
    userJustToggledFullAccess: true,
    language: 'zh' as const,
  };
  const view = render(<FullAccessNotice {...props} sessionKey="one" />);
  const notice = screen.getByRole('alert');
  expect(notice.parentElement?.className).not.toContain('top-14');
  fireEvent.click(
    document.querySelector('[data-oria-core-full-access-warning-dismiss-session-btn]')!
  );
  expect(sessionStorage.getItem('oria:full-access-warning-dismissed-session:v1')).toBe('1');
  view.rerender(<FullAccessNotice {...props} sessionKey="two" />);
  expect(screen.queryByRole('alert')).toBeNull();
  view.unmount();
  render(<FullAccessNotice {...props} sessionKey="three" />);
  expect(screen.queryByRole('alert')).toBeNull();
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

it('retains dismissal on remount when session storage is unavailable', async () => {
  vi.resetModules();
  const { FullAccessNotice } = await import('../../src/shared/ui/FullAccessNotice');
  const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (
    this: Storage,
    key
  ) {
    if (this === sessionStorage) throw new Error('unavailable');
    return key === 'oria:full-access-warning-dismissed-until:v1' ? null : null;
  });
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('unavailable');
  });
  try {
    const props = {
      fullAccess: true,
      visible: true,
      hasMessages: true,
      userJustToggledFullAccess: true,
      language: 'zh' as const,
      sessionKey: 'one',
    };
    const view = render(<FullAccessNotice {...props} />);
    fireEvent.click(
      document.querySelector('[data-oria-core-full-access-warning-dismiss-session]')!
    );
    view.unmount();
    render(<FullAccessNotice {...props} sessionKey="two" />);
    expect(screen.queryByRole('alert')).toBeNull();
  } finally {
    getItem.mockRestore();
    setItem.mockRestore();
  }
});
