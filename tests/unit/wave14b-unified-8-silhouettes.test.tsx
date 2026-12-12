import { describe, expect, it } from 'vitest';
import {
  defaultObjectCompanion,
  getBotAppearance,
} from '../../src/modules/bot-shell/model/botAppearance';
import { botAppearanceStorageKey } from '../../src/shared/lib/botAppearanceStorage';
import { objectCompanions } from '../../src/modules/bot-shell/model/objectCompanions';

const retiredPersonas = [
  'luma',
  'visor',
  'kitsune',
  'prism',
  'cloud',
  'saturn',
  'spark',
  'cube',
  'minimal',
  'mascot',
  'ink',
  'ambient',
  'companion',
  'waves',
  'circuit',
  'nova',
  'kinetix',
  'pulse',
  'aura',
];
const retiredShapes = [
  'orb',
  'prism',
  'star',
  'nebula',
  'ring',
  'droplet',
  'cube',
  'halo',
  'astral',
  'iris',
  'helix',
  'companion',
];

describe('Existing saved avatars', () => {
  it.each([
    ...retiredPersonas.map((persona) => ({ persona })),
    ...retiredShapes.map((shape) => ({ shape })),
  ])('resolves %o to the chief boat and assigned teammate object across reads', (legacy) => {
    const entry = { ...legacy, displayName: 'Keep me', paletteName: 'emerald-teal' };
    const stored = JSON.stringify({ default: entry, 'profile:writer': entry });
    localStorage.setItem(botAppearanceStorageKey, stored);
    for (const slug of [null, 'writer']) {
      const expected = slug === null ? 'paper-boat' : defaultObjectCompanion(slug);
      expect(getBotAppearance(slug)).toMatchObject({
        persona: expected,
        displayName: 'Keep me',
        palette: { name: 'emerald-teal' },
        hasCustomIdentity: false,
      });
      expect(getBotAppearance(slug).persona).toBe(expected);
    }
    expect(localStorage.getItem(botAppearanceStorageKey)).toBe(stored);
  });

  it.each(objectCompanions)(
    'preserves the explicit $id choice even when stored with an old shape',
    ({ id }) => {
      localStorage.setItem(
        botAppearanceStorageKey,
        JSON.stringify({
          default: { persona: id, shape: 'orb', previousIdentity: { persona: 'prism' } },
        })
      );
      expect(getBotAppearance(null)).toMatchObject({
        persona: id,
        hasCustomIdentity: true,
        previousIdentity: undefined,
      });
    }
  );
});
