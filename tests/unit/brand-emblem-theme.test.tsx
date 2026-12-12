import { readFileSync } from 'node:fs';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OriaLogo } from '../../src/shared/ui/OriaLogo';
import { OnboardingWizard } from '../../src/Onboarding';
import { AppBootSplashFallback } from '../../src/modules/oria-shell/components/AppBootSplash';
import { OriaCoreInitializationGate } from '../../src/modules/oria-shell/components/OriaCoreInitialization';
import { useAppStore } from '../../src/stores/useAppStore';

const settings = useAppStore.getState().settings;
beforeEach(() => {
  useAppStore.setState({ settings: { ...settings, language: 'zh' } });
  useAppStore.getState().adoptExternalTheme('dark');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAppStore.setState({ settings });
  useAppStore.getState().adoptExternalTheme(settings.theme);
});

describe('brand emblems', () => {
  it('renders a scalable current-color island with an amber horizon', () => {
    const { container } = render(<OriaLogo width={16} />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBeTruthy();
    expect(svg.querySelector('[fill="currentColor"]')).toBeTruthy();
    expect(svg.querySelector('[fill="#d9a94e"]')).toBeTruthy();
    expect(svg.querySelector('circle')).toBeNull();
  });

  it('updates the boot emblem when the resolved app theme changes, including system changes', () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => media);
    const boot = render(<AppBootSplashFallback />);
    const emblem = boot.container.querySelector('.app-boot-splash-logo')!;
    expect(emblem.tagName.toLowerCase()).toBe('svg');
    expect(emblem.querySelector('rect,image')).toBeNull();
    expect(emblem.getAttribute('data-oria-emblem')).toBe('dark');
    act(() => useAppStore.getState().adoptExternalTheme('auto'));
    expect(emblem.getAttribute('data-oria-emblem')).toBe('light');
    media.matches = true;
    act(() => {
      media.dispatchEvent(new Event('change'));
    });
    expect(emblem.getAttribute('data-oria-emblem')).toBe('dark');
    act(() => useAppStore.getState().adoptExternalTheme('light'));
    expect(emblem.getAttribute('data-oria-emblem')).toBe('light');
  });

  it('keeps the initialization recovery window on the same theme as the splash', async () => {
    vi.stubGlobal('electronAPI', {
      oriaCoreInitialization: { status: vi.fn().mockRejectedValue(new Error('offline')) },
    });
    const view = render(<OriaCoreInitializationGate>Workspace</OriaCoreInitializationGate>);
    await screen.findByRole('alert');
    const emblem = view.container.querySelector('header [data-oria-emblem]')!;
    expect(emblem.getAttribute('data-oria-emblem')).toBe('dark');
    // The recovery header has just mounted after an async read. Flush its
    // external-store subscription as well as the theme update.
    await act(async () => useAppStore.getState().adoptExternalTheme('light'));
    expect(view.container.querySelector('header [data-oria-emblem]')).toBe(emblem);
    expect(emblem.getAttribute('data-oria-emblem')).toBe('light');
  });
});

