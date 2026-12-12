import { app } from 'electron';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import {
  advanceStatus,
  canTransition,
  defaultStatusForType,
  isInboxStatus,
  type InboxStatus,
} from './workflow';
import { ensureParentDir } from '../../shared/fs-utils';

export interface InboxItem {
  id: string;
  /** Stable producer identity used to make durable delivery idempotent. */
  eventId: string;
  type: 'automation-complete' | 'automation-error' | 'approval-needed' | 'update-available';
  title: string;
  description: string;
  timestamp: number;
  read: boolean;
  actionUrl?: string;
  entityRefs?: InboxEntityRefs;
  internalAction?: InboxInternalAction;
  /** Workflow status (C-4). Backfilled from `type` for legacy items. */
  status: InboxStatus;
}

export interface InboxEntityRefs {
  sessionId?: string;
  automationId?: string;
  automationRunId?: string;
  toolCallId?: string;
}

export type InboxInternalAction =
  | { kind: 'open-session'; sessionId: string }
  | {
      kind: 'open-automation-run';
      automationId: string;
      automationRunId: string;
      sessionId?: string;
    }
  | { kind: 'review-approval'; sessionId: string; toolCallId: string };

export interface InboxStatusChange {
  item: InboxItem;
  previousStatus: InboxStatus;
}

type InboxStatusListener = (change: InboxStatusChange) => void;

export interface InboxChange {
  kind: 'added' | 'updated' | 'removed' | 'cleared';
  item?: InboxItem;
  id?: string;
}

type InboxChangeListener = (change: InboxChange) => void;

const statusListeners = new Set<InboxStatusListener>();
const changeListeners = new Set<InboxChangeListener>();

/**
 * Subscribe to inbox workflow status changes. Returns an unsubscribe fn.
 * This is the hook automations use to react to e.g. an item entering
 * "Needs Review" (wired into the automation trigger system by C-3).
 */
export function subscribeInboxStatusChange(listener: InboxStatusListener): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/** Subscribe to every durable inbox mutation, including producer-originated writes. */
export function subscribeInboxChanges(listener: InboxChangeListener): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

function emitStatusChange(change: InboxStatusChange): void {
  for (const listener of statusListeners) {
    try {
      listener(change);
    } catch {
      /* a faulty subscriber must not break inbox writes */
    }
  }
}

function emitChange(change: InboxChange): void {
  for (const listener of changeListeners) {
    try {
      listener(change);
    } catch {
      /* a faulty subscriber must not break inbox writes */
    }
  }
}

/** Ensure legacy items (written before C-4) carry a workflow status. */
function withStatus(item: InboxItem): InboxItem {
  return {
    ...item,
    eventId: typeof item.eventId === 'string' && item.eventId ? item.eventId : `legacy:${item.id}`,
    status: isInboxStatus(item.status) ? item.status : defaultStatusForType(item.type),
  };
}

const INBOX_FILE = 'inbox.json';
const MAX_ITEMS = 100;

function filePath(): string {
  return join(app.getPath('userData'), INBOX_FILE);
}

function readItems(): InboxItem[] {
  const file = filePath();
  if (!existsSync(file)) return [];
  try {
    const payload = JSON.parse(readFileSync(file, 'utf-8'));
    return Array.isArray(payload) ? payload.map(withStatus) : [];
  } catch {
    return [];
  }
}

function writeItems(items: InboxItem[]): void {
  const file = filePath();
  ensureParentDir(file);
  const trimmed = items.slice(0, MAX_ITEMS);
  const temporaryFile = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryFile, JSON.stringify(trimmed, null, 2), 'utf-8');
    renameSync(temporaryFile, file);
  } catch (error) {
    if (existsSync(temporaryFile)) {
      try {
        unlinkSync(temporaryFile);
      } catch {
        // The previous inbox file remains authoritative if cleanup fails.
      }
    }
    throw error;
  }
}

export function addInboxItem(
  item: Omit<InboxItem, 'id' | 'eventId' | 'timestamp' | 'read' | 'status'> & {
    status?: InboxStatus;
  }
): InboxItem {
  const full: InboxItem = {
    ...item,
    id: randomUUID(),
    eventId: `inbox:${randomUUID()}`,
    timestamp: Date.now(),
    read: false,
    status: item.status ?? defaultStatusForType(item.type),
  };
  const items = readItems();
  writeItems([full, ...items]);
  emitChange({ kind: 'added', item: full });
  return full;
}

type DurableInboxInput = Omit<InboxItem, 'id' | 'timestamp' | 'read' | 'status'> & {
  status?: InboxStatus;
  read?: boolean;
};

