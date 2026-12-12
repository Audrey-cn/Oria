import { describe, expect, it, vi } from 'vitest';
import { createSkillApi } from '@electron/preload-api/skill';

describe('Skill preload lifecycle contract', () => {
  it('routes enablement and explicit updates through dedicated IPC channels', async () => {
    const invoke = vi.fn(async () => ({ ok: true }));
    const api = createSkillApi({ invoke } as never);

    await api.setEnabled('weather', false);
    await api.update('weather');

    expect(invoke).toHaveBeenNthCalledWith(1, 'skill:set-enabled', 'weather', false);
    expect(invoke).toHaveBeenNthCalledWith(2, 'skill:update', 'weather');
  });
});
