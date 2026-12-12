import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import type { GatedOriaCoreRuntimeService } from '../oria-engine/service-types';
import { isRpeHostIdentifier, type RpeHostCliRunnerPort } from './runner';
import type { RpeMcpReservation } from './store';

type Runtime = Pick<
  GatedOriaCoreRuntimeService,
  'getOwnedSessionCwd' | 'resolveManagedSessionOwner'
> &
  Partial<Pick<GatedOriaCoreRuntimeService, 'getProfileCatalog'>>;
let runtime: Runtime | undefined;

export function registerRpeRecoveryRuntime(service: Runtime) {
  runtime = service;
  return () => {
    if (runtime === service) runtime = undefined;
  };
}

export async function liveRpeProfiles(ownerId: number) {
  const current = runtime;
  if (!current?.getProfileCatalog) return;
  const catalog = await current.getProfileCatalog(ownerId);
  if (runtime === current) return catalog.profiles;
}

// Public session aliases may change after restart. Only the main-process runtime
// can relate one to a live window, profile, durable conversation and workspace.
export async function liveMcpScope(ownerId: number, sessionId: string) {
  const current = runtime;
  if (!current || ownerId <= 0) return;
  try {
    const [identity, cwd] = await Promise.all([
      current.resolveManagedSessionOwner(ownerId, sessionId),
      current.getOwnedSessionCwd(ownerId, sessionId),
    ]);
    const workspace = await realpath(cwd);
    if (runtime !== current || !identity.storedSessionId) return;
    const profile = identity.profile ?? 'default';
    const scope = createHash('sha256')
      .update(JSON.stringify([profile, identity.storedSessionId, workspace]))
      .digest('hex');
    return { profile, workspace, scope };
  } catch {
    // A closed or reassigned session has no recovery authority.
    return;
  }
}

export function reserveMcpSession(
  reservations: RpeMcpReservation[],
  ownerKey: string,
  scope: string,
  persist: () => void
) {
  const existing = reservations.find((r) => r.ownerKey === ownerKey && r.scope === scope);
  if (existing) return existing;
  // A random Host session prevents a reused public id, an older unscoped
  // operation or a Bot handoff from ever entering this discovery namespace.
  const reservation = { ownerKey, scope, sessionId: randomUUID() };
  reservations.push(reservation);
  try {
    persist();
    return reservation;
  } catch (error) {
    reservations.pop();
    throw error;
  }
}

async function candidateIds(dbPath: string, owner: string, session: string, workspace: string) {
  const sqlite = 'node:sqlite';
  const { DatabaseSync } = (await import(
    /* @vite-ignore */ sqlite
  )) as typeof import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT operation_id FROM rpe_operations
      WHERE owner = ? AND cancelled = 0 AND confirmation_id IS NULL AND run_id IS NULL
        AND json_valid(host_context)
        AND json_extract(host_context, '$.owner') = ?
        AND json_extract(host_context, '$.session_id') = ?
        AND json_extract(host_context, '$.workspace') = ?
        AND json_extract(host_context, '$.source_ref') = 'mcp-stdio'
        AND json_extract(host_context, '$.handoff_lineage') IS NULL`
      )
      .all(owner, owner, session, workspace)
      .map((row) => row.operation_id)
      .filter(isRpeHostIdentifier);
  } finally {
    db.close();
  }
}

export async function discoverMcpProposals(
  runner: RpeHostCliRunnerPort,
  dbPath: string,
  reservation: RpeMcpReservation,
  workspace: string,
  known: (id: string) => boolean,
  authorized: () => Promise<boolean>,
  attach: (payload: Record<string, unknown>) => void
) {
  const owner = 'newcc-owner-' + reservation.ownerKey;
  const session = reservation.sessionId;
  // A new chat need not have created a database yet. Retry on the next review
  // read after an unavailable/locked database or an interrupted Host lookup.
  const ids = await candidateIds(dbPath, owner, session, workspace).catch(() => []);
  for (const id of ids) {
    if (known(id)) continue;
    if (!(await authorized())) return;
    const payload = await runner
      .runHostCommand(['show', id, '--owner', owner, '--db', dbPath])
      .catch(() => null);
    const host = payload?.host_context as Record<string, unknown> | undefined;
    if (
      !payload ||
      payload.operation_id !== id ||
      payload.owner !== owner ||
      host?.owner !== owner ||
      host.session_id !== session ||
      host.workspace !== workspace ||
      host.source_ref !== 'mcp-stdio' ||
      host.handoff_lineage != null ||
      payload.status !== 'awaiting_confirmation' ||
      !isRpeHostIdentifier(payload.proposal_id) ||
      !isRpeHostIdentifier(payload.digest) ||
      !Number.isSafeInteger(payload.generation) ||
      Number(payload.generation) < 1 ||
      payload.confirmation_id != null ||
      payload.run_id != null ||
      payload.run != null ||
      payload.artifact != null ||
      payload.execution_result != null
    )
      continue;
    if (!(await authorized())) return;
    if (!known(id)) attach(payload);
  }
}
