import { describe, expect, it } from 'vitest';
import { resolveTaskBotTarget } from '../../src/modules/bot-shell/model/groupCandidates';
import type { BotCardView } from '../../src/modules/bot-shell/model/types';

const card = (profile: string | null, displayName = profile ?? 'Chief'): BotCardView => ({
  id: profile ?? 'default',
  profile,
  displayName,
  subtitle: '',
  updatedAt: null,
  running: false,
  linkedSessionCount: 0,
  linkedRoutineCount: 0,
  kind: 'direct',
});

describe('resolveTaskBotTarget', () => {
  const chief = card(null);

  it.each(['oriaCore', '@hermes', ' HERMES ', '@HeRmEs'])(
    'resolves runtime default alias %s to Chief',
    (target) => {
      expect(resolveTaskBotTarget([chief, card('writer')], target)).toBe(chief);
    }
  );

  it.each([
    ['oriaCore', '@ORIAcore'],
    ['hermes', '@hermes'],
    ['hermes', '@HERMES'],
  ])('prefers an exact profile %s for %s over Chief and friendly names', (profile, target) => {
    const named = card(profile, 'Messenger');
    expect(
      resolveTaskBotTarget([card(null, 'Hermes'), card('scribe', 'Hermes'), named], target)
    ).toBe(named);
  });

  it.each(['chief', '@Chief', 'default', '@DEFAULT'])(
    'retains Chief/default alias %s',
    (target) => {
      expect(resolveTaskBotTarget([chief, card('oriaCore')], target)).toBe(chief);
    }
  );

  it('matches profile/member id, display name, and generated group handle case insensitively', () => {
    const writer = card('Writer.Profile', 'Dr. Foo');
    const spaced = card('Review Bot', 'Reviewer');
    const reserved = card('all', 'All Bots');
    const cards = [chief, writer, spaced, reserved];
    for (const target of ['@WRITER.PROFILE', 'Dr. Foo', '@dr-foo', 'drfoo']) {
      expect(resolveTaskBotTarget(cards, target)).toBe(writer);
    }
    expect(resolveTaskBotTarget(cards, '@review-bot')).toBe(spaced);
    expect(resolveTaskBotTarget(cards, '@ALL-2')).toBe(reserved);
  });

  it('prefers exact profile ids over another Bot friendly name', () => {
    const writer = card('writer', 'Editor');
    expect(resolveTaskBotTarget([card('editor', 'Writer'), writer], '@writer')).toBe(writer);
  });

  it('does not guess between ambiguous friendly name aliases', () => {
    expect(
      resolveTaskBotTarget([card('one', 'Dr. Foo'), card('two', 'Dr Foo')], 'drfoo')
    ).toBeUndefined();
  });

  it('excludes session-backed and group cards from matching and alias reservations', () => {
    const session = { ...card('oriaCore'), id: 'session', sessionId: 'session-id' };
    const group = { ...card('oriaCore'), id: 'group', kind: 'group' as const };
    expect(resolveTaskBotTarget([session, group, chief], '@hermes')).toBe(chief);
    expect(resolveTaskBotTarget([session, group], '@hermes')).toBeUndefined();
    expect(
      resolveTaskBotTarget([{ ...chief, sessionId: 'session-id' }], 'default')
    ).toBeUndefined();
  });

  it.each([undefined, '', ' ', '@', 'unknown', 'hermes@mini', '@hermes@mini', 'mini/hermes'])(
    'leaves unknown or remote-qualified target %s unresolved',
    (target) => {
      expect(
        resolveTaskBotTarget([chief, card('hermes-mini'), card('mini-hermes')], target)
      ).toBeUndefined();
    }
  );

  it('does not let a friendly Hermes name claim the runtime default alias', () => {
    expect(resolveTaskBotTarget([card('scribe', 'Hermes')], 'oriaCore')).toBeUndefined();
  });
});
