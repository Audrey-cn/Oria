import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import { useAppStore } from '../../src/stores/useAppStore';
import type { AppSettings } from '../../src/types';

const settings = {
  language: 'en',
  theme: 'auto',
  allowedOrigins: [],
  voiceDictationEnabled: false,
  voiceTranscriptionApiKey: 'saved-voice-credential',
  userName: 'User',
} as AppSettings;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(initialSection: 'diagnostics' | 'logs' | 'voice-dictation' = 'diagnostics') {
  return render(
    <SettingsPanel
      isOpen
      inline
      initialSection={initialSection}
      settings={settings}
      onClose={vi.fn()}
      onUpdate={vi.fn()}
    />
  );
}

describe('Diagnostics & Feedback', () => {
  it('shows three Help & About tabs, with both diagnostics drawers collapsed', () => {
    const { container } = mount();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Version',
      'Shortcuts',
      'Diagnostics & Feedback',
    ]);
    expect(
      screen.getByRole('tab', { name: 'Diagnostics & Feedback' }).getAttribute('aria-selected')
    ).toBe('true');
    expect(container.querySelectorAll('[data-settings-view="diagnostics"] details')).toHaveLength(
      2
    );
    expect(
      container.querySelectorAll('[data-settings-view="diagnostics"] details[open]')
    ).toHaveLength(0);
    expect(
      (
        screen.getByLabelText(
          'Automatically attach a redacted diagnostic summary'
        ) as HTMLInputElement
      ).checked
    ).toBe(true);
  });

  it('resolves the legacy logs route to the unified tab with live logs open', async () => {
    vi.stubGlobal('electronAPI', { logger: { getRecentLogs: vi.fn().mockResolvedValue('') } });
    const { container } = mount('logs');
    expect(container.querySelector('[data-settings-pane="detail"]')).not.toBeNull();
    expect(
      screen.getByRole('tab', { name: 'Diagnostics & Feedback' }).getAttribute('aria-selected')
    ).toBe('true');
    await waitFor(() =>
      expect(container.querySelector('details[open] [data-settings-editor="logs"]')).not.toBeNull()
    );
    expect((screen.getByLabelText('Follow') as HTMLInputElement).checked).toBe(true);
    expect(container.querySelector('[data-self-check-section]')?.closest('details')?.open).toBe(
      false
    );
  });

  it('opens a diagnostics deep link without remounting the feedback form', () => {
    const props = { isOpen: true, inline: true, settings, onClose: vi.fn(), onUpdate: vi.fn() };
    const view = render(<SettingsPanel {...props} initialSection="diagnostics" />);
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Keep this feedback draft' } });

    view.rerender(<SettingsPanel {...props} initialSection="self-check" />);

    expect(screen.getByRole('textbox', { name: 'Title' })).toBe(title);
    expect(title).toHaveProperty('value', 'Keep this feedback draft');
    expect(
      view.container.querySelector('[data-self-check-section]')?.closest('details')?.open
    ).toBe(true);
  });

  it('copies a diagnostic report and prefills a redacted issue using desktop IPC', async () => {
    const macFixturePath = ['', 'Users', 'LocalPerson', 'My Files', 'private.log'].join('/');
    const winFixturePath = ['C:', 'Users', 'Windows Person', 'private', 'workspace.txt'].join('\\');
    const logs = [
      '[time] [info] [runtime] routine startup',
      `[time] [warn] [runtime] Retry failed: path=${macFixturePath}`,
      '[time] [ERROR] [runtime] Authorization: Bearer abc123',
      '[time] [error] [runtime] {"clientSecret":"test with spaces","apiKey":"short-key","refreshToken":"refresh-value"}',
      `[time] [WARN] [runtime] ${winFixturePath}`,
      '[time] [ERROR] [runtime] file:///home/linuxperson/private.txt',
      '[time] [WARN] [runtime] LocalPerson used saved-voice-credential',
      '[time] [ERROR] [runtime] endpoint=https://local:credential@host.invalid/?access_token=encoded%2Bsecret',
      '[time] [WARN] [runtime] Set-Cookie: session=example-cookie; other=second-cookie',
    ].join('\n');
    const getRecentLogs = vi.fn().mockResolvedValue(logs);
    const openExternalUrl = vi.fn().mockResolvedValue({ ok: true });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('electronAPI', {
      ping: vi.fn().mockResolvedValue('pong'),
      getAppVersion: vi.fn().mockResolvedValue('10.2.0'),
      platformDetect: { getInfo: vi.fn().mockResolvedValue({ os: 'macos' }) },
      logger: { getRecentLogs },
      openExternalUrl,
    });
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      mount();
      fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostic report' }));
      await screen.findByText('Diagnostic report copied.');
      const [report] = writeText.mock.calls[0];
      expect(report).toContain('App Version: 10.2.0');
      expect(report).toContain('OS: macos');
      expect(report).toContain('### System self-check');
      expect(report).toContain('Retry failed');
      expect(report).toContain('[ERROR]');
      expect(report).not.toContain('routine startup');
      expect(report).not.toMatch(
        /LocalPerson|Windows Person|linuxperson|private\.log|workspace\.txt|abc123|test with spaces|short-key|refresh-value|saved-voice-credential|local:credential|encoded\+secret|example-cookie|second-cookie/
      );

      fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'connection' } });
      fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
        target: { value: 'Connection failed: /home/issueperson/project' },
      });
      fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), {
        target: { value: 'Provider unavailable\nPassword: small-secret' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Open GitHub issue' }));
      await waitFor(() => expect(openExternalUrl).toHaveBeenCalledOnce());
      const issue = new URL(openExternalUrl.mock.calls[0][0]);
      expect(issue.origin + issue.pathname).toBe('https://github.com/Audrey-cn/Oria/issues/new');
      expect(issue.searchParams.get('title')).toBe('Connection failed: [redacted]');
      const body = issue.searchParams.get('body');
      expect(body).toContain('Connection & environment');
      expect(body).toContain('Provider unavailable');
      expect(body).toContain('Oria Diagnostic Report');
      expect(body).not.toMatch(/small-secret|LocalPerson|saved-voice-credential/);

      const logRequests = getRecentLogs.mock.calls.length;
      fireEvent.click(screen.getByLabelText('Automatically attach a redacted diagnostic summary'));
      fireEvent.click(screen.getByRole('button', { name: 'Open GitHub issue' }));
      await waitFor(() => expect(openExternalUrl).toHaveBeenCalledTimes(2));
      const withoutDiagnostics = new URL(openExternalUrl.mock.calls[1][0]).searchParams.get('body');
      expect(withoutDiagnostics).toContain('Provider unavailable');
      expect(withoutDiagnostics).not.toMatch(/Oria Diagnostic Report|small-secret/);
      expect(getRecentLogs).toHaveBeenCalledTimes(logRequests);
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('scrolls to and briefly highlights the Voice Dictation switch from a deep link', () => {
    expect(useAppStore.getState().settings.voiceDictationEnabled).toBe(false);
    const scrollIntoView = vi.fn();
    const animate = vi.fn();
    const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    const animation = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    try {
      const { container } = mount('voice-dictation');
      const row = container.querySelector('[data-settings-row-id="voice.dictation"]');
      expect(container.querySelector('[data-settings-pane="detail"]')).not.toBeNull();
      expect(row?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
      expect(scrollIntoView.mock.contexts).toContain(row);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
      expect(animate.mock.contexts).toContain(row);
      expect(animate).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ duration: 450 })
      );
    } finally {
      if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      if (animation) Object.defineProperty(HTMLElement.prototype, 'animate', animation);
      else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
    }
  });
});
