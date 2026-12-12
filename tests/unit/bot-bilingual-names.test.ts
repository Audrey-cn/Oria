import { beforeEach, describe, expect, it } from 'vitest';
import { botShellPromptWithContext } from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import { saveBotAppearance } from '../../src/modules/bot-shell/model/botAppearance';
import { resolveTaskBotTarget } from '../../src/modules/bot-shell/model/groupCandidates';
import type { BotCardView } from '../../src/modules/bot-shell/model/types';

beforeEach(() => window.localStorage.clear());

describe('bilingual Bot identities', () => {
  const card: BotCardView = {
    id: 'profile:research-team',
    profile: 'research-team',
    displayName: '研发助手',
    subtitle: '',
    updatedAt: null,
    running: false,
    linkedSessionCount: 0,
    linkedRoutineCount: 0,
    kind: 'direct',
  };

  it.each(['research-team', '@research-team', '研发助手', '@研发助手'])(
    'resolves %s to the same canonical Bot',
    (target) => {
      expect(resolveTaskBotTarget([card], target)?.profile).toBe('research-team');
    }
  );

  it('injects both the Chinese remark and English slug with dual-name guidance into the Chief roster', () => {
    saveBotAppearance('research-team', { displayName: '研发助手' });
    const text = botShellPromptWithContext('请让 @研发助手 调研', null, true, [
      { profile: 'research-team', name: 'research-team' },
    ]);
    expect(text).toContain('"displayName":"研发助手"');
    expect(text).toContain('"slug":"research-team"');
    expect(text).toContain('both names point to the same Bot');
    saveBotAppearance('research-team', { displayName: undefined });
    expect(
      botShellPromptWithContext('Research', null, true, [
        { profile: 'research-team', name: 'research-team' },
      ])
    ).toContain('"displayName":"research-team"');
  });
});
