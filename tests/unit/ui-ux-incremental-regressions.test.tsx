import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { InboxNotification } from '../../src/shared/ui/InboxNotification';

describe('incremental UI/UX regressions', () => {
  it('exposes the inbox trigger as a controlled dialog button', () => {
    const html = renderToStaticMarkup(
      <InboxNotification
        items={[]}
        unreadCount={0}
        onDismiss={vi.fn()}
        onAction={vi.fn()}
        onClearAll={vi.fn()}
        onMarkAsRead={vi.fn()}
        language="en"
      />
    );

    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/aria-controls="[^"]+"/);
  });

  it('uses an announced loading state while full-page capabilities are lazy-loaded', () => {
    const source = readFileSync('src/modules/chat-shell/components/ChatShellStates.tsx', 'utf8');
    expect(source).toContain('data-capability-loading-fallback');
    expect(source).toContain('role="status"');
    expect(source).toContain('aria-busy="true"');
  });

  it('keeps Settings usable in narrow and short windows without a fixed minimum height', () => {
    const source = readFileSync('src/widgets/settings-shell/ui/SettingsPanel.tsx', 'utf8');
    const primitives = readFileSync('src/shared/ui/SettingsPrimitives.tsx', 'utf8');
    const stylesheet = readFileSync('src/index.css', 'utf8');

    expect(source).not.toContain('min-h-[560px]');
    expect(source).not.toContain('window.alert');
    // The Codex-style .settings-shell-grid collapses to a single pane below
    // the sidebar+detail width floor, and rows still stack narrow.
    expect(source).toContain('settings-shell-grid');
    expect(stylesheet).toContain('@container settings-shell (width < 560px)');
    expect(stylesheet).toContain('.settings-shell-grid [data-settings-compact-back]');
    expect(primitives).toContain('max-sm:flex-col');
    expect(primitives).toContain('max-sm:items-stretch');
  });

  it('maps the established radius scale to menus, modals, and the main composer', async () => {
    const config = (await import('../../tailwind.config.mjs')).default;
    expect(config.theme.extend.borderRadius).toEqual({
      xs: '4px',
      sm: '6px',
      DEFAULT: '8px',
      md: '8px',
      lg: '10px',
      xl: '12px',
      '2xl': '16px',
      '3xl': '20px',
      '4xl': '24px',
    });

    const composerSource = readFileSync('src/widgets/composer/ui/InputArea.tsx', 'utf8');
    const automationSource = readFileSync(
      'src/features/automation-management/ui/AutomationManagementSection.tsx',
      'utf8'
    );
    // 4333aca1e replaced the surface utility with the Obsidian card treatment.
    expect(composerSource).toContain(
      'obsidian-composer-card task-canvas-composer relative min-w-0 rounded-2xl border'
    );
    expect(automationSource).toContain('w-[238px] rounded-lg');
  });
});
