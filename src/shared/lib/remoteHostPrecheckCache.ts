type SshApi = NonNullable<Window['electronAPI']['ssh']>;
type SavedConnection = Awaited<ReturnType<SshApi['list']>>['connections'][number];
type RemoteHealth = Awaited<ReturnType<SshApi['getHealthStatus']>>;
type DiscoveredHosts = Awaited<ReturnType<NonNullable<SshApi['discoverLocalHosts']>>>;

interface RemoteHostPrecheck {
  connections: SavedConnection[];
  healthById: Readonly<Record<string, RemoteHealth | undefined>>;
  discoveredHosts: DiscoveredHosts | undefined;
  checkedAt: number;
}

const TTL_MS = 30_000;
const HOST_LIMIT = 3;

let cached: RemoteHostPrecheck | undefined;
let inFlight: Promise<void> | undefined;

export function getCachedRemoteHostPrecheck(): RemoteHostPrecheck | undefined {
  return cached && Date.now() - cached.checkedAt < TTL_MS ? cached : undefined;
}

export function invalidateRemoteHostPrecheckCache(): void {
  cached = undefined;
  inFlight = undefined;
}

export function precheckBoundRemoteHosts(): Promise<void> {
  if (inFlight) return inFlight;
  const ssh = typeof window === 'undefined' ? undefined : window.electronAPI?.ssh;
  if (!ssh?.list || getCachedRemoteHostPrecheck()) return Promise.resolve();

  const operation = Promise.resolve()
    .then(async () => {
      const result = await ssh.list();
      if (inFlight !== operation || !Array.isArray(result?.connections)) return;
      const { connections } = result;
      const [healthResults, discovery] = await Promise.all([
        Promise.allSettled(
          connections.slice(0, HOST_LIMIT).map(async ({ id }) => {
            return [id, await ssh.getHealthStatus(id)] as const;
          })
        ),
        connections.length
          ? Promise.resolve()
              .then(() => ssh.discoverLocalHosts?.())
              .catch(() => undefined)
          : undefined,
      ]);
      if (inFlight !== operation) return;
      cached = {
        connections,
        healthById: Object.fromEntries(
          healthResults.flatMap((health) => (health.status === 'fulfilled' ? [health.value] : []))
        ),
        discoveredHosts: discovery,
        checkedAt: Date.now(),
      };
    })
    .catch(() => {
      // SSH can be disabled or unavailable during boot.
    })
    .finally(() => {
      if (inFlight === operation) inFlight = undefined;
    });
  inFlight = operation;
  return operation;
}
