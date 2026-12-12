import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { syncWindowBackgroundColors } from '@electron/modules/window-chrome/ipc';

const electron = vi.hoisted(() => ({
  BrowserWindow: { getAllWindows: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
}));

vi.mock('electron', () => electron);

const components = [
  'oria-shell/components/NewTabPage.tsx',
  'oria-shell/components/OriaCoreBrowserTab.tsx',
  'oria-shell/components/AnnotationOverlay.tsx',
  'bot-shell/components/BotWorkspacePiP.tsx',
];

function readComponent(path: string): string {
  return readFileSync(`src/modules/${path}`, 'utf8');
}

describe('Wave L5 theme surfaces', () => {
  it.each(components)('%s uses defined surface utilities', (component) => {
    const undefinedUtilities = readComponent(component).match(/\bbg-surface-(?:1|panel|button)\b/g);
    expect(undefinedUtilities ?? []).toEqual([]);
  });

  it('uses the accent foreground on the Proceed button', () => {
    const source = readComponent('oria-shell/components/PlanTabPanel.tsx');
    const proceedButton = source
      .match(/<button\b[\s\S]*?<\/button>/g)
      ?.find((button) => button.includes('handleProceed()'));
    expect(proceedButton).toContain('prioritizeChanges ? secondaryAction : primaryAction');
    const classes = source.match(/const primaryAction = '([^']+)'/)?.[1].split(/\s+/);

    expect(classes).toContain('bg-accent');
    expect(classes).toContain('text-accent-fg');
    expect(classes).not.toContain('text-white');
  });

  it('preserves transparent and vibrancy backgrounds through dark and light sync', () => {
    // Electron reports the RGB portion of transparent black for both window types.
    const overlay = fakeWindow('#000000');
    const vibrancy = fakeWindow('#000000');
    const opaque = fakeWindow('#ffffff');
    electron.BrowserWindow.getAllWindows.mockReturnValue([overlay, vibrancy, opaque]);

    try {
      electron.nativeTheme.shouldUseDarkColors = true;
      syncWindowBackgroundColors();
      expect(opaque.getBackgroundColor()).toBe('#181818');
      expect(overlay.getBackgroundColor()).toBe('#000000');
      expect(vibrancy.getBackgroundColor()).toBe('#000000');

      electron.nativeTheme.shouldUseDarkColors = false;
      syncWindowBackgroundColors();
      expect(opaque.getBackgroundColor()).toBe('#ffffff');
      expect(overlay.setBackgroundColor).not.toHaveBeenCalled();
      expect(vibrancy.setBackgroundColor).not.toHaveBeenCalled();
    } finally {
      electron.nativeTheme.shouldUseDarkColors = false;
      electron.BrowserWindow.getAllWindows.mockReset();
    }
  });
});

function fakeWindow(background: string) {
  return {
    isDestroyed: () => false,
    getBackgroundColor: () => background,
    setBackgroundColor: vi.fn((color: string) => {
      background = color;
    }),
  };
}
