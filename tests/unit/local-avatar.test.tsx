import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import * as avatars from '../../src/shared/constants/localAvatars';
import { LocalAvatar } from '../../src/shared/ui/LocalAvatar';
import { AppSettingsSchema } from '../../src/shared/settings-schema';

afterEach(cleanup);

describe('local profile avatar normalization', () => {
  it.each([
    'default',
    'system-dandelion',
    { source: 'system', systemId: 'system-dandelion' },
    JSON.stringify({ source: 'system', systemId: 'system-penguin' }),
    { source: 'system', systemId: 'unknown' },
    { source: 'upload', uploadData: 'javascript:alert(1)' },
    null,
  ])('migrates legacy or invalid avatars without leaving a blank avatar: %j', (value) => {
    expect(avatars.normalizeLocalAvatar(value)).toEqual({
      source: 'system',
      systemId: 'fauna-cat',
    });
    expect(avatars.getAvatarDisplaySrc(avatars.normalizeLocalAvatar(value))).toMatch(
      /fauna-cat\.webp/
    );
  });

  it('resolves all 26 saved preset IDs to their original artwork and both labels', () => {
    expect(avatars.SYSTEM_AVATAR_PRESETS).toHaveLength(26);
    for (const preset of avatars.SYSTEM_AVATAR_PRESETS) {
      const value = { source: 'system', systemId: preset.id };
      expect(avatars.normalizeLocalAvatar(JSON.stringify(value))).toEqual(value);
      expect(avatars.getAvatarDisplaySrc(avatars.normalizeLocalAvatar(value))).toContain(
        `${preset.id}.webp`
      );
      expect(preset.label).toBeTruthy();
      expect(preset.labelZh).toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it.each(['jpeg', 'png', 'webp'])(
    'preserves persisted custom %s data instead of resetting it',
    (format) => {
      const value = { source: 'upload', uploadData: `data:image/${format};base64,aGVsbG8=` };
      expect(avatars.normalizeLocalAvatar(value)).toEqual(value);
      expect(avatars.normalizeLocalAvatar(JSON.stringify(value))).toEqual(value);
    }
  );

  it('normalizes monogram custom initials and falls back from an unknown palette', () => {
    expect(
      avatars.normalizeLocalAvatar({
        source: 'monogram',
        paletteId: 'missing',
        initials: ' a b c ',
      })
    ).toEqual({ source: 'monogram', paletteId: 'slate-teal', initials: 'AB' });
    expect(
      avatars.normalizeLocalAvatar({ source: 'monogram', paletteId: 'warm-amber', initials: ' ' })
    ).toEqual({ source: 'monogram', paletteId: 'warm-amber' });
  });

  it.each([
    ['李小龙', undefined, '李'],
    ['Avery Cole', undefined, 'AC'],
    ['avery', undefined, 'A'],
    [' Avery   June Cole ', undefined, 'AC'],
    ['', undefined, 'U'],
    ['Avery Cole', ' xy z ', 'XY'],
    ['Avery', '张三', '张'],
  ])('derives deterministic initials for %j with override %j', (name, custom, expected) => {
    expect(avatars.getAvatarInitials(name, custom)).toBe(expected);
  });

  it('accepts and preserves a monogram through settings schema validation', () => {
    const result = AppSettingsSchema.shape.userAvatar.safeParse({
      source: 'monogram',
      paletteId: 'deep-ocean',
      initials: 'AC',
    });
    expect(result.success).toBe(true);
    if (result.success)
      expect(result.data).toEqual({ source: 'monogram', paletteId: 'deep-ocean', initials: 'AC' });
  });
});

describe('LocalAvatar', () => {
  it('uses the curated fallback as a circular cover image', () => {
    render(<LocalAvatar value="system-dandelion" alt="Avery" className="h-8 w-8" />);
    const image = screen.getByRole('img', { name: 'Avery' });
    expect(image.getAttribute('src')).toMatch(/fauna-cat\.webp/);
    expect(image.className).toContain('object-cover');
    expect(image.className).toContain('rounded-full');
  });

  it('renders a crisp monogram derived from the current display name in every palette', () => {
    for (const paletteId of [
      'slate-teal',
      'obsidian-violet',
      'warm-amber',
      'deep-ocean',
      'mist-silver',
      'moss-sage',
    ]) {
      const { unmount } = render(
        <LocalAvatar
          value={{ source: 'monogram', paletteId }}
          displayName="Avery Cole"
          alt="Profile"
        />
      );
      const badge = screen.getByRole('img', { name: 'Profile' });
      expect(badge.textContent).toBe('AC');
      expect((badge as HTMLElement).style.backgroundImage).toContain('gradient');
      expect(badge.getAttribute('data-avatar-palette')).toBe(paletteId);
      unmount();
    }
  });
});
