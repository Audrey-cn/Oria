import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  defaultObjectCompanion,
  getBotAppearance,
  migrateBotAppearanceProfile,
  removeBotAppearanceProfile,
  saveBotAppearance,
  subscribeBotAppearance,
} from '../../src/modules/bot-shell/model/botAppearance';

const storageKey = 'oria:bot-appearance:v1';

beforeEach(() => localStorage.removeItem(storageKey));
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(storageKey);
});

describe('Bot appearance profile lifecycle', () => {
  it('keeps the original photo, palette and selected object together across a profile rename and reload', async () => {
    saveBotAppearance('work', {
      photoDataUrl: 'data:image/png;base64,YQ==',
      paletteName: 'slate-silver',
    });
    saveBotAppearance('work', { persona: 'paper-plane', photoDataUrl: undefined });
    migrateBotAppearanceProfile('work', 'writer');
    vi.resetModules();
    const reloaded = await import('../../src/modules/bot-shell/model/botAppearance');
    expect(reloaded.getBotAppearance('writer')).toMatchObject({
      persona: 'paper-plane',
      palette: { name: 'slate-silver' },
      previousIdentity: { photoDataUrl: 'data:image/png;base64,YQ==' },
    });
    expect(reloaded.getBotAppearance('work').persona).toBe(defaultObjectCompanion('work'));
    expect(reloaded.getBotAppearance(null).persona).toBe('paper-boat');
  });

  it('moves all custom appearance fields and replaces a stale destination without merging identities', () => {
    saveBotAppearance('work', {
      displayName: 'Researcher',
      persona: 'desk-letter',
      paletteName: 'rose-berry',
      photoDataUrl: 'data:image/png;base64,YQ==',
    });
    saveBotAppearance('writer', { displayName: 'Stale identity', persona: 'sky-cloud' });
    saveBotAppearance(null, { displayName: 'Personal' });
    saveBotAppearance('other', { persona: 'desk-cup' });

    migrateBotAppearanceProfile('work', 'writer');

    expect(getBotAppearance('writer')).toMatchObject({
      displayName: 'Researcher',
      persona: 'desk-letter',
      palette: { name: 'rose-berry' },
      photoDataUrl: 'data:image/png;base64,YQ==',
    });
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({
      'profile:writer': {
        displayName: 'Researcher',
        persona: 'desk-letter',
        paletteName: 'rose-berry',
        photoDataUrl: 'data:image/png;base64,YQ==',
      },
      default: { displayName: 'Personal' },
      'profile:other': { persona: 'desk-cup' },
    });
  });

  it('removes only the deleted named identity and leaves recreated profiles with defaults', () => {
    saveBotAppearance('work', { displayName: 'Old identity', persona: 'sky-cloud' });
    saveBotAppearance(null, { displayName: 'Personal' });
    saveBotAppearance('other', { persona: 'desk-cup' });

    removeBotAppearanceProfile('work');

    expect(getBotAppearance('work')).toMatchObject({ persona: defaultObjectCompanion('work') });
    expect(getBotAppearance('work').displayName).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({
      default: { displayName: 'Personal' },
      'profile:other': { persona: 'desk-cup' },
    });
  });

  it('notifies existing appearance subscribers only after a real migration or removal', () => {
    saveBotAppearance('work', { persona: 'desk-letter' });
    const snapshots: unknown[] = [];
    const stop = subscribeBotAppearance(() =>
      snapshots.push(JSON.parse(localStorage.getItem(storageKey)!))
    );
    try {
      migrateBotAppearanceProfile('work', 'writer');
      migrateBotAppearanceProfile('writer', 'writer');
      migrateBotAppearanceProfile('missing', 'writer');
      removeBotAppearanceProfile('missing');
      removeBotAppearanceProfile('writer');
      expect(snapshots).toEqual([{ 'profile:writer': { persona: 'desk-letter' } }, {}]);
    } finally {
      stop();
    }
  });

  it('uses exact canonical named profile identities and never touches Default aliases', () => {
    saveBotAppearance(null, { displayName: 'Personal' });
    saveBotAppearance('default', { displayName: 'Legacy named identity' });
    saveBotAppearance('work', { persona: 'desk-letter' });
    const before = localStorage.getItem(storageKey);
    for (const invalid of ['default', '', ' work ', 'Work', '../work']) {
      migrateBotAppearanceProfile(invalid, 'writer');
      migrateBotAppearanceProfile('work', invalid);
      removeBotAppearanceProfile(invalid);
    }
    expect(localStorage.getItem(storageKey)).toBe(before);
  });

  it.each(['{broken', '[]', 'null'])(
    'leaves malformed persisted data untouched during lifecycle cleanup: %s',
    (raw) => {
      localStorage.setItem(storageKey, raw);
      migrateBotAppearanceProfile('work', 'writer');
      removeBotAppearanceProfile('work');
      expect(localStorage.getItem(storageKey)).toBe(raw);
    }
  );

  it('preserves the entire source when storage writes fail and emits no successful change', () => {
    saveBotAppearance('work', { persona: 'desk-letter' });
    const before = localStorage.getItem(storageKey);
    const listener = vi.fn();
    const stop = subscribeBotAppearance(listener);
    const write = vi
      .spyOn(Object.getPrototypeOf(window.localStorage) as Storage, 'setItem')
      .mockImplementation(() => {
        throw new Error('quota exceeded');
      });
    try {
      expect(() => migrateBotAppearanceProfile('work', 'writer')).not.toThrow();
      expect(() => removeBotAppearanceProfile('work')).not.toThrow();
      expect(localStorage.getItem(storageKey)).toBe(before);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
      stop();
    }
  });
});
