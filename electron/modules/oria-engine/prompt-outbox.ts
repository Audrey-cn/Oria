import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { OriaCoreJsonRpcError } from './json-rpc-client';
import type {
  OriaCorePromptReceipt,
  OriaCoreSupervisorPort,
  OriaCoreResolveUnknownInput,
} from './service-types';

type Target = { profile: string | null; storedSessionId: string };
type Draft = {
  submissionId?: string;
  text: string;
  attachmentIds?: string[];
  workbenchContext?: true;
  engineeringStrictMode?: true;
};

// These limits cover admission only. They never cancel model generation or a tool.
const RECEIPT_DELAYS_MS = [2_000, 2_000, 4_000];
const RECEIPT_READ_MS = 4_000;
const ACK_DEADLINE_MS = 20_000;
const ACK_EXPIRED = Symbol('admission confirmation expired');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identifier = z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/);
const outcome = z.enum([
  'completed',
  'interrupted',
  'rejected',
  'failed',
  'cancelled',
  'steered',
  'discarded',
]);
const entrySchema = z
  .object({
    scope: digest,
    profile: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
      .nullable(),
    storedSessionId: identifier,
    submissionId: z.string().uuid(),
    digest,
    createdAt: z.number().int().nonnegative(),
    admissionId: identifier.optional(),
    executionGeneration: z.number().int().positive().safe().optional(),
    status: z.enum(['queued', 'started', 'terminal', 'unknown', 'absent']),
    outcome: outcome.optional(),
  })
  .strict();
type Entry = z.infer<typeof entrySchema>;
// A grant belongs to one authenticated observation. Never store or revive it.
type CheckedEntry = Entry & { canResolve?: true };
const receiptSchema = z.object({
  ref: z.object({ session_id: identifier }),
  input_id: z.string().optional(),
  admission_id: identifier,
  execution_generation: z.number().int().safe().positive().nullish(),
  can_resolve: z.boolean().optional(),
  status: z.enum(['queued', 'started', 'terminal', 'unknown']),
  outcome: outcome.nullish(),
});

function unknown() {
  return new Error('ORIA_CORE_ADMISSION_UNKNOWN');
}

function notAdmitted(cause: unknown) {
  return (
    cause instanceof OriaCoreJsonRpcError &&
    cause.code === 4001 &&
    (cause.data as { reason?: string } | undefined)?.reason === 'input_not_admitted'
  );
}

function sameTarget(a: Target, b: Target) {
  return (
    (a.profile ?? 'default') === (b.profile ?? 'default') && a.storedSessionId === b.storedSessionId
  );
}

// One atomic, private file per intent. Never serialize the RPC request, model response,
// arbitrary gateway error, workbench context, attachment path or reverse-RPC credentials.
class PromptJournal {
  // Build the session index once per desktop process. Exact lookups always reread
  // the selected file, including after a concurrent write or a malformed entry.
  private readonly index = new Map<string, Map<string, Entry>>();
  private loading?: Promise<void>;

  private key(scope: string, target: Target) {
    return JSON.stringify([scope, target.profile ?? 'default', target.storedSessionId]);
  }

  private remember(entry: Entry, initial = false) {
    const key = this.key(entry.scope, entry);
    const entries = this.index.get(key) ?? new Map<string, Entry>();
    if (!initial || !entries.has(entry.submissionId)) entries.set(entry.submissionId, entry);
    this.index.set(key, entries);
  }

  constructor(private readonly directory: string) {}

  private file(id: string) {
    return path.join(this.directory, z.string().uuid().parse(id) + '.json');
  }

