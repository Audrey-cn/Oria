import { randomUUID } from 'node:crypto';
import type { VaultStreamRedactor } from '../secret-vault/redactor';

type Stream = { sessionId: string; redactor: VaultStreamRedactor };

/** Only the private runtime transport has access to these opaque, session-bound handles. */
export class VaultOutputStreams {
  private readonly streams = new Map<string, Stream>();

  private readonly executions = new Map<
    string,
    { sessionId: string; create: () => VaultStreamRedactor }
  >();

  capture(sessionId: string, create: () => VaultStreamRedactor): string {
    if (this.executions.size >= 1024) throw new Error('Too many active executions.');
    const executionId = randomUUID();
    this.executions.set(executionId, { sessionId, create });
    return executionId;
  }

  release(sessionId: string, executionId: unknown) {
    if (
      typeof executionId === 'string' &&
      this.executions.get(executionId)?.sessionId === sessionId
    ) {
      this.executions.delete(executionId);
    }
  }

  open(sessionId: string, create: () => VaultStreamRedactor, executionId?: unknown) {
    if (executionId !== undefined) {
      const grant = typeof executionId === 'string' ? this.executions.get(executionId) : undefined;
      if (!grant || grant.sessionId !== sessionId) throw new Error('Execution has ended.');
      create = grant.create;
    }
    if (this.streams.size >= 1024) throw new Error('Too many open output streams.');
    const streamId = randomUUID();
    this.streams.set(streamId, { sessionId, redactor: create() });
    return { streamId };
  }

  read(sessionId: string, params: Record<string, unknown>, close: boolean) {
    const id = params.streamId;
    const stream = typeof id === 'string' ? this.streams.get(id) : undefined;
    if (typeof id !== 'string' || !stream || stream.sessionId !== sessionId) {
      throw new Error('Output stream unavailable.');
    }
    if (close) {
      this.streams.delete(id);
      return { output: stream.redactor.flush() };
    }
    if (typeof params.text !== 'string' || params.text.length > 262144) {
      this.streams.delete(id);
      throw new Error('Invalid output chunk.');
    }
    return { output: stream.redactor.push(params.text) };
  }

  clear(sessionId?: string) {
    for (const collection of [this.streams, this.executions]) {
      if (sessionId === undefined) collection.clear();
      else
        for (const [id, entry] of collection) {
          if (entry.sessionId === sessionId) collection.delete(id);
        }
    }
  }
}
