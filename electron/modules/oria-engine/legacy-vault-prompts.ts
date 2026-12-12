/** Only the bundled stdio runtime advertises this on its blocking secret.request event. */
interface LegacyVaultPrompt {
  liveId: string;
  envVar: string;
  owners: Set<number>;
  expiresAt: number;
  submitting: boolean;
}

export class LegacyVaultPrompts {
  private readonly pending = new Map<string, Map<string, LegacyVaultPrompt>>();

  accept(
    sessionId: string,
    liveId: string,
    payload: Record<string, unknown>,
    owners: Set<number>
  ): boolean {
    const { request_id: id, env_var: envVar, metadata } = payload;
    if (
      typeof id !== 'string' ||
      !/^[a-f0-9]{8}$/.test(id) ||
      typeof envVar !== 'string' ||
      !/^[A-Z][A-Z0-9_]{0,127}$/.test(envVar) ||
      !metadata ||
      typeof metadata !== 'object' ||
      !('oria_vault' in metadata) ||
      metadata.oria_vault !== true
    )
      return false;
    const requests = this.pending.get(sessionId) ?? new Map<string, LegacyVaultPrompt>();
    const current = requests.get(id);
    if (current) return current.liveId === liveId && current.envVar === envVar;
    // _block("secret.request") waits up to five minutes; a dropped expiry event
    // must never leave a reusable acknowledgement in main.
    requests.set(id, {
      liveId,
      envVar,
      owners: new Set(owners),
      expiresAt: Date.now() + 300_000,
      submitting: false,
    });
    this.pending.set(sessionId, requests);
    return true;
  }

  async acknowledge(
    sessionId: string,
    liveId: string,
    id: string,
    envVar: string,
    owner: number,
    send: () => Promise<unknown>
  ): Promise<void> {
    const request = this.pending.get(sessionId)?.get(id);
    const expired = !!request && Date.now() >= request.expiresAt;
    if (expired) this.withdraw(sessionId, id);
    if (
      !request ||
      expired ||
      request.liveId !== liveId ||
      request.envVar !== envVar ||
      !request.owners.has(owner) ||
      request.submitting
    ) {
      throw new Error('This vault prompt is no longer available in this session.');
    }
    request.submitting = true;
    try {
      const receipt = await send();
      if (
        receipt &&
        typeof receipt === 'object' &&
        'status' in receipt &&
        receipt.status === 'expired'
      ) {
        this.withdraw(sessionId, id);
      }
      if (
        !receipt ||
        typeof receipt !== 'object' ||
        !('status' in receipt) ||
        receipt.status !== 'ok'
      ) {
        throw new Error('Oria Core did not acknowledge the vault grant.');
      }
      if (this.pending.get(sessionId)?.get(id) === request) this.withdraw(sessionId, id);
    } finally {
      request.submitting = false;
    }
  }

  withdraw(sessionId: string, id: unknown): void {
    const requests = this.pending.get(sessionId);
    if (typeof id === 'string') requests?.delete(id);
    if (!requests?.size) this.pending.delete(sessionId);
  }

  release(sessionId: string, owner: number): void {
    for (const [id, request] of this.pending.get(sessionId) ?? []) {
      request.owners.delete(owner);
      if (!request.owners.size) this.withdraw(sessionId, id);
    }
  }

  clear(sessionId?: string): void {
    if (sessionId === undefined) this.pending.clear();
    else this.pending.delete(sessionId);
  }
}
