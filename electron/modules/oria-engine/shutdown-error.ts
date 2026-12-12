/** Explicit terminal cancellation, distinct from a resumable maintenance stop or network failure. */
export class OriaCoreShutdownError extends Error {
  readonly code = 'ORIA_CORE_SHUTDOWN';

  constructor(message = 'Oria Core is shutting down') {
    super(message);
    this.name = 'OriaCoreShutdownError';
  }
}

/** A previously usable gateway connection ended. Never grants permission to resend. */
export class OriaCoreTransportClosedError extends Error {
  readonly code = 'ORIA_CORE_TRANSPORT_CLOSED';
}
