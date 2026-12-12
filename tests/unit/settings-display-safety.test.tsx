import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import type { AppSettings } from '../../src/types';
import { invalidateSwrPrefix } from '../../src/shared/lib/swrCache';
import { ChatSettingsSection } from '../../src/widgets/settings-shell/ui/ChatSettingsSection';
import { EnvCredentialsSection } from '../../src/widgets/settings-shell/ui/EnvCredentialsSection';
import {
  LocalDataSettingsSection,
  MemorySettingsSection,
} from '../../src/widgets/settings-shell/ui/MemorySettingsSection';
import { RuntimeSettingsSection } from '../../src/widgets/settings-shell/ui/RuntimeSettingsSection';
import { SafetySettingsSection } from '../../src/widgets/settings-shell/ui/SafetySettingsSection';
import { ToolsetsSettingsSection } from '../../src/widgets/settings-shell/ui/ToolsetsSettingsSection';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  invalidateSwrPrefix('memory:config');
});

describe('settings error display', () => {
  it.each([
    ['getChatConfig', ChatSettingsSection],
    ['getSafetyConfig', SafetySettingsSection],
    ['getMemoryConfig', MemorySettingsSection],
    ['getTerminalBackends', RuntimeSettingsSection],
    ['listEnvVars', EnvCredentialsSection],
    ['listToolsets', ToolsetsSettingsSection],
  ] as const)(
    'localizes %s failures during startup without disclosing IPC details',
    async (method, Section) => {
      const gateway = method === 'getSafetyConfig' ? 'Hermes Gateway' : 'Oria Engine';
      const failure = new Error(
        `Error invoking remote method 'oria-engine:private': Error: ${gateway} is not ready (starting)`
      );
      vi.stubGlobal('electronAPI', {
        oriaCore: {
          [method]: vi.fn().mockRejectedValue(failure),
          setToolsetEnabled: vi.fn(),
          getToolsetConfig: vi.fn(),
          getToolsetModels: vi.fn(),
          selectToolsetProvider: vi.fn(),
          selectToolsetModel: vi.fn(),
        },
      });
      const { container } = render(<Section language="zh" />);
      expect((await screen.findByRole('alert')).textContent).toContain('正在启动');
      expect(container.innerHTML).not.toMatch(/private|remote method|oria-engine:/);
    }
  );

  it('keeps retry available and preserves authored reasons after an IPC failure', async () => {
    const reason = 'Revision conflict. Reopen this panel.';
    const getChatConfig = vi
      .fn()
      .mockRejectedValueOnce(new Error('SQLITE_BUSY: /Users/example/config'))
      .mockRejectedValueOnce(new Error(reason))
      .mockResolvedValue({ values: { personality: '', timezone: null, showReasoning: true } });
    vi.stubGlobal('electronAPI', { oriaCore: { getChatConfig } });
    render(<ChatSettingsSection language="en" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/database.*busy/i);
    expect(alert.textContent).not.toContain('private');
    fireEvent.click(within(alert).getByRole('button', { name: 'Refresh' }));
    await screen.findByText(reason);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByRole('switch')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('protects rejected saves and restores the previous memory switch state', async () => {
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getMemoryConfig: vi.fn().mockResolvedValue({ values: { memoryEnabled: true } }),
        saveMemoryConfig: vi
          .fn()
          .mockRejectedValue(new Error('Revision conflict. Authorization: Bearer private-token')),
      },
    });
    render(<MemorySettingsSection language="en" />);
    const toggle = await screen.findByRole('switch', { name: 'Persistent memory' });
    fireEvent.click(toggle);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/try again/i);
    expect(alert.textContent).not.toContain('private-token');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('keeps private paths out of the settings action banner', async () => {
    vi.stubGlobal('electronAPI', {
      oriaCore: { getMemoryConfig: vi.fn().mockResolvedValue({ values: { memoryEnabled: true } }) },
      openDataDirectory: vi
        .fn()
        .mockResolvedValue({ ok: false, error: 'ENOENT: /Users/example/Oria' }),
    });
    render(
      <SettingsPanel
        isOpen
        inline
        initialSection="data-privacy"
        settings={{ language: 'en', theme: 'auto', allowedOrigins: [] } as AppSettings}
        onClose={vi.fn()}
        onUpdate={vi.fn()}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Open' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/file or folder not found/i);
    expect(alert.textContent).not.toContain('private');
  });

  it('only filters export errors, leaving the successful destination visible', async () => {
    const exportData = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'ENOSPC: /Users/example/temp' })
      .mockResolvedValueOnce({ ok: true, filePath: '/Users/bob/export.json' });
    vi.stubGlobal('electronAPI', { settingsMaintenance: { exportData } });
    render(<LocalDataSettingsSection language="en" />);
    const button = screen.getByRole('button', { name: 'Export' });
    fireEvent.click(button);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/disk is full/i);
    expect(alert.textContent).not.toContain('private');
    fireEvent.click(button);
    expect((await screen.findByRole('status')).textContent).toContain('/Users/bob/export.json');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
