import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isTransientSessionRead, readWorkbenchSnapshot } from '../model/workbenchSessionReads';

import type {
  OriaCoreGoalCommandReceiptView,
  OriaCoreGoalSetReceiptView,
  OriaCoreGoalSnapshotView,
} from '../model/types';

export interface OriaCoreGoalTarget {
  sessionId: string;
}

export interface OriaCoreGoalAuthorityPorts {
  getGoalStatus(input: { sessionId: string }): Promise<OriaCoreGoalCommandReceiptView>;
  setGoal(input: { sessionId: string; objective: string }): Promise<OriaCoreGoalSetReceiptView>;
  draftGoal(input: { sessionId: string; objective: string }): Promise<OriaCoreGoalSetReceiptView>;
  pauseGoal(input: { sessionId: string }): Promise<OriaCoreGoalCommandReceiptView>;
  resumeGoal(input: { sessionId: string }): Promise<OriaCoreGoalCommandReceiptView>;
  clearGoal(input: { sessionId: string }): Promise<OriaCoreGoalCommandReceiptView>;
  reportError(message: string | null): void;
}

export type OriaCoreGoalPendingAction = 'refresh' | 'set' | 'pause' | 'resume' | 'clear';

function targetKey(target: OriaCoreGoalTarget): string {
  return target.sessionId;
}

function messageFrom(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function isLikelyGoalIntent(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith('/')) return false;
  return (
    /^(goal|objective|target)\s*[:：]/i.test(trimmed) ||
    /^目标\s*[:：]/.test(trimmed) ||
    /\b(as|our|the)\s+goal\b/i.test(trimmed)
  );
}

export class OriaCoreGoalAuthority {
  private readonly snapshots = new Map<string, OriaCoreGoalSnapshotView | null>();
  private readonly generations = new Map<string, number>();

  constructor(
    private readonly ports: OriaCoreGoalAuthorityPorts,
    private readonly onSnapshot: (
      target: OriaCoreGoalTarget,
      snapshot: OriaCoreGoalSnapshotView | null
    ) => void = () => undefined
  ) {}

  getSnapshot(target: OriaCoreGoalTarget): OriaCoreGoalSnapshotView | null {
    return this.snapshots.get(targetKey(target)) ?? null;
  }

  async refresh(target: OriaCoreGoalTarget, backgroundCurrent?: () => boolean): Promise<boolean> {
    const generation = this.begin(target);
    const isCurrent = () => this.isCurrent(target, generation) && (backgroundCurrent?.() ?? true);
    const read = () => this.ports.getGoalStatus({ sessionId: target.sessionId });
    try {
      const receipt = backgroundCurrent
        ? await readWorkbenchSnapshot(read, isCurrent, target.sessionId)
        : await read();
      if (!isCurrent()) return false;
      this.commit(target, receipt.goal);
      return true;
    } catch (cause) {
      if (isCurrent() && !(backgroundCurrent && isTransientSessionRead(cause, target.sessionId)))
        this.ports.reportError(messageFrom(cause));
      return false;
    }
  }

  async set(target: OriaCoreGoalTarget, objective: string): Promise<string | null> {
    const trimmed = objective.trim();
    if (!trimmed) return null;
    const receipt = await this.mutate(target, () =>
      this.ports.setGoal({ sessionId: target.sessionId, objective: trimmed })
    );
    return receipt && 'kickoffPrompt' in receipt ? receipt.kickoffPrompt : null;
  }

  async draft(target: OriaCoreGoalTarget, objective: string): Promise<string | null> {
    const trimmed = objective.trim();
    if (!trimmed) return null;
    const receipt = await this.mutate(target, () =>
      this.ports.draftGoal({ sessionId: target.sessionId, objective: trimmed })
    );
    return receipt && 'kickoffPrompt' in receipt ? receipt.kickoffPrompt : null;
  }

  async pause(target: OriaCoreGoalTarget): Promise<boolean> {
    return Boolean(
      await this.mutate(target, () => this.ports.pauseGoal({ sessionId: target.sessionId }))
    );
  }

  async resume(target: OriaCoreGoalTarget): Promise<boolean> {
    return Boolean(
      await this.mutate(target, () => this.ports.resumeGoal({ sessionId: target.sessionId }))
    );
  }

  async clear(target: OriaCoreGoalTarget): Promise<boolean> {
    return Boolean(
      await this.mutate(target, () => this.ports.clearGoal({ sessionId: target.sessionId }))
    );
  }

