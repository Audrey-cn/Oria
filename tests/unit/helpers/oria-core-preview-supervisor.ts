import type { OriaCoreSupervisorPort } from '../../../electron/modules/oria-engine/service-types';

/** These preview fixtures use a legacy gateway without negotiated event replay. */
export function createPreviewSupervisor(
  request: (...args: Parameters<OriaCoreSupervisorPort['request']>) => Promise<unknown>,
  onGatewayEvent: OriaCoreSupervisorPort['onGatewayEvent'] = () => () => undefined
): OriaCoreSupervisorPort {
  const getStatus: OriaCoreSupervisorPort['getStatus'] = () => ({
    state: 'ready',
    version: 'fixture-version',
    commit: 'fixture-commit',
  });
  return {
    start: async () => getStatus(),
    getStatus,
    request: request as OriaCoreSupervisorPort['request'],
    authorizeManagedWorktree: async () => {
      throw new Error('Unexpected worktree authorization for a projectless preview');
    },
    stop: async () => undefined,
    onGatewayEvent,
    onStatus: () => () => undefined,
  };
}
