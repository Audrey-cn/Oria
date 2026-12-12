/** A service operation lost its authority while awaiting work for this renderer. */
export class OriaCoreOwnerReleasedError extends Error {
  constructor(readonly ownerId: number) {
    super(`Renderer ${ownerId} authority was invalidated after release`);
    this.name = 'OriaCoreOwnerReleasedError';
  }
}