  async read(id: string): Promise<Entry | null> {
    try {
      if (!(await lstat(this.directory)).isDirectory()) throw unknown();
      const file = await open(this.file(id), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > 4096) throw unknown();
        const entry = entrySchema.parse(JSON.parse(await file.readFile('utf8')));
        if (entry.submissionId !== id) throw unknown();
        return entry;
      } finally {
        await file.close();
      }
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw unknown();
    }
  }

  async write(checked: CheckedEntry) {
    const { canResolve: _grant, ...record } = checked;
    const entry = entrySchema.parse(record);
    const file = this.file(entry.submissionId);
    const temporary = file + '.' + randomUUID() + '.tmp';
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(this.directory)).isDirectory()) throw unknown();
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(entry));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, file);
      this.remember(entry);
      if (process.platform !== 'win32') {
        const directory = await open(this.directory, 'r');
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  private async buildIndex(scope: string) {
    const names = await readdir(this.directory).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === 'ENOENT') return [];
      throw cause;
    });
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      if (!z.string().uuid().safeParse(id).success) continue;
      // A corrupt sibling must not prevent other sessions from recovering. An exact
      // retry still reads its own file strictly and can never overwrite a corrupt one.
      const entry = await this.read(id).catch(() => null);
      if (!entry) continue;
      if (
        entry.scope === scope &&
        entry.status === 'terminal' &&
        Date.now() - entry.createdAt > 30 * 86400_000
      ) {
        await unlink(this.file(id)).catch(() => undefined);
        continue;
      }
      this.remember(entry, true);
    }
  }

  async entries(scope: string, target?: Target) {
    this.loading ??= this.buildIndex(scope).catch((error) => {
      this.loading = undefined;
      throw error;
    });
    await this.loading;
    if (target) return [...(this.index.get(this.key(scope, target))?.values() ?? [])];
    return [...this.index.values()].flatMap((group) =>
      [...group.values()].filter((entry) => entry.scope === scope)
    );
  }
}

