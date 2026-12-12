import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const overlaySource = readFileSync(
  'src/modules/chat-shell/components/ChatShellOverlays.tsx',
  'utf8'
);
const visualSpecSource = readFileSync('tests/screenshots/visual.spec.ts', 'utf8');
const headerSource = readFileSync('src/widgets/codex-shell/ui/CodexHeader.tsx', 'utf8');
const focusTrapSource = readFileSync('src/shared/hooks/useFocusTrap.ts', 'utf8');

describe('Settings overlay accessibility contract', () => {
  it('exposes modal semantics and connects the existing focus trap', () => {
    expect(overlaySource).toContain("import { useFocusTrap } from '../../../shared/hooks';");
    expect(overlaySource).toContain(
      'const settingsFocusTrapRef = useFocusTrap<HTMLDivElement>(isOpen);'
    );
    expect(overlaySource).toMatch(
      /<(?:motion\.)?div\b[^>]*\sref=\{settingsFocusTrapRef\}\s+data-settings-overlay\s+role="dialog"\s+aria-modal="true"\s+aria-label=\{[^}]+\}/
    );
    expect(overlaySource).toContain('tabIndex={0}');
  });

  it('waits for the resolved Settings page and active Appearance section in visual tests', () => {
    expect(visualSpecSource).toContain(
      `locator('[data-settings-shell][data-settings-layout="page"]'`
    );
    expect(visualSpecSource).toContain('data-settings-tab="appearance"');
    expect(visualSpecSource).toContain("toHaveAttribute('aria-current', 'page')");
    expect(visualSpecSource.match(/await openSettingsForSnapshot\(page\)/g)).toHaveLength(2);
    expect(visualSpecSource).not.toContain("waitForSelector('[data-settings-overlay]'");
    expect(visualSpecSource).not.toContain('waitForSelector(\'[role="dialog"]\'');
  });

  it('waits for the stable application sidebar contract', () => {
    expect(visualSpecSource).toContain("waitForSelector('[data-shell-sidebar-row]'");
    expect(visualSpecSource).not.toContain("waitForSelector('nav'");
    expect(visualSpecSource).toContain("locator('[data-shell-toggle-sidebar]')");
    expect(visualSpecSource).toContain("toHaveAttribute('data-shell-sidebar-open', 'true')");
  });

  it('opens the agent mode menu through its stable trigger contract', () => {
    expect(visualSpecSource).toContain("locator('[data-agent-mode-trigger]')");
    expect(visualSpecSource).toContain("toHaveAttribute('aria-expanded', 'true')");
    expect(visualSpecSource).toContain("locator('[data-agent-mode-option]')");
    expect(visualSpecSource).toContain('page.mouse.move(0, 0)');
  });

  it('opens each right-workspace snapshot through stable state contracts', () => {
    expect(visualSpecSource).toContain('async function openRightWorkspaceView');
    expect(visualSpecSource).toContain("locator('[data-shell-toggle-right-panel]')");
    expect(visualSpecSource).toContain('[data-workspace-placement="right"]');
    expect(visualSpecSource).toContain('data-codex-shell-tab');
    expect(visualSpecSource).not.toContain('getByTitle(/terminal/i)');
  });

  it('freezes wall-clock output before visual capture', () => {
    expect(visualSpecSource).toContain('page.clock.setFixedTime');
  });

  it('uses the page screenshot API for viewport-level baselines', () => {
    expect(visualSpecSource).not.toContain("expect(page.locator('body')).toHaveScreenshot");
  });

  it('captures the composer as a focused input-area baseline', () => {
    expect(visualSpecSource).toContain("locator('[data-composer-shell]')");
    expect(visualSpecSource).toContain("toHaveScreenshot('input-area.png')");
  });

  it('isolates the nondeterministic header glyphs in the sidebar snapshot', () => {
    expect(headerSource).toContain('data-shell-header-title');
    expect(visualSpecSource).toContain("locator('[data-shell-header-title]')");
    expect(visualSpecSource).toContain("style.visibility = 'hidden'");
    expect(visualSpecSource).not.toContain('maxDiffPixels');
  });

  it('restores the previously focused element when the overlay closes', () => {
    expect(focusTrapSource).toContain('const previouslyFocusedElement = document.activeElement');
    expect(focusTrapSource).toContain('previouslyFocusedElement?.focus()');
  });
});
