import { describe, expect, it } from 'vitest';

import { parseOriaCoreProfilesList } from '../../electron/modules/oria-engine/profile-adapter';

const profileRow = (name: string, overrides: Record<string, unknown> = {}) => ({
  name,
  path: `/profiles/${name}`,
  is_default: name === 'default',
  model: null,
  provider: null,
  description: '',
  display_name: '',
  skill_count: 0,
  has_avatar: false,
  ui_meta_revisions: {},
  ...overrides,
});

describe('parseOriaCoreProfilesList', () => {
  it('keeps the native canonical root identity ahead of its resolved tip and legacy preference', () => {
    const parsed = parseOriaCoreProfilesList({
      profiles: [
        profileRow('work', {
          canonical_session: {
            id: 'canonical-root',
            resolved_id: 'canonical-tip',
            title: 'Bot Chat',
          },
          preferred_session: { id: 'legacy-preference', resolved_id: 'legacy-tip' },
        }),
      ],
    });

    expect(parsed.profiles[0]).toMatchObject({
      preferredSessionId: 'canonical-root',
      preferredSessionResolvedId: 'canonical-tip',
    });
  });

  it('observes canonical-session support when the native roster has no legacy preference field', () => {
    const parsed = parseOriaCoreProfilesList({
      profiles: [profileRow('work', { canonical_session: null })],
    });

    expect(parsed.capabilities.preferredSession).toBe(true);
  });

  it.each([undefined, null, { id: '' }, { id: 42 }])(
    'falls back to the legacy preference when canonical identity is unavailable (%j)',
    (canonicalSession) => {
      const parsed = parseOriaCoreProfilesList({
        profiles: [
          profileRow('work', {
            canonical_session: canonicalSession,
            preferred_session: { id: 'legacy-root', resolved_id: 'legacy-tip' },
          }),
        ],
      });

      expect(parsed.profiles[0].preferredSessionId).toBe('legacy-root');
      expect(parsed.profiles[0]).toHaveProperty('preferredSessionResolvedId', 'legacy-tip');
    }
  );

  it.each([undefined, null, '', 42, false])(
    'omits invalid canonical resolved identity without borrowing the legacy tip (%j)',
    (resolvedId) => {
      const parsed = parseOriaCoreProfilesList({
        profiles: [
          profileRow('work', {
            canonical_session: { id: 'canonical-root', resolved_id: resolvedId },
            preferred_session: { id: 'legacy-root', resolved_id: 'legacy-tip' },
          }),
        ],
      });

      expect(parsed.profiles[0].preferredSessionId).toBe('canonical-root');
      expect(parsed.profiles[0]).not.toHaveProperty('preferredSessionResolvedId');
    }
  );

  it('projects the rich v0.20.5 wire response and derives observed capabilities', () => {
    const parsed = parseOriaCoreProfilesList({
      profiles: [
        profileRow('default', {
          last_session: { id: 'default-last', title: 'Latest' },
          preferred_session: null,
          worker_session: null,
          ui_meta: { accent: 'violet' },
          ui_meta_revisions: { accent: 2 },
        }),
        profileRow('work', {
          model: 'claude-sonnet-4-5',
          provider: 'anthropic',
          description: 'Build software',
          display_name: 'Builder',
          skill_count: 3,
          has_avatar: true,
          last_session: { id: 'work-last', title: 'Last work' },
          preferred_session: { id: 'work-canonical', resolved_id: 'work-tip' },
          worker_session: { id: 'worker-1', source: 'kanban' },
          ui_meta: { pinned: true },
          ui_meta_revisions: { pinned: 4 },
        }),
      ],
      bot_mode_protocol: true,
    });

    expect(parsed).toEqual({
      profiles: [
        {
          id: 'default',
          path: '/profiles/default',
          isDefault: true,
          model: null,
          provider: null,
          description: '',
          displayName: '',
          skillCount: 0,
          hasAvatar: false,
          uiMeta: { accent: 'violet' },
          uiMetaRevisions: { accent: 2 },
          lastSessionId: 'default-last',
          preferredSessionId: null,
          workerPresent: false,
        },
        {
          id: 'work',
          path: '/profiles/work',
          isDefault: false,
          model: 'claude-sonnet-4-5',
          provider: 'anthropic',
          description: 'Build software',
          displayName: 'Builder',
          skillCount: 3,
          hasAvatar: true,
          uiMeta: { pinned: true },
          uiMetaRevisions: { pinned: 4 },
          lastSessionId: 'work-last',
          preferredSessionId: 'work-canonical',
          preferredSessionResolvedId: 'work-tip',
          workerPresent: true,
        },
      ],
      capabilities: {
        richProfiles: true,
        botModeProtocol: true,
        uiMeta: true,
        profileAssets: true,
        preferredSession: true,
      },
    });
  });

  it('ignores unknown response and row fields, including phase-1 @ strings', () => {
    const parsed = parseOriaCoreProfilesList({
      profiles: [profileRow('work', { future_row_field: '@unknown-bot' })],
      future_response_field: '@unknown-bot',
    });

    expect(parsed.profiles).toEqual([
      expect.objectContaining({ id: 'work', path: '/profiles/work' }),
    ]);
    expect(parsed.profiles[0]).not.toHaveProperty('future_row_field');
    expect(parsed.capabilities.botModeProtocol).toBe(false);
  });

  it.each([
    ['name', undefined],
    ['path', undefined],
    ['is_default', undefined],
    ['skill_count', undefined],
    ['has_avatar', undefined],
  ])('rejects a row whose required %s field is missing with its field path', (field, value) => {
    const row = profileRow('work');
    Reflect.deleteProperty(row, field);
    if (value !== undefined) Reflect.set(row, field, value);

    expect(() => parseOriaCoreProfilesList({ profiles: [row] })).toThrow(
      new RegExp(`profiles\\[0\\]\\.${field}`)
    );
  });

  it.each([
    [null, /profiles\.list response/i],
    [[], /profiles\.list response/i],
    [{}, /profiles\.list response\.profiles/i],
    [{ profiles: ['default'] }, /profiles\.list response\.profiles\[0\]/i],
  ])('rejects a non-rich response shape %#', (value, message) => {
    expect(() => parseOriaCoreProfilesList(value)).toThrow(message);
  });

  it('rejects duplicate canonical Profile IDs at the duplicate row', () => {
    expect(() =>
      parseOriaCoreProfilesList({ profiles: [profileRow('work'), profileRow('work')] })
    ).toThrow(/profiles\[1\]\.name.*duplicate.*work/i);
  });

  it('normalizes invalid optional values and keeps valid revision entries', () => {
    const parsed = parseOriaCoreProfilesList({
      profiles: [
        profileRow('work', {
          model: 42,
          provider: false,
          description: null,
          display_name: [],
          last_session: 'legacy-session',
          preferred_session: { id: 42 },
          worker_session: { source: 'kanban' },
          ui_meta: ['invalid'],
          ui_meta_revisions: {
            good: 3,
            negative: -1,
            fractional: 1.5,
            boolean: true,
            text: '4',
          },
        }),
      ],
    });

    expect(parsed.profiles[0]).toMatchObject({
      model: null,
      provider: null,
      description: '',
      displayName: '',
      lastSessionId: null,
      preferredSessionId: null,
      workerPresent: false,
      uiMeta: {},
      uiMetaRevisions: { good: 3 },
    });
  });

  it('derives capabilities from observed fields rather than a version identity', () => {
    const parsed = parseOriaCoreProfilesList({
      profiles: [
        {
          ...profileRow('work'),
          ui_meta_revisions: null,
        },
      ],
      version: '0.20.5',
      bot_mode_protocol: 'true',
    });

    expect(parsed.capabilities).toEqual({
      richProfiles: true,
      botModeProtocol: false,
      uiMeta: false,
      profileAssets: true,
      preferredSession: false,
    });
  });
});