export function createPromptOutbox(supervisor: OriaCoreSupervisorPort) {
  const journal =
    supervisor.promptOutboxDirectory && new PromptJournal(supervisor.promptOutboxDirectory);
  const busy = new Map<string, Promise<unknown>>();
  const cancelReads = new Set<() => void>();
  const pendingAcks = new Map<
    string,
    {
      entry: Entry;
      check: () => Promise<Entry | undefined>;
      cancel: () => void;
    }
  >();
  let generation = 0;
  let lastIntentAt = 0;
  let disposed = false;

  function currentScope() {
    if (!journal || disposed) return undefined;
    const status = supervisor.getStatus();
    return status.state === 'ready' && status.wire?.receiptByInput
      ? status.wire.receiptScope
      : undefined;
  }

  // Serialize reads and writes for one input only. A late poll must never roll a
  // terminal result back to started, or authorize a second dispatch during a send.
  async function exclusive<T>(id: string, run: () => Promise<T>): Promise<T> {
    const operation = Promise.resolve(busy.get(id))
      .catch(() => undefined)
      .then(run);
    busy.set(id, operation);
    try {
      return await operation;
    } finally {
      if (busy.get(id) === operation) busy.delete(id);
    }
  }

  function validateReceipt(entry: Entry, value: unknown, lookup: boolean): CheckedEntry {
    const result = receiptSchema.safeParse(value);
    if (
      !result.success ||
      result.data.ref.session_id !== entry.storedSessionId ||
      ((lookup || result.data.input_id !== undefined) &&
        result.data.input_id !== entry.submissionId) ||
      (entry.admissionId && result.data.admission_id !== entry.admissionId) ||
      (entry.executionGeneration !== undefined &&
        entry.executionGeneration !== result.data.execution_generation) ||
      (entry.status === 'terminal' &&
        (result.data.status !== 'terminal' || result.data.outcome !== entry.outcome))
    )
      throw unknown();
    return {
      ...entry,
      admissionId: result.data.admission_id,
      status: result.data.status,
      outcome: result.data.outcome ?? undefined,
      executionGeneration: result.data.execution_generation ?? undefined,
      ...(lookup &&
        result.data.status === 'unknown' &&
        result.data.outcome == null &&
        result.data.execution_generation &&
        result.data.can_resolve === true && { canResolve: true as const }),
    };
  }

  async function readReceipt(entry: Entry, signal?: AbortSignal) {
    const epoch = generation;
    if (entry.scope !== currentScope() || signal?.aborted) throw unknown();
    // Detach from an old socket immediately. Its eventual reply cannot write
    // the journal, release an approval or hold up a new owner's lookup.
    let rejectRead!: (error: Error) => void;
    const stopped = new Promise<never>((_, reject) => {
      rejectRead = reject;
    });
    const cancel = () => rejectRead(unknown());
    cancelReads.add(cancel);
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => rejectRead(new Error('ETIMEDOUT')), RECEIPT_READ_MS);
    timer.unref?.();
    try {
      const value = await Promise.race([
        stopped,
        supervisor.request('prompt.receipt', {
          session_id: entry.storedSessionId,
          ...(entry.profile && { profile: entry.profile }),
          input_id: entry.submissionId,
          oria_input_digest: entry.digest,
        }),
      ]);
      if (epoch !== generation || entry.scope !== currentScope() || signal?.aborted)
        throw unknown();
      return validateReceipt(entry, value, true);
    } finally {
      clearTimeout(timer);
      cancelReads.delete(cancel);
      signal?.removeEventListener('abort', cancel);
    }
  }

  // The server may already be waiting for approval while its submit reply is delayed.
  // Race only validated, read-only results. The holder of exclusive() alone persists
  // the winner. A negative while the submit is in flight cannot prove non-admission.
  async function waitForAck(entry: Entry, ack: Promise<unknown>, guard: () => void) {
    const id = entry.submissionId;
    const reads = new AbortController();
    let resolveRead!: (value: Entry) => void;
    let cancel!: () => void;
    const recovered = new Promise<Entry>((resolve, reject) => {
      resolveRead = resolve;
      cancel = () => reject(ACK_EXPIRED);
    });
    const winner = Promise.race([
      ack.then((value) => validateReceipt(entry, value, false)),
      recovered,
    ]);
    let checking: Promise<Entry | undefined> | undefined;
    let mayRecheck = true;
    const check = () => {
      checking ??= (async () => {
        guard();
        const result = await readReceipt(entry, reads.signal);
        guard();
        if (result.status === 'unknown' || pendingAcks.get(id)?.entry !== entry) return;
        resolveRead(result);
        return result;
      })()
        .catch((cause: unknown) => {
          // A not-yet-admitted response can race the submit. Authorization
          // refusals and mismatched identities must not be polled in a loop.
          mayRecheck =
            notAdmitted(cause) ||
            (cause instanceof Error &&
              !(cause instanceof OriaCoreJsonRpcError) &&
              /^(?:ECONNRESET|ETIMEDOUT|EPIPE|ERR_IPC_CHANNEL_CLOSED|SQLITE_BUSY)(?::|$)/.test(
                cause.message
              ));
          return undefined;
        })
        .finally(() => {
          checking = undefined;
        });
      return Promise.race([winner, checking]);
    };
    pendingAcks.set(id, { entry, check, cancel });
    // The transport can mark itself disconnected synchronously in dispatch().
    if (currentScope() !== entry.scope) cancel();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function schedule(index: number) {
      if (index >= RECEIPT_DELAYS_MS.length || reads.signal.aborted || !mayRecheck) return;
      timer = setTimeout(() => {
        if (!mayRecheck || reads.signal.aborted) return;
        void check().then(
          (found) => {
            if (!found) schedule(index + 1);
          },
          () => undefined
        );
      }, RECEIPT_DELAYS_MS[index]);
      timer.unref?.();
    }
    schedule(0);
    const deadline = setTimeout(cancel, ACK_DEADLINE_MS);
    deadline.unref?.();
    try {
      return await winner;
    } finally {
      clearTimeout(timer);
      clearTimeout(deadline);
      reads.abort();
      pendingAcks.delete(id);
    }
  }

  function invalidatePending() {
    generation++;
    for (const pending of pendingAcks.values()) pending.cancel();
    for (const cancel of cancelReads) cancel();
  }

  async function probe(entry: Entry): Promise<CheckedEntry> {
    const epoch = generation;
    if (entry.scope !== currentScope()) throw unknown();
    try {
      const next = await readReceipt(entry);
      if (journal) await journal.write(next);
      return next;
    } catch (cause) {
      if (
        notAdmitted(cause) &&
        !entry.admissionId &&
        epoch === generation &&
        entry.scope === currentScope()
      ) {
        const next = { ...entry, status: 'absent' as const };
        if (journal) await journal.write(next);
        return next;
      }
      // Never reuse a cached negative after a failed read. The first submission
      // may have reached the server while its connection was being replaced.
      return { ...entry, status: 'unknown', outcome: undefined };
    }
  }

  async function recover() {
    const scope = currentScope();
    const epoch = generation;
    if (!scope || !journal) return;
    for (const entry of await journal.entries(scope)) {
      if (epoch !== generation || scope !== currentScope()) return;
      if (entry.status === 'terminal') continue;
      await exclusive(entry.submissionId, async () => {
        const current = await journal.read(entry.submissionId);
        if (
          current &&
          current.scope === scope &&
          current.status !== 'terminal' &&
          epoch === generation
        )
          await probe(current);
      }).catch(() => undefined);
    }
  }
  async function lookupOne(
    scope: string,
    target: Target,
    submissionId: string
  ): Promise<OriaCorePromptReceipt | null> {
    if (!journal || scope !== currentScope()) throw unknown();
    const pending = pendingAcks.get(submissionId);
    if (pending) {
      if (pending.entry.scope !== scope || !sameTarget(pending.entry, target)) return null;
      const result = await pending.check().catch(() => undefined);
      if (scope !== currentScope()) throw unknown();
      if (!result) return { submissionId, status: 'unknown' };
      const { status, admissionId, outcome } = result;
      return { submissionId, status, admissionId, outcome };
    }
    return exclusive(submissionId, async () => {
      const stored = await journal.read(submissionId);
      if (!stored || stored.scope !== scope || !sameTarget(stored, target)) return null;
      const result = await probe(stored);
      if (scope !== currentScope()) throw unknown();
      const { status, admissionId, outcome, canResolve } = result;
      return { submissionId, status, admissionId, outcome, ...(canResolve && { canResolve }) };
    });
  }

  const reconcile = () => {
    void recover().catch(() => console.warn('[OriaEngine] Prompt receipt journal unavailable'));
  };
  const stopStatus =
    journal &&
    supervisor.onStatus((status) => {
      if (status.state !== 'ready') invalidatePending();
      else reconcile();
    });
  const stopWake = journal && supervisor.onValidatedWake?.(reconcile);
  if (currentScope()) reconcile();

  return {
    dispose() {
      disposed = true;
      invalidatePending();
      if (stopStatus) stopStatus();
      if (stopWake) stopWake();
    },
    // A completion can beat the submit ACK. Treat it only as a hint to read the
    // matching durable receipt, serialized behind any in-flight journal write.
    completed(target: Target | undefined, inputId: unknown, admissionId: string) {
      const scope = currentScope();
      if (
        !scope ||
        !journal ||
        !target ||
        typeof inputId !== 'string' ||
        !z.string().uuid().safeParse(inputId).success
      )
        return;
      void exclusive(inputId, async () => {
        const entry = await journal.read(inputId);
        if (
          entry &&
          entry.scope === scope &&
          sameTarget(entry, target) &&
          entry.status !== 'terminal' &&
          (!entry.admissionId || entry.admissionId === admissionId)
        ) {
          await probe(entry);
        }
      }).catch(() => undefined);
    },
    async lookup(target: Target, id?: string): Promise<OriaCorePromptReceipt | null> {
      const scope = currentScope();
      if (!journal || !scope) return null;
      if (id) return lookupOne(scope, target, id);
      const candidates = (await journal.entries(scope, target)).sort(
        (a, b) => b.createdAt - a.createdAt
      );
      const latest = candidates[0];
      if (!latest) return null;
      // A lost head pauses all subsequent sends. A newer queued or absent attempt
      // must never hide that head. Skip historical terminal receipts entirely.
      for (const entry of candidates.reverse()) {
        if (entry === latest || entry.status === 'terminal' || entry.status === 'absent') continue;
        const earlier = await lookupOne(scope, target, entry.submissionId);
        if (earlier?.canResolve) return earlier;
      }
      return lookupOne(scope, target, latest.submissionId);
    },

    async resolveUnknown(
      target: Target,
      input: OriaCoreResolveUnknownInput,
      assertCurrent: () => void
    ) {
      const scope = currentScope();
      const epoch = generation;
      if (!journal || !scope) throw unknown();
      const guard = () => {
        assertCurrent();
        if (scope !== currentScope() || epoch !== generation) throw unknown();
      };
      return exclusive(input.submissionId, async () => {
        guard();
        const stored = await journal.read(input.submissionId);
        if (
          !stored ||
          stored.scope !== scope ||
          !sameTarget(stored, target) ||
          stored.status !== 'unknown' ||
          stored.admissionId !== input.admissionId ||
          !stored.executionGeneration
        )
          throw unknown();
        guard();
        const current = await readReceipt(stored);
        guard();
        if (!current.canResolve || current.executionGeneration !== stored.executionGeneration)
          throw unknown();
        const value = await supervisor.request('prompt.resolve_unknown', {
          session_id: stored.storedSessionId,
          ...(stored.profile && stored.profile !== 'default' && { profile: stored.profile }),
          admission_id: stored.admissionId,
          execution_generation: stored.executionGeneration,
        });
        guard();
        const settled = validateReceipt(stored, value, false);
        if (
          settled.status !== 'terminal' ||
          !settled.outcome ||
          !['interrupted', 'completed', 'failed'].includes(settled.outcome)
        )
          throw unknown();
        await journal.write(settled);
        guard();
        return { outcome: settled.outcome };
      });
    },

    async submit(
      target: Target | undefined,
      input: Draft,
      assertCurrent: () => void,
      dispatch: (identity: Record<string, string>) => Promise<unknown>
    ) {
      const scope = currentScope();
      if (!journal || !scope) {
        if (journal && (disposed || supervisor.getStatus().state !== 'ready')) throw unknown();
        if (journal && input.submissionId && (await journal.read(input.submissionId)))
          throw unknown();
        assertCurrent();
        return dispatch({});
      }
      if (!target) throw unknown();
      const epoch = generation;
      const id = input.submissionId ?? randomUUID();
      const intentAt = (lastIntentAt = Math.max(Date.now(), lastIntentAt + 1));
      const fingerprint = createHash('sha256')
        .update(
          JSON.stringify([
            input.text,
            input.attachmentIds ?? [],
            !!input.workbenchContext,
            !!input.engineeringStrictMode,
          ])
        )
        .digest('hex');
      const guard = () => {
        assertCurrent();
        if (epoch !== generation || scope !== currentScope()) throw unknown();
      };
      const result = await exclusive(id, async () => {
        guard();
        const previous = await journal.read(id);
        if (previous) {
          if (
            previous.scope !== scope ||
            !sameTarget(previous, target) ||
            previous.digest !== fingerprint
          )
            throw new Error('ORIA_CORE_ADMISSION_MISMATCH');
          const receipt = await probe(previous);
          if (receipt.status !== 'absent') return receipt;
        }
        const entry: Entry = {
          scope,
          profile: target.profile,
          storedSessionId: target.storedSessionId,
          submissionId: id,
          digest: fingerprint,
          createdAt: previous?.createdAt ?? intentAt,
          status: 'unknown',
        };
        guard();
        await journal.write(entry);
        guard();
        try {
          const ack = dispatch({ submission_id: id, oria_input_digest: fingerprint });
          const confirmed = await waitForAck(entry, ack, guard);
          if (epoch !== generation || scope !== currentScope()) throw unknown();
          await journal.write(confirmed);
          return confirmed;
        } catch (cause) {
          if (cause === ACK_EXPIRED) throw unknown();
          if (cause instanceof OriaCoreJsonRpcError && cause.code === 4001) throw cause;
          if (epoch !== generation || scope !== currentScope()) throw unknown();
          return probe(entry);
        }
      });
      // Dispatch has already happened. Losing the owner at this point makes the
      // acknowledgement uncertain, never a safe pre-dispatch refusal.
      try {
        guard();
      } catch {
        throw unknown();
      }
      if (!result.admissionId || result.status === 'unknown') throw unknown();
      return {
        admission_id: result.admissionId,
        status: result.status,
        outcome: result.outcome,
        receipt: { status: result.status, outcome: result.outcome },
      };
    },
  };
}
