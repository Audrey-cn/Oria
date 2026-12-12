import { objectCompanions } from '../../src/modules/bot-shell/model/objectCompanions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  filterBotCards,
  projectBotCards,
  projectBotHistory,
  selectBotThread,
} from '../../src/modules/bot-shell/model/botProjection';
import type { BotHistoryMessage, BotSession } from '../../src/modules/bot-shell/model/types';
import {
  botOrbPalette,
  defaultObjectCompanion,
  botOrbPalettes,
  getBotAppearance,
  saveBotAppearance,
  randomizeBotAppearance,
  subscribeBotAppearance,
} from '../../src/modules/bot-shell/model/botAppearance';

const session = (
  id: string,
  profile: string | null,
  updatedAt: string | null,
  extra = {}
): BotSession => ({
  sessionId: id,
  storedSessionId: id,
  profile,
  title: id,
  updatedAt,
  parentSessionId: null,
  pinned: false,
  source: 'desktop',
  archived: false,
  semanticArchive: null,
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
  ...extra,
});

describe('Bot profile projection', () => {
  const profiles = [
    { profile: null, name: 'Personal' },
    { profile: 'writer', name: 'Writer', description: 'Stories' },
  ];
  it('preserves profile identity, counts linked sessions/routines and orders recent activity first', () => {
    const cards = projectBotCards({
      profiles,
      sessions: [session('old', null, '2026-01-01'), session('new', 'writer', '2026-02-01')],
      routines: [{ id: 'routine', profile: 'writer', name: 'Digest' }],
      runningSessionIds: ['new'],
      previews: { new: 'A new chapter' },
    });
    expect(cards.map((card) => card.profile)).toEqual(['writer', null]);
    expect(cards[0]).toMatchObject({
      displayName: 'Writer',
      subtitle: 'A new chapter',
      updatedAt: '2026-02-01',
      running: true,
      linkedSessionCount: 1,
      linkedRoutineCount: 1,
    });
    expect(cards[0].id).not.toBe(cards[1].id);
  });
  it('searches names and previews case-insensitively without mutating input', () => {
    const cards = projectBotCards({
      profiles,
      sessions: [session('note', null, null, { title: 'Bot Chat' })],
      previews: { note: 'HELLO world' },
    });
    expect(filterBotCards(cards, ' hello ').map((card) => card.profile)).toEqual([null]);
    expect(filterBotCards(cards, 'WRITER').map((card) => card.profile)).toEqual(['writer']);
    expect(filterBotCards(cards, 'missing')).toEqual([]);
    expect(cards).toHaveLength(2);
  });
  it('handles empty catalogs, invalid dates, missing summaries and deterministic ties', () => {
    expect(projectBotCards({ profiles: [], sessions: [] })).toEqual([]);
    const cards = projectBotCards({ profiles, sessions: [session('invalid', null, 'oops')] });
    expect(cards.find((card) => card.profile === 'writer')?.subtitle).toBe('Stories');
    expect(projectBotCards({ profiles, sessions: [] }).map((card) => card.id)).toEqual(
      projectBotCards({ profiles: [...profiles].reverse(), sessions: [] }).map((card) => card.id)
    );
  });
  it.each([null, 'default', 'Default'])(
    'links only the canonical Chief conversation and hides its sentinel title (%s)',
    (profile) => {
      const profiles = [{ profile, name: 'Oria', description: 'Personal companion' }];
      const excluded = [
        session('workbench', profile, '2026-03-01', { title: 'Standalone Workbench chat' }),
        session('project', profile, '2026-04-01', { workspaceKind: 'project' }),
        session('automation', profile, '2026-05-01', { source: 'cron', title: 'Bot Chat' }),
        session('archive', profile, '2026-06-01', { archived: true, title: 'Bot Chat' }),
      ];
      for (const sessions of [
        excluded,
        [
          ...excluded,
          session('old-bot-chat', profile, '2026-01-01', { title: 'Bot Chat' }),
          session('bot-chat', profile, '2026-02-01', { title: 'Bot Chat' }),
        ],
      ]) {
        const [card] = projectBotCards({
          profiles,
          sessions,
          runningSessionIds: excluded.map((row) => row.sessionId),
          previews: { workbench: 'Workbench preview', project: 'Project preview' },
        });
        expect(card).toMatchObject({
          subtitle: 'Personal companion',
          linkedSessionCount: sessions === excluded ? 0 : 1,
          running: false,
        });
      }
    }
  );
  it('selects only the latest open root projectless thread belonging to the exact profile', () => {
    const sessions = [
      session('old', 'writer', '2026-01-01'),
      session('latest', 'writer', '2026-02-01'),
      session('other', null, '2026-03-01'),
      session('archived', 'writer', '2026-04-01', { archived: true }),
      session('tool', 'writer', '2026-05-01', { source: 'tool' }),
      session('child', 'writer', '2026-06-01', { parentSessionId: 'latest' }),
      session('project', 'writer', '2026-07-01', {
        workspaceKind: 'project',
        projectId: 'p',
        cwd: '/project',
      }),
    ];
    expect(selectBotThread(sessions, 'writer')?.sessionId).toBe('latest');
    expect(selectBotThread(sessions, 'absent')).toBeNull();
  });
  it.each([null, 'default', 'writer'])(
    'prefers the canonical Bot Chat for profile %s',
    (profile) => {
      const sessions = [
        session('workbench', profile, '2026-03-01', { title: '测试会话' }),
        session('bot-old', profile, '2026-01-01', { title: 'Bot Chat' }),
        session('bot-current', profile, '2026-02-01', { title: 'Bot Chat' }),
        session('archived', profile, '2026-04-01', { title: 'Bot Chat', archived: true }),
        session('child', profile, '2026-05-01', {
          title: 'Bot Chat',
          parentSessionId: 'bot-current',
        }),
        session('automation', profile, '2026-06-01', { title: 'Bot Chat', source: 'cron' }),
        session('group', profile, '2026-07-01', { title: 'Bot Chat', isGroup: true }),
      ];
      expect(selectBotThread(sessions, profile)?.sessionId).toBe('bot-current');
      expect(sessions[0].sessionId).toBe('workbench');
    }
  );
  it.each([null, 'default', 'Default'])(
    'leaves ordinary Default workbench sessions alone (%s)',
    (profile) => {
      expect(
        selectBotThread(
          [session('workbench', profile, '2026-03-01', { title: '测试会话' })],
          profile
        )
      ).toBeNull();
    }
  );
  it('retains legacy named Bot threads when no canonical chat exists', () => {
    expect(
      selectBotThread([session('bot-writer', 'writer', '2026-01-01')], 'writer')?.sessionId
    ).toBe('bot-writer');
  });
  it('projects flagged profiles and multiple session-backed groups without merging direct identities', () => {
    const sessions = [
      session('direct', 'writer', '2026-01-01'),
      session('research', 'writer', '2026-02-01', { isGroup: true, title: 'Research circle' }),
      session('planning', 'writer', '2026-03-01', { participants: ['writer', 'planner'] }),
      session('council', 'council', '2026-04-01', { kind: 'group' }),
      session('archived-group', 'writer', '2026-05-01', { isGroup: true, archived: true }),
      session('archived-direct', 'writer', '2026-05-01', { archived: true }),
      session('routine-run', 'writer', '2026-05-01', { source: 'cron' }),
      session('workbench-project', 'writer', '2026-05-01', { workspaceKind: 'project' }),
      session('project-group', 'writer', '2026-06-01', {
        isGroup: true,
        workspaceKind: 'project',
        projectId: 'p',
        cwd: '/p',
      }),
    ];
    const cards = projectBotCards({
      profiles: [...profiles, { profile: 'council', name: 'Council', conversationKind: 'group' }],
      sessions,
      runningSessionIds: ['research'],
      previews: { research: 'Shared daily digest' },
    });
    expect(filterBotCards(cards, '', 'all')).toHaveLength(5);
    expect(
      filterBotCards(cards, '', 'direct')
        .map((card) => card.profile)
        .sort()
    ).toEqual(['writer', null].sort());
    expect(filterBotCards(cards, '', 'groups')).toHaveLength(3);
    expect(filterBotCards(cards, 'daily', 'groups')).toMatchObject([
      { id: 'group:research', running: true },
    ]);
    expect(cards.find((card) => card.id === 'profile:writer')).toMatchObject({
      kind: 'direct',
      subtitle: 'direct',
      linkedSessionCount: 1,
      running: false,
    });
    expect(cards.find((card) => card.id === 'profile:council')).toMatchObject({
      kind: 'group',
      linkedSessionCount: 1,
    });
    expect(selectBotThread(sessions, 'writer')?.sessionId).toBe('direct');
    expect(selectBotThread(sessions, 'council', true)?.sessionId).toBe('council');
  });
  it('preserves timestamps and classifies system and scheduled messages as digest cards', () => {
    const history: BotHistoryMessage[] = [
      { role: 'user', content: 'Discuss routine planning', rowId: 1 },
      { role: 'system', content: 'Daily summary', rowId: 2, timestamp: '2026-02-01T08:00:00Z' },
      {
        role: 'assistant',
        content: [{ text: 'Scheduled results' }],
        rowId: 3,
        source: 'scheduled',
      },
      { role: 'assistant', content: 'Cron results', rowId: 4, kind: 'cron.digest' },
      { role: 'tool', content: 'internal tool receipt', rowId: 5 },
    ];
    expect(projectBotHistory(history).map((message) => message.kind)).toEqual([
      'chat',
      'digest',
      'digest',
      'digest',
    ]);
    expect(projectBotHistory(history)[1]).toMatchObject({
      text: 'Daily summary',
      timestamp: '2026-02-01T08:00:00Z',
    });
  });
  it('derives stable fluid orb palettes from profile identity instead of display ordering', () => {
    expect(botOrbPalette('writer')).toEqual(botOrbPalette('writer'));
    expect(
      new Set(Array.from({ length: 16 }, (_, index) => botOrbPalette(`bot-${index}`).name)).size
    ).toBe(8);
    expect(botOrbPalette(null)).toEqual(botOrbPalette(null));
  });
  it('recognizes group sources preserved by the native session bridge', () => {
    const cards = projectBotCards({
      profiles,
      sessions: [
        session('channel', 'writer', '2026-01-01', { source: 'group', title: 'Shared channel' }),
        session('team', 'writer', '2026-02-01', { source: 'multi-bot' }),
      ],
    });
    expect(filterBotCards(cards, '', 'groups').map((card) => card.sessionId)).toEqual([
      'team',
      'channel',
    ]);
    expect(
      selectBotThread([session('channel', 'writer', '2026-01-01', { source: 'group' })], 'writer')
    ).toBeNull();
  });
  it('uses the most recent routine as the preview and keeps older summaries behind newer messages', () => {
    const routines = [
      { id: 'old', profile: 'writer', name: 'Older digest', updatedAt: '2026-01-01' },
      { id: 'new', profile: 'writer', name: 'Fresh digest', updatedAt: '2026-03-01' },
    ];
    const input = {
      profiles,
      routines,
      sessions: [session('thread', 'writer', '2026-02-01')],
      previews: { thread: 'Recent message' },
    };
    expect(projectBotCards(input).find((card) => card.profile === 'writer')?.subtitle).toBe(
      'Fresh digest'
    );
    expect(
      projectBotCards({ ...input, sessions: [session('thread', 'writer', '2026-04-01')] }).find(
        (card) => card.profile === 'writer'
      )?.subtitle
    ).toBe('Recent message');
    expect(routines[0].id).toBe('old');
  });
});

