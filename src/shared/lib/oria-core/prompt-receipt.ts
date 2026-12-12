import { ORIA_CORE_IPC_PROTOCOL } from '../../../../electron/shared/oria-core-ipc-protocol';
import { mapOriaCoreComposerError } from './composer-errors';

type Bridge = Pick<ElectronAPI['oriaCore'], 'submitPrompt' | 'getPromptReceipt' | 'getIpcProtocol'>;
type Prompt = Parameters<Bridge['submitPrompt']>[0] & { submissionId: string };
type Disposition = 'active' | 'completed';

type Capabilities = Awaited<ReturnType<NonNullable<Bridge['getIpcProtocol']>>>['capabilities'];
const capabilitiesByBridge = new WeakMap<Bridge, Promise<Capabilities>>();
const receiptListeners = new WeakMap<Bridge, Set<(sessionId: string) => void>>();

// An exact send lookup may discover a blocked queue after its notice mounted.
// Share only an invalidation. Control still requires a fresh session lookup.
export function onPromptReceiptUnknown(api: Bridge, listener: (sessionId: string) => void) {
  const listeners = receiptListeners.get(api) ?? new Set();
  listeners.add(listener);
  receiptListeners.set(api, listeners);
  return () => listeners.delete(listener);
}

function notifyUnknown(api: Bridge, sessionId: string) {
  receiptListeners.get(api)?.forEach((listener) => listener(sessionId));
}

// The preload may have reloaded against an older main process. Only cache a
// successful handshake, never an IPC outage or the result of a gateway probe.
export async function hasPromptReceiptAccess(api: Bridge, control = false) {
  if (!api.getPromptReceipt) return false;
  if (!api.getIpcProtocol) return true;
  let pending = capabilitiesByBridge.get(api);
  if (!pending) {
    pending = api.getIpcProtocol().then((protocol) => {
      if (protocol?.version !== ORIA_CORE_IPC_PROTOCOL.version || !protocol.capabilities)
        throw new Error('ORIA_CORE_IPC_PROTOCOL_MISMATCH');
      return protocol.capabilities;
    });
    capabilitiesByBridge.set(api, pending);
  }
  try {
    const granted = await pending;
    return granted.promptReceipt === true && (!control || granted.resolveUnknownPrompt === true);
  } catch (cause) {
    if (capabilitiesByBridge.get(api) === pending) capabilitiesByBridge.delete(api);
    throw cause;
  }
}

export function isUnconfirmedPrompt(cause: unknown) {
  const { kind } = mapOriaCoreComposerError(cause);
  const message = cause instanceof Error ? cause.message : String(cause);
  return (
    kind === 'connectionLost' ||
    kind === 'requestTimeout' ||
    /(?:^|: )(?:Oria Engine WebSocket closed.*|Gateway socket is closed|Oria Core JSON-RPC client is closed|(?:submit )?acknowledgement lost|ECONNRESET|ETIMEDOUT)$/i.test(
      message
    ) ||
    /(?:^|: )(?:ORIA_CORE_ADMISSION_UNKNOWN|admission_conflict|ERR_IPC_CHANNEL_CLOSED)$/i.test(
      message
    )
  );
}

function disposition(receipt: unknown): Disposition {
  if (receipt && typeof receipt === 'object' && 'status' in receipt) {
    if (
      receipt.status === 'queued' ||
      receipt.status === 'started' ||
      receipt.status === 'streaming'
    )
      return 'active';
    if (receipt.status === 'terminal') {
      if ('outcome' in receipt && receipt.outcome === 'completed') return 'completed';
      throw new Error('ORIA_CORE_ADMISSION_ENDED');
    }
  }
  throw new Error('ORIA_CORE_ADMISSION_UNKNOWN');
}

// A failed read is inconclusive. Only a scoped negative or a legacy bridge can
// fall through to the user's explicit retry, always with the original input ID.
async function lookup(api: Bridge, { sessionId, submissionId }: Prompt) {
  if (!api.getPromptReceipt) return null;
  let receipt;
  try {
    if (!(await hasPromptReceiptAccess(api))) return null;
    receipt = await api.getPromptReceipt({ sessionId, submissionId });
  } catch {
    notifyUnknown(api, sessionId);
    throw new Error('ORIA_CORE_ADMISSION_UNKNOWN');
  }
  if (receipt === null) return null;
  if (receipt?.submissionId !== submissionId) throw new Error('ORIA_CORE_ADMISSION_UNKNOWN');
  if (receipt.status === 'unknown') notifyUnknown(api, sessionId);
  return receipt.status === 'absent' ? null : disposition(receipt);
}

export async function submitWithReceipt(
  api: Bridge,
  prompt: Prompt,
  retry: boolean,
  stillCurrent: () => boolean
): Promise<Disposition> {
  if (retry && api.getPromptReceipt) {
    const existing = await lookup(api, prompt);
    if (existing) return existing;
    if (!stillCurrent()) throw new Error('ORIA_CORE_ADMISSION_UNKNOWN');
  }
  let result: { accepted: boolean; receipt?: unknown };
  try {
    result = await api.submitPrompt(prompt);
  } catch (cause) {
    if (
      cause instanceof Error &&
      /(?:^|: )(?:admission_conflict|ORIA_CORE_ADMISSION_MISMATCH)$/.test(cause.message)
    )
      throw new Error('ORIA_CORE_ADMISSION_MISMATCH');
    if (!isUnconfirmedPrompt(cause) || !api.getPromptReceipt) throw cause;
    const recovered = await lookup(api, prompt);
    if (recovered) return recovered;
    throw new Error('ORIA_CORE_ADMISSION_UNKNOWN');
  }
  if (result?.accepted === false) throw new Error('Oria Core did not accept the prompt.');
  if (result?.accepted !== true) throw new Error('ORIA_CORE_ADMISSION_UNKNOWN');
  const receipt = 'status' in result ? result : result.receipt;
  return receipt == null ? 'active' : disposition(receipt);
}
