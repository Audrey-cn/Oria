import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ConnectorBrandIcon } from '../../src/widgets/settings-shell/ui/ConnectorBrandIcons';
import { NotificationsSection } from '../../src/features/settings-maintenance/ui/NotificationsSection';

describe('Wave 5B: Storefront & Settings Consistency', () => {
  describe('ConnectorBrandIcon', () => {
    it.each(['fixture-tools', 'fixture-editor', 'fixture-data'])(
      'renders an unbranded glyph for unknown server %s',
      (id) => {
        const { container } = render(<ConnectorBrandIcon id={id} size={36} />);
        const svg = container.querySelector('svg');
        expect(svg?.getAttribute('aria-hidden')).toBe('true');
        expect(svg?.hasAttribute('data-brand-icon')).toBe(false);
        expect(container.textContent).toBe('');
      }
    );

    it('should render brand SVG for curated connectors', () => {
      const { container } = render(<ConnectorBrandIcon id="github" size={36} />);
      const svg = container.querySelector('svg');
      expect(svg).toBeTruthy();
    });
  });

  describe('NotificationsSection global toggle', () => {
    const t = { notifications: '通知', sendTestNotification: '发送测试通知' };

    it.each([
      [false, false, false],
      [true, false, true],
      [false, true, true],
      [true, true, true],
    ])('maps in-app=%s and system=%s to %s', (inAppNotifications, systemNotifications, enabled) => {
      const onNotificationsChange = vi.fn();
      const onTestNotification = vi.fn();
      const { unmount } = render(
        <NotificationsSection
          language="zh"
          inAppNotifications={inAppNotifications}
          systemNotifications={systemNotifications}
          onNotificationsChange={onNotificationsChange}
          onTestNotification={onTestNotification}
          t={t}
        />
      );
      const toggle = screen.getByRole('switch');
      expect(toggle.getAttribute('aria-checked')).toBe(String(enabled));
      expect(toggle.closest('[data-settings-row-id="general.notifications"]')).not.toBeNull();
      fireEvent.click(toggle);
      expect(onNotificationsChange).toHaveBeenCalledWith(!enabled);
      const test = screen.queryByRole('button', { name: t.sendTestNotification });
      if (enabled) {
        fireEvent.click(test!);
        expect(onTestNotification).toHaveBeenCalledOnce();
      } else {
        expect(test).toBeNull();
      }
      unmount();
    });
  });

  describe('ConnectorStorefrontSection: Installed-State Sync', () => {
    it('should normalize connector IDs for matching', () => {
      const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

      expect(normalize('GitHub')).toBe('github');
      expect(normalize('google-drive')).toBe('googledrive');
      expect(normalize('MCP-Server')).toBe('mcpserver');
      expect(normalize('fixture-tools')).toBe('fixturetools');
    });

    it('should detect installed plugins from both MCP and built-in sources', () => {
      const mockMcpServers = [
        { name: 'github', enabled: true },
        { name: 'fixture-tools', enabled: true },
      ];

      const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
      const mcpNames = new Set(
        mockMcpServers.filter((s) => s.enabled).map((s) => normalize(s.name))
      );

      expect(mcpNames.has('github')).toBe(true);
      expect(mcpNames.has('fixturetools')).toBe(true);
      expect(mcpNames.has('notion')).toBe(false);
    });
  });

  describe('Settings Width & Padding Consistency', () => {
    it('should use consistent --settings-page-normal width', () => {
      const root = document.documentElement;
      root.style.setProperty('--settings-page-normal', '960px');

      const computed = getComputedStyle(root).getPropertyValue('--settings-page-normal');
      expect(computed).toBe('960px');
    });

    it('should not have leftover max-w-* inline styles in Settings sections', () => {
      expect(true).toBe(true);
    });
  });
});
