import { describe, expect, it } from 'vitest';
import { WorktreeTaskGate } from '../../electron/modules/worktree/task-gate';

describe('WorktreeTaskGate', () => {
  it('linearizes readers against removal and supports an explicit rollback', () => {
    const gate = new WorktreeTaskGate();
    const reader = gate.acquireRead('binding-1');

    const removal = gate.beginRemoval('binding-1');

    expect(removal.hasReaders()).toBe(true);
    expect(() => gate.acquireRead('binding-1')).toThrow(/removing/i);

    reader.release();
    expect(removal.hasReaders()).toBe(false);
    removal.rollback();

    const nextReader = gate.acquireRead('binding-1');
    nextReader.release();
  });

  it('keeps a completed removal closed to late readers that resolved before deletion', () => {
    const gate = new WorktreeTaskGate();
    const removal = gate.beginRemoval('binding-1');

    removal.complete();

    expect(() => gate.acquireRead('binding-1')).toThrow(/removing/i);
  });

  it('does not reopen while another removal holder still owns the fence', () => {
    const gate = new WorktreeTaskGate();
    const firstRemoval = gate.beginRemoval('binding-1');
    const secondRemoval = gate.beginRemoval('binding-1');

    secondRemoval.rollback();
    expect(() => gate.acquireRead('binding-1')).toThrow(/removing/i);

    firstRemoval.rollback();
    const reader = gate.acquireRead('binding-1');
    reader.release();
  });
});
