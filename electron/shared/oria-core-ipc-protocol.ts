/** Desktop IPC only. Gateway and application versions evolve independently. */
export interface OriaCoreIpcProtocol {
  readonly version: number;
  readonly capabilities: {
    readonly nullableSessionListProfile?: boolean;
    readonly promptReceipt?: boolean;
    readonly resolveUnknownPrompt?: boolean;
  };
}

// V1 always supports the explicit 'default' alias. Additive features must be
// negotiated individually. Breaking changes require a new protocol version.
export const ORIA_CORE_IPC_PROTOCOL = {
  version: 1,
  capabilities: {
    nullableSessionListProfile: true,
    promptReceipt: true,
    resolveUnknownPrompt: true,
  },
} as const satisfies OriaCoreIpcProtocol;

// Optional trailing argument on recovery reads. Old main processes ignore it.
// Without the opt-in, old preloads must still get a rejection, never a fake success.
export const RECOVERY_REPLY_V1 = 'oria:recovery-reply:v1';
export const TRANSPORT_CLOSED_REPLY = { oriaRecovery: 'transport-closed' } as const;
