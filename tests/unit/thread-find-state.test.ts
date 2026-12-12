import { describe, expect, it } from 'vitest';

import {
  findThreadMatchMessageIds,
  stepThreadFindMatch,
} from '../../src/modules/chat-shell/model/thread-find-state';
import type { ChatMessage } from '../../src/entities/session';

function message(id: string, role: 'user' | 'assistant', content: string): ChatMessage {
  return { id, role, content } as ChatMessage;
}

describe('findThreadMatchMessageIds', () => {
  it('returns no matches for an empty or blank query', () => {
    const messages = [message('a', 'user', 'hello world')];
    expect(findThreadMatchMessageIds(messages, '')).toEqual([]);
    expect(findThreadMatchMessageIds(messages, '   ')).toEqual([]);
  });

  it('matches case-insensitively across user and assistant messages in order', () => {
    const messages = [
      message('a', 'user', 'How do I build a ship?'),
      message('b', 'assistant', 'Let me check the SHIP specs.'),
      message('c', 'user', 'unrelated'),
    ];
    expect(findThreadMatchMessageIds(messages, 'ship')).toEqual(['a', 'b']);
  });

  it('matches substrings inside longer text', () => {
    const messages = [message('m', 'assistant', 'the kd-tree index search')];
    expect(findThreadMatchMessageIds(messages, 'tree index')).toEqual(['m']);
  });

  it('searches visible user text while preserving assistant documentation and original input', () => {
    const internal = '<oria-bot-delegation-context>hidden needle</oria-bot-delegation-context>';
    const messages = [
      message('user', 'user', `Visible request\n\n${internal}`),
      message('assistant', 'assistant', `Documented example: ${internal}`),
    ];
    const original = messages[0].content;
    expect(findThreadMatchMessageIds(messages, 'hidden needle')).toEqual(['assistant']);
    expect(findThreadMatchMessageIds(messages, 'visible request')).toEqual(['user']);
    expect(messages[0].content).toBe(original);
  });

  it('returns empty when nothing matches', () => {
    const messages = [message('a', 'user', 'alpha'), message('b', 'assistant', 'beta')];
    expect(findThreadMatchMessageIds(messages, 'gamma')).toEqual([]);
  });
});

describe('stepThreadFindMatch', () => {
  const ids = ['a', 'b', 'c'];

  it('returns null when there are no matches', () => {
    expect(stepThreadFindMatch([], null, true)).toBeNull();
    expect(stepThreadFindMatch([], 'a', false)).toBeNull();
  });

  it('starts at the first match forward and the last match backward', () => {
    expect(stepThreadFindMatch(ids, null, true)).toBe('a');
    expect(stepThreadFindMatch(ids, null, false)).toBe('c');
  });

  it('steps within the list and wraps around both directions', () => {
    expect(stepThreadFindMatch(ids, 'a', true)).toBe('b');
    expect(stepThreadFindMatch(ids, 'c', true)).toBe('a');
    expect(stepThreadFindMatch(ids, 'a', false)).toBe('c');
    expect(stepThreadFindMatch(ids, 'b', false)).toBe('a');
  });

  it('treats a stale current id like no selection', () => {
    expect(stepThreadFindMatch(ids, 'stale', true)).toBe('a');
    expect(stepThreadFindMatch(ids, 'stale', false)).toBe('c');
  });

  it('keeps a single match selected in both directions', () => {
    expect(stepThreadFindMatch(['only'], 'only', true)).toBe('only');
    expect(stepThreadFindMatch(['only'], 'only', false)).toBe('only');
  });
});
