import { randomUUID } from 'node:crypto';
import type {
  RpeScopedJsonRecoveryOffer,
  RpeScopedJsonRecoveryRef,
  RpeScopedJsonRecoveryDiscard,
} from '../../shared/rpe-workflow';

const TTL_MS = 120_000;
const MAX_SESSIONS = 128;

interface Original<T> {
  ownerId: number;
  sessionId: string;
  submissionId: string;
  originalPrompt: string;
  plan: RpeScopedJsonRecoveryOffer['plan'];
  context: T;
}

interface Pending<T> extends Original<T> {
  deadline: number;
  generation?: number;
  ack?: string;
  completed?: string;
  offer?: RpeScopedJsonRecoveryOffer;
  consumed?: boolean;
}

/** An in-memory handshake: both admission ACK and matching live Core evidence are required. */
export function createScopedJsonRecovery<T>(
  publish: (ownerId: number, offer: RpeScopedJsonRecoveryOffer) => void,
  now = Date.now
) {
  const slots = new Map<string, Pending<T>>();
  function get(sessionId: string) {
    const slot = slots.get(sessionId);
    if (slot && slot.deadline > now()) return slot;
    slots.delete(sessionId);
    return undefined;
  }
  function publishIfReady(slot: Pending<T>) {
    if (!slot.offer && slot.ack && slot.ack === slot.completed) {
      slot.deadline = now() + TTL_MS;
      slot.offer = {
        sessionId: slot.sessionId,
        recoveryId: randomUUID(),
        expiresAt: slot.deadline,
        originalPrompt: slot.originalPrompt,
        plan: slot.plan,
      };
      publish(slot.ownerId, slot.offer);
    }
  }
  function consume(ownerId: number, ref: RpeScopedJsonRecoveryRef) {
    const slot = get(ref.sessionId);
    if (
      !slot ||
      !slot.offer ||
      !ref.recoveryId ||
      slot.ownerId !== ownerId ||
      slot.offer.recoveryId !== ref.recoveryId ||
      slot.consumed
    )
      return undefined;
    slot.consumed = true; // Before any async work, including error paths.
    return {
      context: slot.context,
      isCurrent: () => get(ref.sessionId) === slot,
      finish: () => {
        if (get(ref.sessionId) === slot) slots.delete(ref.sessionId);
      },
    };
  }
  return {
    begin(input: Original<T>) {
      const slot: Pending<T> = { ...input, deadline: now() + TTL_MS };
      slots.delete(input.sessionId);
      slots.set(input.sessionId, slot);
      if (slots.size > MAX_SESSIONS) slots.delete(slots.keys().next().value!);
      return {
        acknowledge(admission: unknown) {
          if (get(input.sessionId) !== slot || typeof admission !== 'string' || !admission.trim())
            return;
          // A contradictory acknowledgement cannot renew a consumed or offered ticket.
          if (
            (slot.ack && slot.ack !== admission) ||
            (slot.completed && slot.completed !== admission)
          ) {
            slots.delete(input.sessionId);
            return;
          }
          slot.ack = admission;
          publishIfReady(slot);
        },
        abandon() {
          if (get(input.sessionId) === slot) slots.delete(input.sessionId);
        },
      };
    },
    start(sessionId: string, generation?: number) {
      const slot = get(sessionId);
      if (!slot) return;
      if (
        slot.completed ||
        slot.generation !== undefined ||
        !Number.isSafeInteger(generation) ||
        (generation ?? 0) < 1
      )
        slots.delete(sessionId);
      else slot.generation = generation;
    },
    complete(sessionId: string, evidence: Record<string, unknown>, generation?: number) {
      const slot = get(sessionId);
      if (!slot) return;
      if (evidence.oria_rpe_submission_id !== slot.submissionId) {
        if (generation === slot.generation && (!slot.ack || evidence.admission_id === slot.ack))
          slots.delete(sessionId);
        return;
      }
      // Late evidence can still invalidate an offer while the user is deciding
      // or a continuation is waiting for its preflight. Never recreate it.
      if (
        slot.generation === undefined ||
        slot.generation !== generation ||
        evidence.status !== 'complete' ||
        evidence.outcome !== 'completed' ||
        evidence.oria_rpe_no_dispatch !== true ||
        (typeof evidence.admission_id === 'string' &&
          evidence.admission_id &&
          ((slot.completed && slot.completed !== evidence.admission_id) ||
            (slot.ack && slot.ack !== evidence.admission_id)))
      ) {
        slots.delete(sessionId);
        return;
      }
      if (slot.offer || typeof evidence.admission_id !== 'string' || !evidence.admission_id.trim())
        return;
      slot.completed = evidence.admission_id;
      publishIfReady(slot);
    },
    clear(sessionId: string) {
      slots.delete(sessionId);
    },
    clearSettled(sessionId: string) {
      if (get(sessionId)?.completed) slots.delete(sessionId);
    },
    clearOwner(ownerId: number, exceptSession?: string) {
      for (const [sessionId, slot] of slots) {
        if (slot.ownerId === ownerId && sessionId !== exceptSession) slots.delete(sessionId);
      }
    },
    reset() {
      slots.clear();
    },
    offer(ownerId: number, sessionId: string) {
      const slot = get(sessionId);
      return slot?.ownerId === ownerId && !slot.consumed ? (slot.offer ?? null) : null;
    },
    discard(ownerId: number, ref: RpeScopedJsonRecoveryDiscard) {
      const slot = get(ref.sessionId);
      if (
        slot?.ownerId !== ownerId ||
        (ref.recoveryId && slot.offer?.recoveryId !== ref.recoveryId)
      )
        return false;
      slots.delete(ref.sessionId);
      return true;
    },
    consume,
  };
}
