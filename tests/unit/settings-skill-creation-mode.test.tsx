import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import type { AppSettings } from '../../src/types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Settings skill creation mode', () => {
  it.each([
    ['en', 'Smart skill creation', 'repeated 3+ times', 'default automatic mode'],
    ['zh', '智能技能创建', '重复 ≥ 3 次', '提案卡'],
  ] as const)(
    'changes the selected mode with localized guidance in %s',
    (language, title, threshold, guidance) => {
      const updates = vi.fn();
      function Harness() {
        const [settings, setSettings] = useState({
          language,
          theme: 'auto',
          skillCreationMode: 'auto',
          allowedOrigins: [],
        } as unknown as AppSettings);
        return (
          <SettingsPanel
            isOpen
            inline
            settings={settings}
            onClose={() => {}}
            onUpdate={(patch) => {
              updates(patch);
              setSettings((current) => ({ ...current, ...patch }));
            }}
            renderCapabilitySection={() => <p>Installed skills</p>}
          />
        );
      }
      const { container } = render(<Harness />);
      fireEvent.click(container.querySelector('[data-settings-nav-item="skills-plugins"]')!);
      expect(container.querySelector('[data-settings-view="skills-plugins"]')).not.toBeNull();
      expect(screen.getByText('Installed skills')).toBeTruthy();

      fireEvent.change(screen.getByRole('searchbox'), { target: { value: title } });
      const result = container.querySelector(
        '[data-settings-search-result="capabilities.skill-creation"]'
      );
      expect(result).not.toBeNull();
      fireEvent.click(result!);
      const detail = screen.getByRole('main');
      expect(detail.querySelector('[data-settings-view="general"]')).not.toBeNull();
      const preferences = within(detail);
      const toggle = preferences.getByRole('switch', { name: title });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      fireEvent.click(toggle);
      expect(updates).toHaveBeenLastCalledWith({ skillCreationMode: 'curated' });
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      expect(preferences.getByText((text) => text.includes(threshold))).toBeTruthy();
      expect(preferences.getByText((text) => text.includes(guidance))).toBeTruthy();
      fireEvent.click(toggle);
      expect(updates).toHaveBeenLastCalledWith({ skillCreationMode: 'auto' });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
    }
  );
});
