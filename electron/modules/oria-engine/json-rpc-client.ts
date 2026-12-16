import { profileVaultMethods } from './profile-vault-methods';
import { StringDecoder } from 'node:string_decoder';

import type { OriaCoreGatewayEvent, OriaCoreRpcMethod, JsonRpcErrorShape } from './protocol';

interface PendingRequest {
  method: OriaCoreRpcMethod;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeout: NodeJS.Timeout;
}

export interface OriaCoreServerRequest {
  readonly id: string;
  readonly method: string;
  readonly params: Record<string, unknown> & { session_id: string };
  respond(result: Record<string, unknown>): boolean;
}

const SERVER_REQUEST_ID = /^srq-[a-f0-9]{12}$/;

const MAX_EXPIRED_REQUEST_IDS = 1_024;

export class OriaCoreRpcTimeoutError extends Error {
  constructor(method: OriaCoreRpcMethod, timeoutMs: number) {
    super(`Oria Core JSON-RPC request ${method} timed out after ${timeoutMs}ms`);
    this.name = 'OriaCoreRpcTimeoutError';
  }
}

export class OriaCoreJsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message);
    this.name = 'OriaCoreJsonRpcError';
  }
}

export class OriaCoreJsonRpcClient {
  private readonly decoder = new StringDecoder('utf8');
  private readonly pending = new Map<number, PendingRequest>();
  private readonly eventListeners = new Set<(event: OriaCoreGatewayEvent) => void>();
  private serverRequestHandler?: (request: OriaCoreServerRequest) => boolean;
  private readonly expiredRequestIds = new Set<number>();
  private readonly requestTimeoutMs: number;
  private readonly maxFrameBytes: number;
  private buffer = '';
  private nextId = 1;
  private closedError: Error | null = null;

  constructor(
    private readonly input: {
      writeLine(line: string): void;
      requestTimeoutMs?: number;
      maxFrameBytes?: number;
      onClose?: () => void;
    }
  ) {
    this.requestTimeoutMs = input.requestTimeoutMs ?? 30_000;
    this.maxFrameBytes = input.maxFrameBytes ?? 4 * 1024 * 1024;
    if (this.requestTimeoutMs <= 0) throw new Error('requestTimeoutMs must be positive');
    if (this.maxFrameBytes <= 0) throw new Error('maxFrameBytes must be positive');
  }

  request<T>(
    method: OriaCoreRpcMethod,
    params: Record<string, unknown>,
    timeoutMs = this.requestTimeoutMs
  ): Promise<T> {
    if (this.closedError) {
      return Promise.reject(
        new Error(`Oria Core JSON-RPC client is closed: ${this.closedError.message}`)
      );
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        this.expiredRequestIds.add(id);
        if (this.expiredRequestIds.size > MAX_EXPIRED_REQUEST_IDS) {
          const oldest = this.expiredRequestIds.values().next().value;
          if (typeof oldest === 'number') this.expiredRequestIds.delete(oldest);
        }
        reject(new OriaCoreRpcTimeoutError(method, timeoutMs));
      }, timeoutMs);
      timeout.unref?.();
      this.pending.set(id, {
        method,
        resolve: (value) => resolve(value as T),
        reject,
        timeout,
      });

      try {
        this.input.writeLine(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timeout);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  acceptStdoutChunk(chunk: Buffer | string): void {
    if (this.closedError) return;
    this.buffer += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);

    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const frame = this.buffer.slice(0, newlineIndex).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (Buffer.byteLength(frame, 'utf8') > this.maxFrameBytes) {
        this.close(new Error(`Oria Core JSON-RPC frame exceeds ${this.maxFrameBytes} bytes`));
        return;
      }
      if (frame.trim()) this.acceptMessage(frame);
      if (this.closedError) return;
      newlineIndex = this.buffer.indexOf('\n');
    }

