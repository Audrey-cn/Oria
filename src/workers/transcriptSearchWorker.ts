interface SearchMessage {
  type: 'search';
  payload: {
    query: string;
    sessions: Array<{
      id: string;
      title: string;
      messages: Array<{ role: string; content: string; timestamp: string }>;
    }>;
    options?: {
      caseSensitive?: boolean;
      wholeWord?: boolean;
      maxResults?: number;
    };
  };
}

interface SearchResult {
  sessionId: string;
  sessionTitle: string;
  matches: Array<{
    messageIndex: number;
    role: string;
    content: string;
    timestamp: string;
    matchStart: number;
    matchEnd: number;
  }>;
}

interface SearchResponse {
  type: 'search-result';
  payload: {
    results: SearchResult[];
    totalMatches: number;
    query: string;
  };
}

function searchInMessages(
  query: string,
  sessions: SearchMessage['payload']['sessions'],
  options: SearchMessage['payload']['options']
): SearchResult[] {
  const results: SearchResult[] = [];
  const maxResults = options?.maxResults ?? 100;
  const flags = options?.caseSensitive ? 'g' : 'gi';
  let totalMatches = 0;

  try {
    const pattern = options?.wholeWord
      ? new RegExp(`\\b${escapeRegExp(query)}\\b`, flags)
      : new RegExp(escapeRegExp(query), flags);

    for (const session of sessions) {
      if (totalMatches >= maxResults) break;

      const matches: SearchResult['matches'] = [];

      for (let i = 0; i < session.messages.length; i++) {
        if (totalMatches >= maxResults) break;

        const msg = session.messages[i];
        const content = msg.content;
        let match: RegExpExecArray | null;

        pattern.lastIndex = 0;
        while ((match = pattern.exec(content)) !== null) {
          if (totalMatches >= maxResults) break;
          matches.push({
            messageIndex: i,
            role: msg.role,
            content: content.slice(Math.max(0, match.index - 60), match.index + query.length + 60),
            timestamp: msg.timestamp,
            matchStart: match.index,
            matchEnd: match.index + match[0].length,
          });
          totalMatches++;
        }
      }

      if (matches.length > 0) {
        results.push({
          sessionId: session.id,
          sessionTitle: session.title,
          matches,
        });
      }
    }
  } catch {
    // invalid regex, return empty
  }

  return results;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

self.onmessage = (event: MessageEvent<SearchMessage>) => {
  if (event.data.type === 'search') {
    const { query, sessions, options } = event.data.payload;
    const results = searchInMessages(query, sessions, options);
    const totalMatches = results.reduce((sum, r) => sum + r.matches.length, 0);

    const response: SearchResponse = {
      type: 'search-result',
      payload: { results, totalMatches, query },
    };
    self.postMessage(response);
  }
};