describe('Bot appearance persistence', () => {
  const storageKey = 'oria:bot-appearance:v1';
  beforeEach(() => localStorage.removeItem(storageKey));
  afterEach(() => {
    localStorage.removeItem(storageKey);
    vi.restoreAllMocks();
  });

  it('merges custom identity patches, preserves slug identity and restores colors after a reload', async () => {
    saveBotAppearance('writer', {
      displayName: 'Storyteller',
      persona: 'paper-plane',
      paletteName: 'rose-berry',
    });
    saveBotAppearance('writer', { photoDataUrl: 'data:image/png;base64,YQ==' });
    expect(getBotAppearance('writer')).toMatchObject({
      displayName: 'Storyteller',
      persona: 'paper-plane',
      palette: { name: 'rose-berry' },
      photoDataUrl: 'data:image/png;base64,YQ==',
    });
    expect(botOrbPalette('writer').name).toBe('rose-berry');
    expect(getBotAppearance('other').displayName).toBeUndefined();
    expect(localStorage.getItem(storageKey)).toContain('Storyteller');
    vi.resetModules();
    const reloaded = await import('../../src/modules/bot-shell/model/botAppearance');
    expect(reloaded.getBotAppearance('writer').palette.name).toBe('rose-berry');
    saveBotAppearance(null, { displayName: 'Personal' });
    saveBotAppearance('default', { displayName: 'Named default' });
    expect(getBotAppearance(null).displayName).toBe('Personal');
    expect(getBotAppearance('default').displayName).toBe('Named default');
    saveBotAppearance('writer', { displayName: undefined, photoDataUrl: undefined });
    expect(getBotAppearance('writer')).toMatchObject({
      persona: 'paper-plane',
      palette: { name: 'rose-berry' },
    });
    expect(getBotAppearance('writer').displayName).toBeUndefined();
    expect(getBotAppearance('writer').photoDataUrl).toBeUndefined();
  });

  it('randomizes through the full object catalog, clears photos and retains the name', () => {
    saveBotAppearance('writer', {
      displayName: 'Storyteller',
      photoDataUrl: 'data:image/png;base64,YQ==',
    });
    const random = vi.spyOn(Math, 'random');
    for (const [index, object] of objectCompanions.entries()) {
      random.mockReturnValueOnce((index + 0.5) / objectCompanions.length);
      expect(randomizeBotAppearance('writer')).toMatchObject({ persona: object.id });
      expect(getBotAppearance('writer').photoDataUrl).toBeUndefined();
      expect(getBotAppearance('writer').displayName).toBe('Storyteller');
    }
    expect(botOrbPalettes.map((palette) => palette.name)).toEqual([
      'cyan-blue',
      'indigo-violet',
      'amber-coral',
      'emerald-teal',
      'cobalt-sky',
      'rose-berry',
      'amber-gold',
      'crimson-ruby',
      'slate-silver',
      'pearl-mist',
      'bronze-earth',
      'cyber-aqua',
    ]);
  });

  it('notifies subscribers locally and across windows, then unsubscribes', () => {
    const listener = vi.fn();
    const stop = subscribeBotAppearance(listener);
    saveBotAppearance('writer', { persona: 'desk-bell' });
    expect(listener).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new StorageEvent('storage', { key: storageKey }));
    expect(listener).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
    expect(listener).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    saveBotAppearance('writer', { persona: 'paper-book' });
    window.dispatchEvent(new StorageEvent('storage', { key: storageKey }));
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('ignores malformed saved data and keeps deterministic defaults intact', () => {
    localStorage.setItem(storageKey, '{broken');
    expect(getBotAppearance(null)).toMatchObject({
      persona: 'paper-boat',
      palette: { name: 'amber-gold' },
    });
    saveBotAppearance('writer', { persona: 'paper-book', paletteName: 'unknown' });
    expect(getBotAppearance('writer').persona).toBe('paper-book');
    expect(botOrbPalette('writer').name).not.toBe('unknown');
    localStorage.setItem(storageKey, '[]');
    expect(getBotAppearance('writer').persona).toBe(defaultObjectCompanion('writer'));
    localStorage.setItem(
      storageKey,
      '{"profile:writer":{"shape":"bad","photoDataUrl":"javascript:bad","displayName":42}}'
    );
    expect(getBotAppearance('writer')).toMatchObject({ persona: defaultObjectCompanion('writer') });
    expect(getBotAppearance('writer').photoDataUrl).toBeUndefined();
  });
});
