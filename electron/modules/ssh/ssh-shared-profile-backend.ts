import { normalizeSshEngineProfile, type SshEngineAttachment } from './ssh-engine-attach';

export interface SharedSshProfile {
  baseUrl: string;
  instanceId: string;
  mintTicket(): Promise<string>;
  profile: string;
  sharedRemote: true;
}

const ROSTER_TTL_MS = 30_000;

/** Own one pool per authenticated SSH connection. Replace it when that connection changes. */
export function createSharedSshProfileBackend<T extends SshEngineAttachment>(
  openBackend: () => Promise<T>,
  listProfiles: (backend: T) => Promise<readonly string[]>
) {
  let backend: Promise<T> | undefined;
  let roster: Promise<Set<string>> | undefined;
  let rosterExpiresAt = 0;
  let detached = false;
  let closing: Promise<void> | undefined;

  function assertAttached(): void {
    if (detached) throw new Error('Shared SSH profile backend was detached.');
  }

  return {
    async resolve(profile?: string): Promise<SharedSshProfile> {
      const name = normalizeSshEngineProfile(profile);
      assertAttached();
      backend ??= Promise.resolve()
        .then(openBackend)
        .catch((error) => {
          backend = undefined;
          throw error;
        });
      const shared = await backend;
      assertAttached();
      if (!roster || performance.now() >= rosterExpiresAt) {
        rosterExpiresAt = Infinity;
        roster = Promise.resolve()
          .then(() => listProfiles(shared))
          .then((names) => {
            rosterExpiresAt = performance.now() + ROSTER_TTL_MS;
            return new Set(names.map((entry) => normalizeSshEngineProfile(entry)));
          })
          .catch((error) => {
            roster = undefined;
            throw error;
          });
      }
      const names = await roster;
      assertAttached();
      if (!names.has(name)) throw new Error('The shared Oria gateway does not serve this profile.');
      return {
        baseUrl: shared.baseUrl,
        instanceId: shared.instanceId,
        profile: name,
        sharedRemote: true,
        async mintTicket() {
          assertAttached();
          return shared.mintTicket(name);
        },
      };
    },
    detach(): Promise<void> {
      detached = true;
      return (closing ??= (backend ?? Promise.resolve(undefined)).then(
        (shared) => shared?.detach(),
        () => undefined
      ));
    },
  };
}
