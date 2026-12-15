export interface BotNameProfile {
  profile: string | null;
  name: string;
  isDefault?: boolean;
}

export interface BotNameResolverOptions {
  /** Reads the Oria Core profile roster; may reject or hang. */
  loadProfiles(): Promise<readonly BotNameProfile[] | undefined>;
  /** Hook for roster changes; the returned function unsubscribes. */
  onProfilesChanged?(listener: () => void): () => void;
  timeoutMs?: number;
  defaultName?: string;
}

const DEFAULT_TIMEOUT_MS = 300;

/**
 * Resolves a task's botId to the Bot's display name in the main process. The roster is
 * cached and refreshed when profiles change. A lookup never delays a notification for
 * more than `timeoutMs`; on failure the id itself is the fallback.
 */
export function createBotNameResolver(options: BotNameResolverOptions) {
  const defaultName = options.defaultName ?? 'Oria';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let cache: Map<string, string> | undefined;
  let inflight: Promise<void> | undefined;

  const refresh = (): Promise<void> => {
    inflight ??= options
      .loadProfiles()
      .then((profiles) => {
        if (!profiles) return;
        const next = new Map<string, string>();
        for (const entry of profiles) {
          const name = entry.name?.trim();
          if (!name) continue;
          next.set(entry.isDefault || entry.profile === null ? 'default' : entry.profile, name);
        }
        cache = next;
      })
      .catch(() => undefined)
      .finally(() => {
        inflight = undefined;
      });
    return inflight;
  };
  const unsubscribe = options.onProfilesChanged?.(() => {
    cache = undefined;
  });

  const key = (botId: string) => botId.replace(/^bot:/, '') || 'default';
  const fallback = (botId: string) => (key(botId) === 'default' ? defaultName : key(botId));

  return {
    async resolve(botId: string): Promise<string> {
      const id = key(botId);
      if (!cache) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          refresh(),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
          }),
        ]);
        clearTimeout(timer);
      }
      return cache?.get(id) ?? fallback(botId);
    },
    dispose(): void {
      unsubscribe?.();
    },
  };
}
