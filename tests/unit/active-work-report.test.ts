import { describe, expect, it } from 'vitest';

import { buildActiveWorkReport } from '../../src/modules/chat-shell/lib/activeWork';

describe('buildActiveWorkReport', () => {
  it('counts responding sessions and maps titles by id', () => {
    const sessions = [
      { id: 'a', title: 'Fix login' },
      { id: 'b', title: '  Docs  ' },
      { id: 'c', title: '' },
    ];

    expect(buildActiveWorkReport(sessions, new Set(['a', 'b']))).toEqual({
      count: 2,
      titles: ['Fix login', 'Docs'],
    });
  });

  it('untitled and unknown sessions contribute a count only', () => {
    const sessions = [
      { id: 'a', title: 'Fix login' },
      { id: 'b', title: '' },
    ];

    expect(buildActiveWorkReport(sessions, new Set(['a', 'b', 'missing']))).toEqual({
      count: 3,
      titles: ['Fix login'],
    });
  });

  it('reports zero when nothing is responding', () => {
    expect(buildActiveWorkReport([], new Set())).toEqual({ count: 0, titles: [] });
  });
});
