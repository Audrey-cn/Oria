// These are native app identifiers. Never read a credential file, a secret or a
// profile's settings to populate this build-time allowlist. The one exception is
// Google's installed-app client secret: Google documents it as non-confidential
// for desktop apps and its token endpoint can require it alongside PKCE. It is
// optional, main-process only, and never logged or sent to a renderer.
const clientIdPatterns = {
  ORIA_GOOGLE_DESKTOP_CLIENT_ID: /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/,
  ORIA_GOOGLE_DESKTOP_CLIENT_SECRET: /^GOCSPX-[A-Za-z0-9_-]{28}$/,
  ORIA_GITHUB_DESKTOP_CLIENT_ID: /^(?:Ov23li[A-Za-z0-9]{14}|[a-fA-F0-9]{20})$/,
  ORIA_X_DESKTOP_CLIENT_ID: /^[a-zA-Z0-9_-]{16,96}$/,
  ORIA_MICROSOFT_DESKTOP_CLIENT_ID:
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
};

export function publicDesktopClientIds(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const ids: NodeJS.ProcessEnv = {};
  for (const [name, pattern] of Object.entries(clientIdPatterns)) {
    const id = source[name];
    if (typeof id !== 'string' || !pattern.test(id)) continue;
    // Keep the same non-nil UUID and canonical casing as the Graph runtime.
    if (name === 'ORIA_MICROSOFT_DESKTOP_CLIENT_ID') {
      if (id !== '00000000-0000-0000-0000-000000000000') ids[name] = id.toLowerCase();
    } else ids[name] = id;
  }
  // A secret without its client ID is meaningless; never embed it alone.
  if (!ids.ORIA_GOOGLE_DESKTOP_CLIENT_ID) delete ids.ORIA_GOOGLE_DESKTOP_CLIENT_SECRET;
  return ids;
}

declare const __ORIA_DESKTOP_CLIENT_IDS__: NodeJS.ProcessEnv;

export function resolveDesktopClientIds(
  source: NodeJS.ProcessEnv,
  isPackaged: boolean
): NodeJS.ProcessEnv {
  if (!isPackaged) return publicDesktopClientIds(source);
  // Packaged installs pin the publisher's selection, including an omitted ID.
  // Standalone Node tests and tools have no electron-vite build definitions.
  return typeof __ORIA_DESKTOP_CLIENT_IDS__ === 'undefined'
    ? {}
    : publicDesktopClientIds(__ORIA_DESKTOP_CLIENT_IDS__);
}
