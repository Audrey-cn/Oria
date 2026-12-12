export interface WorktreeTaskReadLease {
  release(): void;
}

export interface WorktreeTaskRemovalLease {
  hasReaders(): boolean;
  rollback(): void;
  complete(): void;
}

interface WorktreeTaskGateEntry {
  readers: number;
  removing: boolean;
  removalHolders: number;
  committedRemoval: boolean;
}

/**
 * Process-local linearization point between worktree-backed runtime startup and
 * task deletion. Durable removal state remains in the task journal.
 */
export class WorktreeTaskGate {
  private readonly entries = new Map<string, WorktreeTaskGateEntry>();

  acquireRead(bindingId: string): WorktreeTaskReadLease {
    const entry = this.entry(bindingId);
    if (entry.removing) throw new Error('Managed worktree is removing.');
    entry.readers += 1;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        entry.readers -= 1;
        this.deleteIdleEntry(bindingId, entry);
      },
    };
  }

  beginRemoval(bindingId: string): WorktreeTaskRemovalLease {
    const entry = this.entry(bindingId);
    entry.removing = true;
    entry.removalHolders += 1;
    let finalized = false;
    return {
      hasReaders: () => entry.readers > 0,
      rollback: () => {
        if (finalized) return;
        finalized = true;
        entry.removalHolders -= 1;
        if (entry.removalHolders === 0 && !entry.committedRemoval) entry.removing = false;
        this.deleteIdleEntry(bindingId, entry);
      },
      complete: () => {
        if (finalized) return;
        finalized = true;
        entry.removalHolders -= 1;
        entry.committedRemoval = true;
      },
    };
  }

  private entry(bindingId: string): WorktreeTaskGateEntry {
    const existing = this.entries.get(bindingId);
    if (existing) return existing;
    const created = {
      readers: 0,
      removing: false,
      removalHolders: 0,
      committedRemoval: false,
    };
    this.entries.set(bindingId, created);
    return created;
  }

  private deleteIdleEntry(bindingId: string, entry: WorktreeTaskGateEntry): void {
    if (!entry.removing && entry.readers === 0 && this.entries.get(bindingId) === entry) {
      this.entries.delete(bindingId);
    }
  }
}

let defaultGate: WorktreeTaskGate | undefined;

export function getDefaultWorktreeTaskGate(): WorktreeTaskGate {
  defaultGate ??= new WorktreeTaskGate();
  return defaultGate;
}

export function resetDefaultWorktreeTaskGateForTests(): void {
  defaultGate = undefined;
}
