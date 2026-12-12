import { expect, it, vi } from 'vitest';
import { captureCompanionScreenLookup } from './screen-lookup';

const mocks = vi.hoisted(() => ({
  status: vi.fn(() => 'denied'),
  getSources: vi.fn(),
}));

vi.mock('electron', () => ({
  desktopCapturer: { getSources: mocks.getSources },
  systemPreferences: { getMediaAccessStatus: mocks.status },
}));

vi.mock('../../app/macos-permissions', async (importOriginal) => {
  const module = await importOriginal<typeof import('../../app/macos-permissions')>();
  return {
    ...module,
    ...module.createMacOSPermissionHelpers({
      platform: 'darwin',
      getMediaAccessStatus: mocks.status,
      getSources: mocks.getSources,
      askForMediaAccess: vi.fn(),
      isTrustedAccessibilityClient: vi.fn(),
      isNotificationSupported: vi.fn(),
      openExternal: vi.fn(),
    }),
  };
});

vi.mock('get-windows', () => ({ openWindows: async () => [] }));

it('probes on the first foreground lookup, checks for a later grant, and captures only after authorization', async () => {
  const blocked = { ok: false, needsPermission: true };
  await expect(captureCompanionScreenLookup('darwin', () => false)).resolves.toMatchObject({
    ok: false,
    error: 'capture-failed',
  });
  await expect(captureCompanionScreenLookup('darwin')).resolves.toMatchObject(blocked);
  expect(mocks.getSources).not.toHaveBeenCalled();

  const lookupInForeground = () => captureCompanionScreenLookup('darwin', () => true);
  mocks.getSources.mockRejectedValueOnce(new Error('Screen Recording access denied'));
  await expect(lookupInForeground()).resolves.toMatchObject(blocked);
  expect(mocks.getSources).toHaveBeenCalledOnce();
  expect(mocks.getSources).toHaveBeenLastCalledWith({
    types: ['screen'],
    thumbnailSize: { width: 1, height: 1 },
  });

  await expect(lookupInForeground()).resolves.toMatchObject(blocked);
  expect(mocks.getSources).toHaveBeenCalledOnce();

  mocks.status.mockReturnValue('granted');
  const dataUrl = 'data:image/png;base64,abc';
  mocks.getSources.mockResolvedValueOnce([
    {
      id: 'screen:0:0',
      name: 'Display',
      thumbnail: { isEmpty: () => false, toDataURL: () => dataUrl },
    },
  ]);
  await expect(lookupInForeground()).resolves.toMatchObject({
    ok: false,
    sources: [{ id: 'screen:0:0', title: '整屏 · 显示器 1' }],
  });
  expect(mocks.getSources).toHaveBeenLastCalledWith({
    types: ['window', 'screen'],
    thumbnailSize: { width: 1280, height: 800 },
  });
});

it('revalidates the chosen display identity after reordering, and never attaches a replacement display', async () => {
  const monitor = (id: string, display_id: string, name: string) => ({
    id,
    display_id,
    name,
    thumbnail: {
      isEmpty: () => false,
      toDataURL: vi.fn(() => 'data:image/png;base64,' + display_id),
    },
  });
  const first = monitor('screen:0:0', '41', 'Left');
  const second = monitor('screen:1:0', '82', 'Right');
  mocks.getSources.mockResolvedValueOnce([second, first]);
  const choices = await captureCompanionScreenLookup('win32', () => true, { choose: true });
  if (!('sources' in choices)) throw new Error('No source selector');
  const source = choices.sources[0];
  expect(source).toEqual({ id: second.id, displayId: '82', title: '整屏 · 显示器 82 · Right' });
  expect(first.thumbnail.toDataURL).not.toHaveBeenCalled();
  expect(second.thumbnail.toDataURL).not.toHaveBeenCalled();
  mocks.getSources.mockResolvedValueOnce([first, second]);
  await expect(
    captureCompanionScreenLookup('win32', () => true, { source })
  ).resolves.toMatchObject({
    ok: true,
    sourceId: second.id,
    dataUrl: 'data:image/png;base64,82',
  });
  const remapped = monitor(second.id, '92', second.name);
  mocks.getSources.mockResolvedValueOnce([first, remapped]);
  await expect(
    captureCompanionScreenLookup('win32', () => true, { source })
  ).resolves.toMatchObject({
    ok: false,
    unavailable: true,
    sources: expect.any(Array),
  });
  expect(remapped.thumbnail.toDataURL).not.toHaveBeenCalled();
  expect(first.thumbnail.toDataURL).not.toHaveBeenCalled();
});

it('returns an updated source list when a chosen window disappears and rejects a lost foreground', async () => {
  const thumbnail = { isEmpty: () => false, toDataURL: vi.fn() };
  mocks.getSources.mockResolvedValue([{ id: 'window:88:0', name: 'Other', thumbnail }]);
  const source = { id: 'window:42:0', title: 'Closed' };
  await expect(captureCompanionScreenLookup('linux', () => true, { source })).resolves.toEqual({
    ok: false,
    unavailable: true,
    sources: [{ id: 'window:88:0', title: 'Other' }],
  });
  const focused = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  await expect(captureCompanionScreenLookup('linux', focused, { source })).resolves.toEqual({
    ok: false,
    error: 'capture-failed',
  });
  expect(thumbnail.toDataURL).not.toHaveBeenCalled();
});

it('shows the native display name and number instead of the internal display identifier', async () => {
  const thumbnail = { isEmpty: () => false, toDataURL: vi.fn() };
  mocks.getSources.mockResolvedValueOnce([
    { id: 'screen:0:0', display_id: '923887', name: 'Screen 2', thumbnail },
    { id: 'screen:1:0', display_id: '778291', name: 'Screen 1', thumbnail },
  ]);
  const displays = [
    { id: 778291, label: 'Laptop' },
    { id: 923887, label: 'Studio' },
  ];
  await expect(
    captureCompanionScreenLookup('win32', () => true, { choose: true }, displays)
  ).resolves.toMatchObject({
    ok: false,
    sources: [
      { displayId: '923887', title: '整屏 · 显示器 2 · Studio' },
      { displayId: '778291', title: '整屏 · 显示器 1 · Laptop' },
    ],
  });
  expect(thumbnail.toDataURL).not.toHaveBeenCalled();
});
