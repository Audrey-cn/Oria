import type { ReactNode } from 'react';
import { useSyncExternalStore } from 'react';

/**
 * Codex thread header registry (mirrored from the unpacked Codex desktop,
 * app-shell HeaderAction shape): actions declare `actionId`, an alignment
 * slot (`end` on the conversation page), a sort `order`, an optional `right`
 * slot position and a `render` callback. The registry is module-level and
 * consumed through useSyncExternalStore, unlike Codex's context collection.
 */
export interface ThreadHeaderActionDef {
  actionId: string;
  align: 'start' | 'end';
  order: number;
  slotPosition?: 'right';
  enabled?: boolean;
  render: () => ReactNode;
}

export interface ThreadHeaderMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  accelerator?: string;
  enabled?: boolean;
  danger?: boolean;
  submenu?: ThreadHeaderMenuItem[];
  onSelect?: () => void;
}

export interface ThreadHeaderMenuGroupDef {
  id: 'primary' | 'copy' | 'continuation' | 'window';
  items: ThreadHeaderMenuItem[];
}

const registeredActions = new Map<string, ThreadHeaderActionDef>();
const listeners = new Set<() => void>();
let sortedSnapshot: readonly ThreadHeaderActionDef[] = [];

function rebuildSnapshot() {
  sortedSnapshot = [...registeredActions.values()].sort(
    (left, right) => left.order - right.order || left.actionId.localeCompare(right.actionId)
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot() {
  return sortedSnapshot;
}

function emit() {
  for (const listener of listeners) listener();
}

export function registerThreadHeaderAction(def: ThreadHeaderActionDef): () => void {
  const previous = registeredActions.get(def.actionId);
  registeredActions.set(def.actionId, def);
  if (previous !== def) {
    rebuildSnapshot();
    emit();
  }
  return () => {
    if (registeredActions.get(def.actionId) === def) {
      registeredActions.delete(def.actionId);
      rebuildSnapshot();
      emit();
    }
  };
}

export function deregisterThreadHeaderAction(actionId: string): void {
  if (registeredActions.delete(actionId)) {
    rebuildSnapshot();
    emit();
  }
}

export function getThreadHeaderActions(): readonly ThreadHeaderActionDef[] {
  return sortedSnapshot;
}

export function useThreadHeaderActions(): readonly ThreadHeaderActionDef[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
