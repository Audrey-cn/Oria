import type { CliAgentRunInput, CliRoutingModel } from '../../preload-api/cli-agent-bot';

/** Approval posture is independent of the existing read/write permission mode. */
export type CliPermissionPosture = 'standard' | 'autonomous';
export type BotCliRunInput = CliAgentRunInput & {
  permissionPosture?: CliPermissionPosture;
  model?: CliRoutingModel;
  profile?: string | null;
};
