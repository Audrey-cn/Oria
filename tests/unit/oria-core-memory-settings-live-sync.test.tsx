import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemorySettingsSection } from '../../src/widgets/settings-shell/ui/MemorySettingsSection';
import { invalidateSwrPrefix } from '../../src/shared/lib/swrCache';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';

afterEach(() => {
  cleanup();
  oriaCoreInvalidationBus.resetForTests();
  invalidateSwrPrefix('memory:config');
  delete window.electronAPI;
  vi.useRealTimers();
});

describe('Hermes memory settings live sync', () => {
  it.each([
    { memoryEnabled: false, userProfileEnabled: true },
    { memoryEnabled: true, userProfileEnabled: false },
    { memoryEnabled: false, userProfileEnabled: null },
    { memoryEnabled: null, userProfileEnabled: false },
  ])('shows the unified switch on for %j', async (values) => {
    const getMemoryConfig = vi.fn().mockResolvedValue({ values });
    window.electronAPI = { oriaCore: { getMemoryConfig } } as any;
    render(<MemorySettingsSection language="en" />);

    await screen.findByRole('switch', { name: 'Persistent memory' });
    const dream = screen.getByRole('group', { name: 'Nightly Dream' });
    expect(dream).toBeVisible();
    expect(screen.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('switch', { name: 'Persistent memory' })).toBeChecked();
  });

  it('enables both memory files with one global save from the off state', async () => {
    const values = { memoryEnabled: false, userProfileEnabled: false };
    const getMemoryConfig = vi.fn().mockResolvedValue({ values });
    const saveMemoryConfig = vi.fn().mockResolvedValue({
      ok: true,
      values: { memoryEnabled: true, userProfileEnabled: true },
    });
    window.electronAPI = { oriaCore: { getMemoryConfig, saveMemoryConfig } } as any;
    render(<MemorySettingsSection language="en" />);

    const toggle = await screen.findByRole('switch', { name: 'Persistent memory' });
    expect(toggle).not.toBeChecked();
    await act(async () => fireEvent.click(toggle));

    expect(toggle).toBeChecked();
    expect(saveMemoryConfig).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      patch: { memoryEnabled: true, userProfileEnabled: true },
    });
  });

  it('broadcasts a successful memory save without producing a refresh loop', async () => {
    const disabled = { memoryEnabled: false, userProfileEnabled: false };
    const getMemoryConfig = vi.fn().mockResolvedValue({
      values: { memoryEnabled: false, userProfileEnabled: true },
    });
    const saveMemoryConfig = vi.fn().mockResolvedValue({ ok: true, values: disabled });
    window.electronAPI = { oriaCore: { getMemoryConfig, saveMemoryConfig } } as any;
    const listener = vi.fn();
    const stopBus = oriaCoreInvalidationBus.subscribe(['memory', 'config'], listener);
    render(<MemorySettingsSection language="en" />);
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Persistent memory' })).toBeChecked()
    );
    vi.useFakeTimers();
    await act(async () =>
      fireEvent.click(screen.getByRole('switch', { name: 'Persistent memory' }))
    );
    expect(screen.queryByRole('button', { name: /^(Save|Refresh)$/ })).toBeNull();
    expect(saveMemoryConfig).toHaveBeenCalledWith({
      profile: null,
      patch: disabled,
    });
    expect(screen.getByRole('switch', { name: 'Persistent memory' })).not.toBeChecked();
    getMemoryConfig.mockResolvedValue({ values: disabled });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(listener).toHaveBeenCalledWith(expect.arrayContaining(['memory', 'config']));
    expect(getMemoryConfig).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(getMemoryConfig).toHaveBeenCalledTimes(2);
    stopBus();
  });

  it('keeps the optimistic toggle authoritative during a background read and rolls back a failed save', async () => {
    const getMemoryConfig = vi.fn().mockResolvedValue({ values: { memoryEnabled: true } });
    let finishRead!: (value: unknown) => void;
    let failSave!: (error: Error) => void;
    const saveMemoryConfig = vi.fn(
      () =>
        new Promise((_, reject) => {
          failSave = reject;
        })
    );
    window.electronAPI = { oriaCore: { getMemoryConfig, saveMemoryConfig } } as any;
    const stopBus = oriaCoreInvalidationBus.subscribe(['config'], () => {});
    render(<MemorySettingsSection language="en" />);
    const toggle = await screen.findByRole('switch', { name: 'Persistent memory' });
    expect(toggle).toBeChecked();
    vi.useFakeTimers();
    getMemoryConfig.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve;
        })
    );
    await act(async () => {
      oriaCoreInvalidationBus.emit(['memory']);
      await vi.advanceTimersByTimeAsync(200);
    });

    fireEvent.click(toggle);
    expect(saveMemoryConfig).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      patch: { memoryEnabled: false, userProfileEnabled: false },
    });
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
    await act(async () => finishRead({ values: { memoryEnabled: true } }));
    expect(toggle).not.toBeChecked();

    await act(async () => failSave(new Error('Hermes rejected the write')));
    expect(toggle).toBeChecked();
    expect(toggle).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Oria Core rejected the write');
    stopBus();
  });

  it('waits for an ongoing write before reading settings after a remount', async () => {
    const disabled = { memoryEnabled: false, userProfileEnabled: false };
    const getMemoryConfig = vi
      .fn()
      .mockResolvedValueOnce({ values: { memoryEnabled: true } })
      .mockResolvedValue({ values: disabled });
    let finishSave!: (value: unknown) => void;
    const saveMemoryConfig = vi.fn(
      () =>
        new Promise((resolve) => {
          finishSave = resolve;
        })
    );
    window.electronAPI = { oriaCore: { getMemoryConfig, saveMemoryConfig } } as any;
    const first = render(<MemorySettingsSection language="en" />);
    const toggle = await screen.findByRole('switch', { name: 'Persistent memory' });
    fireEvent.click(toggle);
    first.unmount();
    render(<MemorySettingsSection language="en" />);
    expect(getMemoryConfig).toHaveBeenCalledTimes(1);
    await act(async () => finishSave({ ok: true, values: disabled }));
    expect(getMemoryConfig).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('switch', { name: 'Persistent memory' })).not.toBeChecked();
  });
});