  private async mutate(
    target: OriaCoreGoalTarget,
    operation: () => Promise<OriaCoreGoalCommandReceiptView | OriaCoreGoalSetReceiptView>
  ): Promise<OriaCoreGoalCommandReceiptView | OriaCoreGoalSetReceiptView | null> {
    const generation = this.begin(target);
    this.ports.reportError(null);
    try {
      const receipt = await operation();
      if (!this.isCurrent(target, generation)) return null;
      this.commit(target, receipt.goal);
      return receipt;
    } catch (cause) {
      if (this.isCurrent(target, generation)) this.ports.reportError(messageFrom(cause));
      return null;
    }
  }

  private begin(target: OriaCoreGoalTarget): number {
    const key = targetKey(target);
    const generation = (this.generations.get(key) ?? 0) + 1;
    this.generations.set(key, generation);
    return generation;
  }

  private isCurrent(target: OriaCoreGoalTarget, generation: number): boolean {
    return this.generations.get(targetKey(target)) === generation;
  }

  private commit(target: OriaCoreGoalTarget, snapshot: OriaCoreGoalSnapshotView | null): void {
    this.snapshots.set(targetKey(target), snapshot);
    this.onSnapshot(target, snapshot);
  }
}

export function useOriaCoreGoal(
  sessionId: string | null,
  reportError: (message: string | null) => void = () => undefined
) {
  const target = useMemo<OriaCoreGoalTarget | null>(
    () => (sessionId ? { sessionId } : null),
    [sessionId]
  );
  const reportErrorRef = useRef(reportError);
  reportErrorRef.current = reportError;
  const targetRef = useRef<OriaCoreGoalTarget | null>(target);
  targetRef.current = target;
  const [snapshot, setSnapshot] = useState<OriaCoreGoalSnapshotView | null>(null);
  const [pendingAction, setPendingAction] = useState<OriaCoreGoalPendingAction | null>(null);
  const pendingGenerationRef = useRef(0);
  const authorityRef = useRef<OriaCoreGoalAuthority | null>(null);

  if (!authorityRef.current) {
    authorityRef.current = new OriaCoreGoalAuthority(
      {
        getGoalStatus: (input) => window.electronAPI.oriaCore.getGoalStatus(input),
        setGoal: (input) => window.electronAPI.oriaCore.setGoal(input),
        draftGoal: (input) => window.electronAPI.oriaCore.draftGoal(input),
        pauseGoal: (input) => window.electronAPI.oriaCore.pauseGoal(input),
        resumeGoal: (input) => window.electronAPI.oriaCore.resumeGoal(input),
        clearGoal: (input) => window.electronAPI.oriaCore.clearGoal(input),
        reportError: (message) => reportErrorRef.current(message),
      },
      (changedTarget, nextSnapshot) => {
        if (changedTarget.sessionId === targetRef.current?.sessionId) setSnapshot(nextSnapshot);
      }
    );
  }

  const run = useCallback(
    async <T>(action: OriaCoreGoalPendingAction, operation: () => Promise<T>): Promise<T> => {
      const generation = pendingGenerationRef.current + 1;
      pendingGenerationRef.current = generation;
      setPendingAction(action);
      try {
        return await operation();
      } finally {
        if (pendingGenerationRef.current === generation) setPendingAction(null);
      }
    },
    []
  );

  useEffect(() => {
    pendingGenerationRef.current += 1;
    setPendingAction(null);
    setSnapshot(target ? authorityRef.current!.getSnapshot(target) : null);
    if (!target) return;
    let cancelled = false;
    const api = window.electronAPI.oriaCore;
    void authorityRef.current!.refresh(
      target,
      () => !cancelled && targetRef.current === target && window.electronAPI.oriaCore === api
    );
    return () => {
      cancelled = true;
    };
  }, [target]);

  const refresh = useCallback(
    () =>
      target ? run('refresh', () => authorityRef.current!.refresh(target)) : Promise.resolve(false),
    [run, target]
  );
  const set = useCallback(
    (objective: string) =>
      target
        ? run('set', () => authorityRef.current!.set(target, objective))
        : Promise.resolve(null),
    [run, target]
  );
  const draft = useCallback(
    (objective: string) =>
      target
        ? run('set', () => authorityRef.current!.draft(target, objective))
        : Promise.resolve(null),
    [run, target]
  );
  const pause = useCallback(
    () =>
      target ? run('pause', () => authorityRef.current!.pause(target)) : Promise.resolve(false),
    [run, target]
  );
  const resume = useCallback(
    () =>
      target ? run('resume', () => authorityRef.current!.resume(target)) : Promise.resolve(false),
    [run, target]
  );
  const clear = useCallback(
    () =>
      target ? run('clear', () => authorityRef.current!.clear(target)) : Promise.resolve(false),
    [run, target]
  );

  return {
    snapshot,
    pendingAction,
    refresh,
    set,
    draft,
    pause,
    resume,
    clear,
  };
}
