import { describe, expect, it } from 'vitest';
import {
  LEGACY_AVATAR_ALIAS,
  SYSTEM_AVATAR_PRESETS,
  getAvatarDisplaySrc,
  normalizeLocalAvatar,
} from '../../src/shared/constants/localAvatars';

describe('SYSTEM_AVATAR_PRESETS (wave 13)', () => {
  it('ships 26 curated presets across three categories', () => {
    expect(SYSTEM_AVATAR_PRESETS).toHaveLength(26);
    const count = (category: string) =>
      SYSTEM_AVATAR_PRESETS.filter((preset) => preset.category === category).length;
    expect([count('portrait'), count('fauna'), count('abstract')]).toEqual([8, 10, 8]);
  });

  it('keeps all 8 original obsidian avatars with their ids', () => {
    const ids = SYSTEM_AVATAR_PRESETS.map((preset) => preset.id);
    for (const id of [
      'obsidian-prism',
      'obsidian-topo',
      'obsidian-pearl',
      'obsidian-monolith',
      'obsidian-wave',
      'obsidian-eclipse',
      'obsidian-botanical',
      'obsidian-rings',
    ]) {
      expect(ids).toContain(id);
    }
  });

  it('gives every preset a bundled image and bilingual label (no data-URI clipart)', () => {
    for (const preset of SYSTEM_AVATAR_PRESETS) {
      expect(preset.src, preset.id).toBeTruthy();
      expect(preset.src, preset.id).not.toMatch(/^data:image\/svg/);
      expect(preset.label).toBeTruthy();
      expect(preset.labelZh).toBeTruthy();
    }
  });

  it('remaps every retired editorial id to a curated preset', () => {
    for (const [legacy, target] of Object.entries(LEGACY_AVATAR_ALIAS)) {
      expect(
        SYSTEM_AVATAR_PRESETS.some((preset) => preset.id === target),
        legacy
      ).toBe(true);
      expect(normalizeLocalAvatar(legacy)).toEqual({ source: 'system', systemId: target });
      expect(normalizeLocalAvatar({ source: 'system', systemId: legacy })).toEqual({
        source: 'system',
        systemId: target,
      });
      expect(getAvatarDisplaySrc({ source: 'system', systemId: legacy })).toBeTruthy();
    }
  });
});
