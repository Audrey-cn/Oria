import type { ChatSession } from '../../../entities/session';

export interface SearchMatch {
  field: 'title' | 'description' | 'message';
  start: number;
  end: number;
}

export interface SearchResult {
  session: ChatSession;
  matches: SearchMatch[];
  rank: number;
}

type SearchableSession = Pick<
  ChatSession,
  'id' | 'title' | 'description' | 'messages' | 'updatedAt' | 'mode'
>;

function findMatches(text: string, query: string, field: SearchMatch['field']): SearchMatch[] {
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const matches: SearchMatch[] = [];
  let searchFrom = 0;

  while (searchFrom < lowerText.length) {
    const index = lowerText.indexOf(lowerQuery, searchFrom);
    if (index === -1) break;
    matches.push({ field, start: index, end: index + query.length });
    searchFrom = index + 1;
  }

  return matches;
}

function rankForField(field: SearchMatch['field']): number {
  switch (field) {
    case 'title':
      return 4;
    case 'description':
      return 2;
    case 'message':
      return 1;
  }
}

function isExactTitleMatch(title: string, query: string): boolean {
  return title.toLowerCase() === query.toLowerCase();
}

function titleContainsQuery(title: string, query: string): boolean {
  return title.toLowerCase().includes(query.toLowerCase());
}

export function searchSessions(sessions: SearchableSession[], query: string): SearchResult[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const results: SearchResult[] = [];

  for (const session of sessions) {
    const matches: SearchMatch[] = [];
    let rank = 0;

    const titleMatches = findMatches(session.title, trimmed, 'title');
    if (titleMatches.length > 0) {
      matches.push(...titleMatches);
      rank += rankForField('title') * titleMatches.length;
      if (isExactTitleMatch(session.title, trimmed)) {
        rank += 10;
      } else if (titleContainsQuery(session.title, trimmed)) {
        rank += 5;
      }
    }

    if (session.description) {
      const descMatches = findMatches(session.description, trimmed, 'description');
      if (descMatches.length > 0) {
        matches.push(...descMatches);
        rank += rankForField('description') * descMatches.length;
      }
    }

    for (const message of session.messages) {
      const msgMatches = findMatches(message.content, trimmed, 'message');
      if (msgMatches.length > 0) {
        matches.push(...msgMatches);
        rank += rankForField('message') * msgMatches.length;
      }
    }

    if (matches.length > 0) {
      results.push({ session, matches, rank });
    }
  }

  results.sort((a, b) => b.rank - a.rank);

  return results;
}
