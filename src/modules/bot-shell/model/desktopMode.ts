// A tunnel can outlive its viewer. Only authenticated RFB clients contribute
// to screen state, and another window must verify its own connection.
const clients = new Map<object, { url: string; viewOnly: boolean }>();
const listeners = new Set<() => void>();
export function subscribeDesktopMode(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function publishDesktopMode(url: string, client: object, viewOnly?: boolean) {
  if (viewOnly === undefined) clients.delete(client);
  else clients.set(client, { url, viewOnly });
  for (const listener of listeners) listener();
}
export function getDesktopMode(url?: string) {
  let viewing = false;
  for (const client of clients.values()) {
    if (client.url !== url) continue;
    if (!client.viewOnly) return 'human control';
    viewing = true;
  }
  return viewing ? 'view only' : undefined;
}
