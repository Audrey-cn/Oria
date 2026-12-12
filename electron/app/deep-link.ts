import { BRAND } from '../shared/brand';

export const DEEP_LINK_SCHEMES = [BRAND.protocolScheme, 'newcc'];
const THREAD_HOST = 'threads';

export function parseNewCcThreadDeepLink(value: string): string | null {
  const rawPath = value.match(/^[^:]+:\/\/[^/?#]*(\/[^?#]*)?/)?.[1] ?? '';
  const rawSegments = rawPath.split('/').filter(Boolean);
  if (rawSegments.length !== 1) return null;
  try {
    const rawSessionId = decodeURIComponent(rawSegments[0]);
    if (rawSessionId === '.' || rawSessionId === '..') return null;
  } catch {
    return null;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    !DEEP_LINK_SCHEMES.includes(url.protocol.slice(0, -1)) ||
    url.hostname !== THREAD_HOST ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  try {
    const sessionId = decodeURIComponent(rawSegments[0]);
    if (!sessionId || sessionId.length > 256 || sessionId === '.' || sessionId === '..')
      return null;
    return sessionId;
  } catch {
    return null;
  }
}

export function createThreadDeepLinkController() {
  let navigate: ((sessionId: string) => void | Promise<void>) | undefined;
  let pendingSessionId: string | undefined;
  return {
    accept(value: string): boolean {
      const sessionId = parseNewCcThreadDeepLink(value);
      if (!sessionId) return false;
      if (navigate) void navigate(sessionId);
      else pendingSessionId = sessionId;
      return true;
    },
    acceptArguments(argv: readonly string[]): boolean {
      for (const argument of argv) {
        if (this.accept(argument)) return true;
      }
      return false;
    },
    bind(handler: (sessionId: string) => void | Promise<void>) {
      navigate = handler;
      if (!pendingSessionId) return;
      const sessionId = pendingSessionId;
      pendingSessionId = undefined;
      void handler(sessionId);
    },
  };
}