describe('first-run appearance', () => {
  it('paints the current canvas, panel and fields over a transparent macOS window', async () => {
    const { container } = await act(async () =>
      render(
        <>
          <style>{readFileSync('src/styles/obsidian-tokens.css', 'utf8')}</style>
          <style>{readFileSync('src/widgets/onboarding/onboarding.css', 'utf8')}</style>
          <OnboardingWizard mode="live" onClose={vi.fn()} />
          <span
            data-palette
            style={{
              backgroundColor: 'var(--oria-surface-canvas)',
              color: 'var(--oria-surface-floating)',
              borderColor: 'var(--oria-surface-card)',
            }}
          />
        </>
      )
    );
    const overlay = screen.getByRole('dialog');
    const panel = container.querySelector('.onboarding-modal')!;
    const name = screen.getByLabelText('你的称呼（可选）');
    const palette = container.querySelector('[data-palette]')!;
    const checkSurfaces = () => {
      const expected = getComputedStyle(palette);
      const backdrop = getComputedStyle(overlay).backgroundColor;
      expect(backdrop).toMatch(/^rgb\(/);
      expect(backdrop).toBe(expected.backgroundColor);
      expect(getComputedStyle(panel).backgroundColor).toBe(expected.color);
      expect(getComputedStyle(name).backgroundColor).toBe(expected.borderTopColor);
      return backdrop;
    };
    const dark = checkSurfaces();
    fireEvent.click(screen.getByRole('button', { name: '浅色' }));
    expect(checkSurfaces()).not.toBe(dark);
  });

  it('starts on the saved preference, persists explicit changes and keeps form drafts across steps', async () => {
    const setNativeTheme = vi.fn();
    const syncPreferences = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { setNativeTheme, store: { syncPreferences } });
    await act(async () => render(<OnboardingWizard mode="live" onClose={vi.fn()} />));
    const theme = within(screen.getByRole('group', { name: '主题' }));
    expect(theme.getByRole('button', { name: '深色', pressed: true })).toBeTruthy();
    expect(syncPreferences).not.toHaveBeenCalled();
    expect(setNativeTheme).not.toHaveBeenCalled();
    const name = screen.getByLabelText<HTMLInputElement>('你的称呼（可选）');
    fireEvent.change(name, { target: { value: 'Avery' } });
    const light = theme.getByRole('button', { name: '浅色' });
    expect(light.hasAttribute('title')).toBe(false);
    light.focus();
    fireEvent.click(light);
    expect(document.activeElement).toBe(light);
    expect(document.documentElement.dataset.mode).toBe('light');
    expect(useAppStore.getState().settings.theme).toBe('light');
    expect(syncPreferences).toHaveBeenCalledWith({ theme: 'light' }, false);
    expect(setNativeTheme).toHaveBeenCalledWith('light');
    expect(name.value).toBe('Avery');
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
    expect(screen.getByRole('status').textContent).toContain('请填写 API Key');
    expect(screen.getByRole('status').dataset.error).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.getByRole('button', { name: '浅色', pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '跟随系统' }));
    expect(document.documentElement.dataset.mode).toBe('auto');
    expect(setNativeTheme).toHaveBeenLastCalledWith('system');
    expect(syncPreferences).toHaveBeenLastCalledWith({ theme: 'auto' }, false);
    expect(JSON.parse(localStorage.getItem('new-cc-settings')!).theme).toBe('auto');
  });

  it('uses the system preference on first use and restores it on preview dismissal', async () => {
    function Replay() {
      const [open, setOpen] = useState(true);
      return open ? <OnboardingWizard mode="preview" onClose={() => setOpen(false)} /> : null;
    }
    const setNativeTheme = vi.fn();
    const setTitleBarTheme = vi.fn();
    const syncPreferences = vi.fn();
    vi.stubGlobal('electronAPI', { setNativeTheme, setTitleBarTheme, store: { syncPreferences } });
    useAppStore.setState({ settings: { ...settings, language: 'en' } });
    useAppStore.getState().adoptExternalTheme(settings.theme);
    setTitleBarTheme.mockClear();
    const before = localStorage.getItem('new-cc-settings');
    await act(async () => render(<Replay />));
    expect(screen.getByRole('button', { name: 'System', pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(document.documentElement.dataset.mode).toBe('dark');
    expect(screen.getByRole('button', { name: 'Dark', pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(document.documentElement.dataset.mode).toBe('dark');
    expect(setTitleBarTheme).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.documentElement.dataset.mode).toBe('auto');
    expect(useAppStore.getState().settings.theme).toBe('auto');
    expect(localStorage.getItem('new-cc-settings')).toBe(before);
    expect(setNativeTheme).not.toHaveBeenCalled();
    expect(syncPreferences).not.toHaveBeenCalled();
  });

  it('respects a new preference from another window while previewing', async () => {
    const view = await act(async () =>
      render(<OnboardingWizard mode="preview" onClose={vi.fn()} />)
    );
    fireEvent.click(screen.getByRole('button', { name: '浅色' }));
    act(() => useAppStore.getState().adoptExternalTheme('auto'));
    expect(screen.getByRole('button', { name: '跟随系统', pressed: true })).toBeTruthy();
    view.unmount();
    expect(document.documentElement.dataset.mode).toBe('auto');
    expect(useAppStore.getState().settings.theme).toBe('auto');
  });

  it('keeps media changes local while previewing and resumes titlebar updates afterward', async () => {
    const setTitleBarTheme = vi.fn();
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => media);
    vi.stubGlobal('electronAPI', { setTitleBarTheme });
    const view = await act(async () =>
      render(<OnboardingWizard mode="preview" onClose={vi.fn()} />)
    );
    fireEvent.click(screen.getByRole('button', { name: '跟随系统' }));
    expect(document.documentElement.style.colorScheme).toBe('light');
    media.matches = true;
    act(() => {
      media.dispatchEvent(new Event('change'));
    });
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(setTitleBarTheme).not.toHaveBeenCalled();
    view.unmount();
    expect(document.documentElement.dataset.mode).toBe('dark');
    act(() => useAppStore.getState().adoptExternalTheme('auto'));
    setTitleBarTheme.mockClear();
    media.matches = false;
    act(() => {
      media.dispatchEvent(new Event('change'));
    });
    expect(setTitleBarTheme).toHaveBeenCalledOnce();
  });
});
