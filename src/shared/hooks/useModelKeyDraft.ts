import { useState } from 'react';

export function modelKeyEndpoint(address: string): URL | null {
  try {
    const url = new URL(address);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

// Select the draft during render. Clearing a shared password in an effect would leave
// a window in which a new recipient could be submitted with the previous key.
export function useModelKeyDraft(endpoint: URL | null, ...identity: (string | null)[]) {
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  const scope = endpoint ? JSON.stringify([...identity, endpoint.origin]) : null;
  const apiKey = scope ? (drafts.get(scope) ?? '') : '';
  function setApiKey(value: string) {
    if (!scope) return;
    setDrafts((current) => {
      const next = new Map(current);
      if (value) next.set(scope, value);
      else next.delete(scope);
      return next;
    });
  }
  return { apiKey, setApiKey };
}
