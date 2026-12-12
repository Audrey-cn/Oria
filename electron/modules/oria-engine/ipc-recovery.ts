import { RECOVERY_REPLY_V1, TRANSPORT_CLOSED_REPLY } from '../../shared/oria-core-ipc-protocol';
import { OriaCoreTransportClosedError } from './shutdown-error';

// A dropped socket during reattachment is an expected protocol outcome.
// Do not let Electron log an unhandled IPC failure, or turn a failed attach
// into an empty successful result. Domain and authorization errors propagate.
export const recoveryReply = async <T>(mode: unknown, operation: Promise<T>) => {
  try {
    return await operation;
  } catch (error) {
    if (mode === RECOVERY_REPLY_V1 && error instanceof OriaCoreTransportClosedError)
      return TRANSPORT_CLOSED_REPLY;
    throw error;
  }
};
