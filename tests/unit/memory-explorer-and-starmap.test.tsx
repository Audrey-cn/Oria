import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateSwrPrefix } from '../../src/shared/lib/swrCache';
import { MemorySettingsSection } from '../../src/widgets/settings-shell/ui/MemorySettingsSection';

function setup() {
  const values = { memoryEnabled: true, userProfileEnabled: true, memoryCharLimit: 2400 };
  const getMemoryConfig = vi.fn().mockResolvedValue({ values });
  const saveMemoryConfig = vi.fn().mockResolvedValue({
    ok: true,
    values: { ...values, memoryEnabled: false, userProfileEnabled: false },
  });
  window.electronAPI = {
    oriaCore: { getMemoryConfig, saveMemoryConfig },
  } as unknown as typeof window.electronAPI;

  render(<MemorySettingsSection language="en" />);
  return { saveMemoryConfig };
}

afterEach(() => {
  cleanup();
  invalidateSwrPrefix('memory:config');
  delete window.electronAPI;
  vi.restoreAllMocks();
});

describe('Memory settings', () => {
  it('saves both persistent memory flags atomically alongside the Nightly Dream setting', async () => {
    const { saveMemoryConfig } = setup();
    const toggle = await screen.findByRole('switch', { name: 'Persistent memory' });
    expect(screen.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);

    expect(saveMemoryConfig).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      patch: { memoryEnabled: false, userProfileEnabled: false },
    });
    expect(
      await screen.findByRole('switch', { name: 'Persistent memory', checked: false })
    ).toBeEnabled();
  });
});
