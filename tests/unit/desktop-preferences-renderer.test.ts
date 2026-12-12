import { afterEach, expect, it, vi } from 'vitest';
import { createStoreApi } from '../../electron/preload-api/store';
import type { DesktopPreferences } from '../../electron/shared/desktop-preferences';
import { connectDesktopPreferences, useAppStore } from '../../src/stores/useAppStore';

const initial = useAppStore.getState().settings;
const original = window.electronAPI;
afterEach(() => {
  window.electronAPI = original;
  useAppStore.setState({ settings: initial });
  localStorage.clear();
});

it('migrates only safe local preferences and adopts IPC changes without echoing them back', async () => {
  let listener!: (event: unknown, patch: DesktopPreferences) => void;
  let seed!: (result: unknown) => void;
  const invoke = vi.fn(
    () =>
      new Promise((resolve) => {
        seed = resolve;
      })
  );
  const removeListener = vi.fn();
  const api = createStoreApi({
    invoke,
    on: (_channel: string, callback: typeof listener) => {
      listener = callback;
    },
    removeListener,
  } as never);
  window.electronAPI = { store: api } as unknown as typeof window.electronAPI;
  useAppStore.setState({
    settings: { ...initial, voiceTranscriptionApiKey: 'secret', language: 'zh' },
  });
  const connected = connectDesktopPreferences();
  expect(invoke).toHaveBeenCalledWith(
    'store:settings:sync',
    expect.objectContaining({ language: 'zh' }),
    true
  );
  expect(JSON.stringify(invoke.mock.calls)).not.toContain('secret');
  listener(
    {},
    {
      fontSize: 17,
      // A real broadcast never pairs quit_with_window with close-to-companion.
      windowCloseBehavior: 'quit_with_window',
      closeToCompanion: false,
      appearanceAccentPreset: 'ocean',
      brandTheme: 'atelier',
    }
  );
  seed({
    ok: true,
    settings: {
      fontSize: 12,
      windowCloseBehavior: 'keep_daemon',
      language: 'en',
      brandTheme: 'obsidian',
    },
  });
  const disconnect = await connected;
  expect(useAppStore.getState().settings).toMatchObject({
    fontSize: 17,
    windowCloseBehavior: 'quit_with_window',
    language: 'en',
  });
  expect(document.documentElement.style.getPropertyValue('--oria-editor-font-size')).toBe('17px');
  expect(document.documentElement.dataset.accentPreset).toBe('ocean');
  expect(document.documentElement.dataset.brandTheme).toBe('atelier');
  expect(invoke).toHaveBeenCalledTimes(1);
  useAppStore.getState().updateSettings({
    showLineNumbers: false,
    voiceTranscriptionApiKey: 'new-secret',
    brandTheme: 'lunar',
  });
  expect(invoke).toHaveBeenLastCalledWith(
    'store:settings:sync',
    { showLineNumbers: false, brandTheme: 'lunar' },
    false
  );
  expect(document.documentElement.dataset.brandTheme).toBe('lunar');
  expect(JSON.parse(localStorage.getItem('new-cc-settings') ?? '{}').brandTheme).toBe('lunar');
  disconnect();
  expect(removeListener).toHaveBeenCalledWith('store:settings:changed', listener);
});
