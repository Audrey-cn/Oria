import type { GatedOriaCoreRuntimeService, OriaCoreRuntimeService } from './service-types';
import { OriaCoreOwnerReleasedError } from './owner-release';

export interface InitializationStatusPort {
  status(): Promise<{ initialized: boolean }>;
}
const calls = new WeakMap<GatedOriaCoreRuntimeService, Set<Promise<unknown>>>();

/** Caller must close the gate first. Existing JavaScript continuations must finish before stopping children. */
export async function waitForOriaCoreCalls(service: GatedOriaCoreRuntimeService): Promise<void> {
  const pending = calls.get(service);
  while (pending?.size) await Promise.allSettled([...pending]);
}

/**
 * Guard the complete service surface, including lazy REST reads and maintenance
 * spawns. The gate turns every non-passive method async — including the sync cwd
 * accessors, which is why the returned surface is `GatedOriaCoreRuntimeService`
 * (R9N-D01: callers must await those before fs/path use).
 */
export function gateOriaCoreInitialization(
  service: OriaCoreRuntimeService,
  initialization: InitializationStatusPort
): GatedOriaCoreRuntimeService {
  const pending = new Set<Promise<unknown>>();
  // An owner-scoped method takes its numeric owner id first. The service only
  // sees a call after status() resolves, so its own generation check cannot
  // catch a release that crossed this await.
  const ownerTokens = new Map<number, symbol>();
  const passive = new Set([
    'getStatus',
    'onStatus',
    'onEvent',
    'subscribeIpcEvents',
    'onProfilesChanged',
    'shutdown',
    'stopLocalDaemon',
  ]);
  const gated = new Proxy(service, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      if (passive.has(String(property))) return value.bind(target);
      return (...args: unknown[]) => {
        const operation = (async () => {
          const ownerId = typeof args[0] === 'number' ? args[0] : undefined;
          if (property === 'releaseOwner' && ownerId !== undefined) {
            // Revocation must start immediately even with the gate closed.
            // Keep the cleanup promise in the same drain as all other calls.
            ownerTokens.delete(ownerId);
            return target.releaseOwner(ownerId);
          }
          const token = ownerId === undefined ? undefined : (ownerTokens.get(ownerId) ?? Symbol());
          if (ownerId !== undefined && token !== undefined) ownerTokens.set(ownerId, token);
          const { initialized } = await initialization.status();
          if (ownerId !== undefined && ownerTokens.get(ownerId) !== token) {
            throw new OriaCoreOwnerReleasedError(ownerId);
          }
          if (!initialized) {
            if (property === 'initialize') return target.getStatus();
            throw new Error('ORIA_CORE_INITIALIZATION_REQUIRED');
          }
          return value.apply(target, args);
        })();
        pending.add(operation);
        const settled = () => pending.delete(operation);
        void operation.then(settled, settled);
        return operation;
      };
    },
  });
  // The proxy wraps the sync accessors into async ones; the cast records that.
  const gatedService = gated as unknown as GatedOriaCoreRuntimeService;
  calls.set(gatedService, pending);
  return gatedService;
}
