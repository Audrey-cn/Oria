import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { setRunMode } = vi.hoisted(() => ({ setRunMode: vi.fn() }));
vi.mock('../../src/stores/useAppStore', () => ({
  useAppStore: (select: (state: unknown) => unknown) => select({ setRunMode }),
}));
import {
  RunModeSelector,
  isRunModeStatusVisible,
} from '../../src/features/permission-settings/ui/RunModeSelector';

let saveSafetyConfig: ReturnType<typeof vi.fn>;
beforeEach(() => {
  setRunMode.mockReset().mockResolvedValue({ ok: true });
  saveSafetyConfig = vi.fn(async ({ patch }) => ({ ok: true, profile: null, values: patch }));
  Object.assign(window, {
    electronAPI: {
      oriaCore: {
        getSafetyConfig: vi.fn(async () => ({
          profile: null,
          values: { approvalsMode: 'smart', executionPolicy: 'balanced' },
        })),
        saveSafetyConfig,
      },
    },
  });
});
afterEach(cleanup);

describe('Run mode selector visual-test contract', () => {
  it('shows a persisted Full Auto policy without projecting it to Balanced', () => {
    render(<RunModeSelector runMode="full-auto" language="en" />);
    expect(screen.getByRole('button', { name: 'Run mode: Full Auto' })).toHaveAttribute(
      'data-agent-mode-trigger'
    );
  });

  it('offers four policies and confirms Full Auto before changing either runtime', async () => {
    render(<RunModeSelector runMode="standard" language="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Run mode: Balanced' }));
    expect(screen.getAllByRole('option')).toHaveLength(4);
    for (const [label, icon] of [
      ['Strict', 'lock'],
      ['Balanced', 'shield-check'],
      ['Trusted', 'zap'],
      ['Full Auto', 'rocket'],
    ]) {
      expect(
        screen.getByRole('option', { name: new RegExp(label) }).querySelector(`.lucide-${icon}`)
      ).toBeInTheDocument();
    }
    const fullAuto = screen.getByRole('option', { name: /Full Auto/ });
    expect(fullAuto).toHaveAttribute('data-agent-mode-option', 'full-auto');
    fireEvent.click(fullAuto);
    const dialog = screen.getByRole('dialog', { name: 'Enable Full Auto?' });
    expect(saveSafetyConfig).not.toHaveBeenCalled();
    expect(setRunMode).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enable Full Auto' }));
    await waitFor(() => expect(setRunMode).toHaveBeenCalledWith('full-auto'));
    expect(saveSafetyConfig).toHaveBeenCalledWith({
      profile: null,
      patch: { approvalsMode: 'off', executionPolicy: 'full-auto' },
    });
  });

  it('retains an error and rolls native policy back after a failed transition', async () => {
    setRunMode.mockResolvedValueOnce({ ok: false, error: 'runtime offline' });
    render(<RunModeSelector runMode="standard" language="en" />);
    const trigger = screen.getByRole('button', { name: 'Run mode: Balanced' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('option', { name: /Trusted/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('runtime offline'));
    expect(saveSafetyConfig).toHaveBeenLastCalledWith({
      profile: null,
      patch: { approvalsMode: 'smart', executionPolicy: 'balanced' },
    });
    fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('runtime offline');
    expect(isRunModeStatusVisible(true, '')).toBe(true);
    expect(isRunModeStatusVisible(false, 'runtime offline')).toBe(true);
    expect(isRunModeStatusVisible(false, '')).toBe(false);
  });
});
