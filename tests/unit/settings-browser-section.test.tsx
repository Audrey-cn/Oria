import { fireEvent, render as renderUI, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BrowserSettingsSection } from '../../src/widgets/settings-shell/ui/BrowserSettingsSection';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import type { AppSettings } from '../../src/types';

const baseSettings = {
  theme: 'auto',
  language: 'zh',
  urlApprovalMode: 'always-ask',
} as unknown as AppSettings;

function render(props: Partial<Parameters<typeof BrowserSettingsSection>[0]> = {}) {
  return renderToStaticMarkup(
    <BrowserSettingsSection
      settings={{ ...baseSettings, ...props.settings }}
      t={{ ...i18n.en, ...i18n.zh }}

      onActionError={vi.fn()}
    />
  );
}

describe('Codex-aligned browser settings page', () => {
  it('omits inactive approval and browser priority controls', () => {
    const html = render();
    expect(html).toContain('data-settings-view="browser"');
    expect(html).not.toContain('审批');
    expect(html).not.toContain('始终询问');
    expect(html).not.toContain('为新网站询问');
    expect(html).not.toContain('始终允许');
    expect(html).not.toContain('选择 Oria 在打开网站前是否请求批准。');
    expect(html).not.toContain('浏览器执行优先级');
  });

  it('reads and writes the main-process Playwright download preference', async () => {
    const getPlaywrightAutoDownload = vi.fn(async () => true);
    const setPlaywrightAutoDownload = vi.fn(async (enabled: boolean) => enabled);
    const onActionError = vi.fn();
    vi.stubGlobal('electronAPI', {
      browser: { getPlaywrightAutoDownload, setPlaywrightAutoDownload },
    });
    try {
      const view = renderUI(
        <BrowserSettingsSection
          settings={{ ...baseSettings, language: 'en' }}
          t={i18n.en}

          onActionError={onActionError}
        />
      );
      const toggle = screen.getByRole('switch', { name: /allow auto-download/i });
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
      fireEvent.click(toggle);
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
      expect(setPlaywrightAutoDownload).toHaveBeenLastCalledWith(false);
      setPlaywrightAutoDownload.mockRejectedValueOnce(new Error('Save failed'));
      fireEvent.click(toggle);
      await waitFor(() => expect(onActionError).toHaveBeenCalledTimes(1));
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      view.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('gates clear-browsing-data on the real maintenance bridge and uses Codex copy', () => {
    expect(render()).not.toContain('data-browser-clear-data');
    vi.stubGlobal('window', {
      electronAPI: { settingsMaintenance: { clearCache: vi.fn() } },
    });
    const html = render();
    expect(html).toContain('data-browser-clear-data');
    expect(html).toContain('清除所有浏览数据');
    expect(html).toContain('删除缓存的图片和文件');
    vi.unstubAllGlobals();
  });
});
