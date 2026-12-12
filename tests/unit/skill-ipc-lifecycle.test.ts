import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  setEnabled: vi.fn((slug: string, enabled: boolean) => ({ slug, enabled })),
  update: vi.fn(async (slug: string) => ({ ok: true, skill: { slug }, filesInstalled: 1 })),
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/newcc-skill-ipc-test' },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    },
  },
}));

vi.mock('@electron/modules/plugins', () => ({
  pluginRegistryService: { getEnabledSkillSources: async () => [] },
}));

vi.mock('@electron/modules/skill-marketplace', () => ({
  skillMarketplaceService: {
    listInstalled: () => [],
    setEnabled: mocks.setEnabled,
    update: mocks.update,
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: vi.fn(() => ({ type: 'main' })),
  },
}));

const mainWindowEvent = { sender: { id: 1, isDestroyed: () => false } };

describe('Skill lifecycle IPC', () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.setEnabled.mockClear();
    mocks.update.mockClear();
  });

  it('registers enablement and explicit update handlers', async () => {
    const { registerSkillHandlers } = await import('@electron/ipc/handlers/skillHandlers');
    registerSkillHandlers();

    await expect(
      mocks.handlers.get('skill:set-enabled')?.(mainWindowEvent, 'weather', false)
    ).resolves.toEqual({
      slug: 'weather',
      enabled: false,
    });
    await expect(
      mocks.handlers.get('skill:update')?.(mainWindowEvent, 'weather')
    ).resolves.toMatchObject({
      ok: true,
      skill: { slug: 'weather' },
    });
    expect(mocks.setEnabled).toHaveBeenCalledWith('weather', false);
    expect(mocks.update).toHaveBeenCalledWith('weather');
  });

  it('rejects a non-boolean enablement payload before it reaches persistence', async () => {
    const { registerSkillHandlers } = await import('@electron/ipc/handlers/skillHandlers');
    registerSkillHandlers();

    await expect(
      mocks.handlers.get('skill:set-enabled')?.(mainWindowEvent, 'weather', 'false')
    ).rejects.toThrow('boolean');
    expect(mocks.setEnabled).not.toHaveBeenCalled();
  });
});
