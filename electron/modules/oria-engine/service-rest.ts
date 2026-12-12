import {
  createOriaCoreRestClient,
  OriaCoreRestError,
  type OriaCoreRestRequestOptions,
} from './rest-client';
import type { OriaCoreRestBackendPort } from './service-types';

export type OriaCoreHubRestRequest = <T>(
  path: string,
  options?: OriaCoreRestRequestOptions
) => Promise<T>;

// Closed list of side-effect-free startup reads. In particular, OAuth flows,
// secret reveal, skill installation and task execution never enter this path.
const RECOVERABLE_READS = new Set([
  '/api/config',
  '/api/cron/jobs',
  '/api/learning/graph',
  '/api/mcp/catalog',
  '/api/mcp/servers',
  '/api/memory',
  '/api/skills',
  '/api/skills/hub/sources',
  '/api/tools/terminal/backends',
  '/api/tools/toolsets',
]);

export function createOriaCoreHubRestRequest(
  restBackend: OriaCoreRestBackendPort | undefined
): OriaCoreHubRestRequest {
  const hubRest = async <T>(path: string, options: OriaCoreRestRequestOptions = {}): Promise<T> => {
    if (!restBackend) {
      throw new Error('Oria Core capability hub inventory is not available in this shell');
    }
    const bodyProfile =
      options.body && typeof options.body === 'object' && 'profile' in options.body
        ? options.body.profile
        : undefined;
    const profile =
      options.profile ??
      new URL(path, 'http://localhost').searchParams.get('profile') ??
      (typeof bodyProfile === 'string' ? bodyProfile : undefined);
    const send = async () => {
      restBackend.shutdownSignal?.throwIfAborted();
      const endpoint = await restBackend.resolveEndpoint(profile);
      endpoint.assertCurrent?.();
      const scoped =
        endpoint.tokenHeader && /^\/api\/cron\/jobs(?:[/?]|$)/.test(path)
          ? { ...options, profile: profile ?? 'default' }
          : options;
      return createOriaCoreRestClient({
        ...endpoint,
        shutdownSignal: restBackend.shutdownSignal,
      }).request<T>(path, scoped);
    };
    try {
      return await send();
    } catch (error) {
      // A cold or restarted gateway may close the first inventory connection.
      // Re-resolve the same profile for a fresh single-use ticket. Never replay writes.
      if (
        !(error instanceof OriaCoreRestError && error.transientTransport) ||
        (options.method ?? 'GET') !== 'GET' ||
        options.body !== undefined ||
        !RECOVERABLE_READS.has(path.split('?')[0])
      )
        throw error;
      return send();
    }
  };
  return hubRest;
}
