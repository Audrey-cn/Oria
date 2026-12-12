import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});

describe('profile avatar settings persistence', () => {
  it.each([
    { source: 'system', systemId: 'system-dandelion' },
    { source: 'monogram', paletteId: 'missing' },
    { source: 'upload', uploadData: null },
  ])(
    'normalizes a legacy or malformed avatar without discarding the rest of the profile: %j',
    async (userAvatar) => {
      localStorage.setItem(
        'new-cc-settings',
        JSON.stringify({
          userName: 'Avery Cole',
          theme: 'dark',
          language: 'zh',
          runMode: 'standard',
          userAvatar,
        })
      );
      const { useAppStore } = await import('../../src/stores/useAppStore');
      const settings = useAppStore.getState().settings;
      expect(settings.userName).toBe('Avery Cole');
      expect(settings.theme).toBe('dark');
      expect(settings.language).toBe('zh');
      expect(settings.runMode).toBe('standard');
      expect(settings.userAvatar).toEqual(
        userAvatar.source === 'monogram'
          ? { source: 'monogram', paletteId: 'slate-teal' }
          : { source: 'system', systemId: 'fauna-cat' }
      );
    }
  );

  it('writes normalized monograms and preserves custom images on a fresh store load', async () => {
    const { useAppStore } = await import('../../src/stores/useAppStore');
    useAppStore.getState().updateSettings({
      userAvatar: { source: 'monogram', paletteId: 'moss-sage', initials: 'a c' },
    });
    expect(JSON.parse(localStorage.getItem('new-cc-settings')!).userAvatar).toEqual({
      source: 'monogram',
      paletteId: 'moss-sage',
      initials: 'AC',
    });
    const image = { source: 'upload' as const, uploadData: 'data:image/webp;base64,aGVsbG8=' };
    useAppStore.getState().updateSettings({ userAvatar: image });
    vi.resetModules();
    const reloaded = await import('../../src/stores/useAppStore');
    expect(reloaded.useAppStore.getState().settings.userAvatar).toEqual(image);
  });
});
