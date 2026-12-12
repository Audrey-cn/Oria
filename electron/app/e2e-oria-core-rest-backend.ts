import { hasOriaEnvFlag } from '../shared/oria-env';
import type { OriaCoreRestBackendPort } from '../modules/oria-engine';

export function resolveE2EOriaCoreRestBackend(input: {
  useFakeGateway: boolean;
  isPackaged: boolean;
  env: NodeJS.ProcessEnv;
}): OriaCoreRestBackendPort | undefined {
  if (!input.useFakeGateway || input.isPackaged || !hasOriaEnvFlag('E2E', input.env)) {
    return undefined;
  }
  const rawBaseUrl = input.env.NEW_CC_E2E_ORIA_CORE_REST_BASE_URL?.trim();
  const token = input.env.NEW_CC_E2E_ORIA_CORE_REST_TOKEN?.trim();
  if (!rawBaseUrl || !token) return undefined;
  let endpoint: URL;
  try {
    endpoint = new URL(rawBaseUrl);
  } catch {
    return undefined;
  }
  if (
    endpoint.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname) ||
    endpoint.username ||
    endpoint.password ||
    (endpoint.pathname !== '/' && endpoint.pathname !== '') ||
    endpoint.search ||
    endpoint.hash
  ) {
    return undefined;
  }
  return {
    resolveEndpoint: async () => ({ baseUrl: endpoint.origin, token, redirect: 'error' }),
    stop: async () => undefined,
    close: async () => undefined,
  };
}
