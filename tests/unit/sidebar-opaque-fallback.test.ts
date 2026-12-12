import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Design System v2.0 macOS hybrid translucency contract:
 * Under html.is-mac the Electron main window uses native `under-window` vibrancy
 * with a transparent backing (`#00000000`), while CSS paints a translucent sidebar
 * (`--oria-surface-sidebar`) and a high-contrast grounded canvas (`--oria-surface-canvas`).
 * The F14 window-opacity slider stays wired.
 */
describe('macOS hybrid vibrancy & unified surface tokens (v2.0)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
  const tokens = readFileSync(resolve(process.cwd(), 'src/styles/obsidian-tokens.css'), 'utf8');
  const mainWindow = readFileSync(resolve(process.cwd(), 'electron/app/main-window.ts'), 'utf8');
  const sidebar = readFileSync(
    resolve(process.cwd(), 'src/widgets/codex-shell/ui/CodexSidebar.tsx'),
    'utf8'
  );

  it('imports shared obsidian-tokens and binds macOS hybrid surfaces', () => {
    expect(css).toContain('./styles/obsidian-tokens.css');
    const macSurfaces = tokens.match(/html\.is-mac\s*\{([^}]+)\}/)?.[1];
    expect(macSurfaces).toContain('--oria-mac-sidebar-opacity: 96%;');
    expect(macSurfaces?.replace(/\s+/g, ' ')).toContain(
      '--oria-surface-sidebar: color-mix( in srgb, var(--oria-brand-sidebar) var(--oria-mac-sidebar-opacity), transparent );'
    );
    expect(macSurfaces).toContain(
      '--oria-surface-inspector: color-mix(in srgb, var(--oria-brand-sidebar) 98%, transparent);'
    );
    expect(macSurfaces).not.toContain('--oria-surface-canvas:');
    expect(sidebar).toContain('data-shell-sidebar');
  });

  it('isolates and contains the opaque scrolling main surface', () => {
    const frame = readFileSync(
      resolve(process.cwd(), 'src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx'),
      'utf8'
    );
    const mainSurface = frame.slice(
      frame.indexOf('data-shell-main-surface'),
      frame.indexOf('{mainSurface}')
    );
    expect(mainSurface).toContain('isolate bg-[var(--oria-surface-canvas)]');
    expect(mainSurface).toContain("contain: 'paint'");
  });

  it('runs the macOS main window with under-window vibrancy and transparent backing', () => {
    expect(mainWindow).toContain("vibrancy: 'under-window'");
    expect(mainWindow).toContain("visualEffectState: 'active'");
    expect(mainWindow).toContain("backgroundColor: '#00000000'");
  });

  it('keeps the F14 window opacity slider behavior unchanged', () => {
    expect(mainWindow).toContain('opacity: currentWindowOpacity()');
    expect(mainWindow).toContain('import { currentWindowOpacity }');
  });
});