    if (Buffer.byteLength(this.buffer, 'utf8') > this.maxFrameBytes) {
      this.close(new Error(`Oria Core JSON-RPC frame exceeds ${this.maxFrameBytes} bytes`));
    }
  }

  close(error: Error): void {
    if (this.closedError) return;
    this.closedError = error;
    this.buffer = '';
    this.expiredRequestIds.clear();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
    this.input.onClose?.();
  }

  onEvent(listener: (event: OriaCoreGatewayEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onServerRequest(handler: (request: OriaCoreServerRequest) => boolean): () => void {
    this.serverRequestHandler = handler;
    return () => {
      if (this.serverRequestHandler === handler) this.serverRequestHandler = undefined;
    };
  }

  replayServerRequests(sessionId: string, snapshot: unknown): void {
    if (this.closedError || !Array.isArray(snapshot)) return;
    for (const entry of snapshot) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof entry.id !== 'string' ||
        !SERVER_REQUEST_ID.test(entry.id) ||
        typeof entry.method !== 'string' ||
        entry.method.startsWith('oria.vault.') ||
        entry.method === 'oria.queue.context' ||
        entry.method === 'preview.act' ||
        entry.params?.session_id !== sessionId
      )
        continue;
      this.acceptServerRequest(entry.id, entry, false);
    }
  }

  private acceptServerRequest(
    id: string,
    message: Record<string, unknown>,
    declineUnsupported = true
  ): void {
    const params = message.params;
    if (
      typeof message.method !== 'string' ||
      !message.method ||
      !params ||
      typeof params !== 'object' ||
      Array.isArray(params) ||
      (profileVaultMethods.has(message.method)
        ? 'session_id' in params
        : !('session_id' in params) ||
          typeof params.session_id !== 'string' ||
          !params.session_id) ||
      'error' in message ||
      'result' in message
    ) {
      if (declineUnsupported) this.close(new Error('Invalid Oria Core JSON-RPC server request'));
      return;
    }

    let answered = false;
    const send = (response: { result: Record<string, unknown> } | { error: JsonRpcErrorShape }) => {
      if (answered || this.closedError) return false;
      answered = true;
      try {
        this.input.writeLine(JSON.stringify({ jsonrpc: '2.0', id, ...response }) + '\n');
        return true;
      } catch {
        this.close(new Error('Could not respond to Oria Engine server request'));
        return false;
      }
    };
    const handled = this.serverRequestHandler?.({
      id,
      method: message.method,
      params: { session_id: '', ...params } as OriaCoreServerRequest['params'],
      respond: (result) => send({ result }),
    });
    if (!handled && declineUnsupported)
      send({ error: { code: -32601, message: 'Unsupported server request' } });
  }

  /** A complete text frame, already size-checked by the WebSocket receiver. */
  acceptMessage(frame: string): void {
    if (this.closedError) return;
    let envelope: unknown;
    try {
      envelope = JSON.parse(frame);
    } catch {
      // Parser errors can quote private reverse-RPC credentials, including partial values.
      this.close(new Error('Invalid JSON from Oria Engine'));
      return;
    }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      this.close(new Error('Invalid Oria Core JSON-RPC envelope'));
      return;
    }
    const message = envelope as Record<string, unknown>;
    if (message.jsonrpc !== '2.0') {
      this.close(new Error('Invalid Oria Core JSON-RPC version'));
      return;
    }

    if (typeof message.id === 'string' && SERVER_REQUEST_ID.test(message.id)) {
      this.acceptServerRequest(message.id, message);
      return;
    }

    if (message.method === 'event') {
      this.acceptEvent(message.params);
      return;
    }

    if (typeof message.id !== 'number' || !Number.isSafeInteger(message.id)) {
      this.close(new Error('Invalid Oria Core JSON-RPC response id'));
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) {
      if (this.expiredRequestIds.delete(message.id)) return;
      this.close(new Error(`Unknown response id from Oria Engine: ${message.id}`));
      return;
    }
    this.pending.delete(message.id);
    clearTimeout(pending.timeout);

    if ('error' in message) {
      const error = this.parseError(message.error);
      pending.reject(error);
      return;
    }
    if (!('result' in message)) {
      pending.reject(new Error(`Oria Core JSON-RPC response ${message.id} has no result or error`));
      return;
    }
    pending.resolve(message.result);
  }

  private acceptEvent(value: unknown): void {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      this.close(new Error('Invalid Oria Engine event params'));
      return;
    }
    const params = value as Record<string, unknown>;
    if (typeof params.type !== 'string' || !params.type) {
      this.close(new Error('Invalid Oria Engine event type'));
      return;
    }
    if ('session_id' in params && typeof params.session_id !== 'string') {
      this.close(new Error('Invalid Oria Engine event session_id'));
      return;
    }
    const event: OriaCoreGatewayEvent = {
      type: params.type,
      payload: params.payload,
      ...(typeof params.session_id === 'string' ? { session_id: params.session_id } : {}),
      // Ordering metadata belongs to the notification envelope, independently
      // of similarly named application payload fields. Zero is also valid.
      ...('seq' in params ? { seq: params.seq } : {}),
      ...('replay_epoch' in params ? { replay_epoch: params.replay_epoch } : {}),
      ...('authority_epoch' in params ? { authority_epoch: params.authority_epoch } : {}),
      ...(typeof params.execution_generation === 'number' &&
      Number.isSafeInteger(params.execution_generation) &&
      params.execution_generation > 0
        ? { execution_generation: params.execution_generation }
        : {}),
    };
    for (const listener of [...this.eventListeners]) listener(event);
  }

  private parseError(value: unknown): OriaCoreJsonRpcError {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return new OriaCoreJsonRpcError(-32603, 'Malformed Oria Core JSON-RPC error');
    }
    const error = value as Partial<JsonRpcErrorShape>;
    return new OriaCoreJsonRpcError(
      typeof error.code === 'number' ? error.code : -32603,
      typeof error.message === 'string' ? error.message : 'Oria Core JSON-RPC error',
      error.data
    );
  }
}

export type { OriaCoreGatewayEvent, OriaCoreRpcMethod } from './protocol';
