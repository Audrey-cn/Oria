import { describe, expect, it } from 'vitest';
import {
  buildAdvisoryMentionItems,
  parseAdvisoryMention,
} from '../../src/widgets/composer/model/advisoryMention';
import { buildComposerMentionItems } from '../../src/widgets/composer/ui/mentionPresets';

describe('advisory mentions', () => {
  it('parses one leading adviser and removes only the routing token', () => {
    expect(parseAdvisoryMention('@Codex inspect the race')).toEqual({
      message: 'inspect the race',
      advisory: {
        agentId: 'codex',
        mode: 'read-only-advisory',
        source: 'user-mention',
      },
    });
  });

  it('preserves explicit Claude CLI compatibility after removing default discovery', () => {
    expect(parseAdvisoryMention('@Claude inspect the renderer')).toEqual({
      message: 'inspect the renderer',
      advisory: {
        agentId: 'claude-code',
        mode: 'read-only-advisory',
        source: 'user-mention',
      },
    });
  });

  it('rejects two advisers in one turn', () => {
    expect(() => parseAdvisoryMention('@Codex @Claude inspect this')).toThrow(
      'Choose one Sub-agent per message.'
    );
  });

  it('does not interpret an embedded mention as routing', () => {
    expect(parseAdvisoryMention('compare this with @Codex docs')).toEqual({
      message: 'compare this with @Codex docs',
    });
  });

  it('offers advisers only for project conversations', () => {
    expect(buildAdvisoryMentionItems('en', false)).toEqual([]);
    expect(buildAdvisoryMentionItems('en', true).map((item) => item.id)).toEqual([
      'advisory:codex',
      'advisory:claude-code',
    ]);
  });

  it('does not expose advisers in the default Composer mention list', () => {
    const ids = buildComposerMentionItems('en', true).map((item) => item.id);

    expect(ids).not.toContain('advisory:codex');
    expect(ids).not.toContain('advisory:claude-code');
  });

  it('does not surface a provider-neutral second-opinion action before dogfood clears gates', () => {
    const visibleMentions = JSON.stringify(buildComposerMentionItems('en', true));

    expect(visibleMentions).not.toMatch(/codex|claude|dogfood|second opinion|get a second/i);
  });
});