function putDurableInboxItem(input: DurableInboxInput): InboxItem {
  const items = readItems();
  const existing = items.find((item) => item.eventId === input.eventId);
  if (existing) return existing;
  const full: InboxItem = {
    ...input,
    id: randomUUID(),
    timestamp: Date.now(),
    read: input.read ?? false,
    status: input.status ?? defaultStatusForType(input.type),
  };
  writeItems([full, ...items]);
  emitChange({ kind: 'added', item: full });
  return full;
}

export function recordAutomationRunInboxItem(input: {
  automationId: string;
  runId: string;
  name: string;
  status: 'pending' | 'running' | 'success' | 'error' | 'interrupted' | 'needs-review';
  output?: string;
  error?: string;
  sessionId?: string;
}): InboxItem {
  const succeeded = input.status === 'success';
  const description = (succeeded ? input.output : input.error || input.output)?.trim();
  return putDurableInboxItem({
    eventId: `automation-run:${input.runId}`,
    type: succeeded ? 'automation-complete' : 'automation-error',
    title: succeeded ? `${input.name} completed` : `${input.name} needs attention`,
    description: (
      description || (succeeded ? 'Automation completed.' : 'Automation failed.')
    ).slice(0, 1000),
    entityRefs: {
      automationId: input.automationId,
      automationRunId: input.runId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    },
    internalAction: {
      kind: 'open-automation-run',
      automationId: input.automationId,
      automationRunId: input.runId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    },
  });
}

export function recordApprovalInboxItem(input: {
  sessionId: string;
  toolCallId: string;
  toolName: string;
  riskReason?: string;
}): InboxItem {
  return putDurableInboxItem({
    eventId: `approval:${input.toolCallId}`,
    type: 'approval-needed',
    title: `Approval required for ${input.toolName}`,
    description: (input.riskReason || 'A tool call is waiting for your review.').slice(0, 1000),
    entityRefs: { sessionId: input.sessionId, toolCallId: input.toolCallId },
    internalAction: {
      kind: 'review-approval',
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
    },
  });
}

export function resolveApprovalInboxItem(toolCallId: string): InboxItem | null {
  const items = readItems();
  const current = items.find((item) => item.eventId === `approval:${toolCallId}`);
  if (!current) return null;
  if (current.status === 'done' && current.read) return current;
  const updated: InboxItem = { ...current, status: 'done', read: true };
  writeItems(items.map((item) => (item.id === current.id ? updated : item)));
  if (current.status !== updated.status) {
    emitStatusChange({ item: updated, previousStatus: current.status });
  }
  emitChange({ kind: 'updated', item: updated });
  return updated;
}

/**
 * Move an item to a new workflow status. Returns the updated item, or null if
 * the item is missing or the transition is not allowed. Emits a status-change
 * event on success so subscribers (automations) can react.
 */
export function setInboxStatus(id: string, status: InboxStatus): InboxItem | null {
  const items = readItems();
  const current = items.find((item) => item.id === id);
  if (!current || !isInboxStatus(status)) return null;
  if (!canTransition(current.status, status)) return null;

  const previousStatus = current.status;
  const updated: InboxItem = { ...current, status };
  writeItems(items.map((item) => (item.id === id ? updated : item)));
  emitStatusChange({ item: updated, previousStatus });
  emitChange({ kind: 'updated', item: updated });
  return updated;
}

/** Advance an item to the next status in the lifecycle (Done is terminal). */
export function advanceInboxStatus(id: string): InboxItem | null {
  const current = readItems().find((item) => item.id === id);
  if (!current) return null;
  return setInboxStatus(id, advanceStatus(current.status));
}

export function getInboxItems(): InboxItem[] {
  return readItems();
}

export function dismissInboxItem(id: string): void {
  const current = readItems();
  const items = current.filter((item) => item.id !== id);
  if (items.length === current.length) return;
  writeItems(items);
  emitChange({ kind: 'removed', id });
}

export function clearInbox(): void {
  if (readItems().length === 0) return;
  writeItems([]);
  emitChange({ kind: 'cleared' });
}

export function markAsRead(id: string): void {
  const items = readItems();
  const current = items.find((item) => item.id === id);
  if (!current || current.read) return;
  const updated: InboxItem = { ...current, read: true };
  writeItems(items.map((item) => (item.id === id ? updated : item)));
  emitChange({ kind: 'updated', item: updated });
}

export function getUnreadCount(): number {
  return readItems().filter((item) => !item.read).length;
}
