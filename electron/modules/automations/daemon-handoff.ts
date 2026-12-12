import type { AutomationItem } from './types';

export interface AutomationScheduleReference {
  automationId: string;
  revision: string;
  nextRunAt: string;
}

export interface ResidentAutomationDaemon {
  /**
   * Atomically reconcile the full set and return the IDs the daemon owns. Repeat
   * calls for the same revision and occurrence are idempotent. Keep reporting a
   * consumed occurrence until its cursor advances in the shared registry. A
   * successful reply guarantees omitted occurrences are safe to run locally.
   * Before executing,
   * the daemon must resolve the current definition and enforce the exact same
   * unattended authorization and workspace policy against its authoritative store.
   */
  sync(
    schedules: readonly AutomationScheduleReference[],
    signal: AbortSignal
  ): Promise<readonly string[]>;
}

/**
 * Main-process discovery of a healthy, authenticated daemon with access to the same
 * definitions and permissions. Return null only when local execution can safely
 * resume (there is no daemon still able to claim these occurrences).
 */
export type FindResidentAutomationDaemon = (
  signal: AbortSignal
) => Promise<ResidentAutomationDaemon | null>;

function isEligible(item: AutomationItem): item is AutomationItem & { nextRunAt: string } {
  return (
    item.enabled &&
    item.status !== 'running' &&
    item.status !== 'needs-review' &&
    (item.schedule === 'interval' || item.schedule === 'cron' || item.schedule === 'rrule') &&
    typeof item.nextRunAt === 'string' &&
    Number.isFinite(Date.parse(item.nextRunAt)) &&
    !item.runHistory?.some(
      ({ status, source }) =>
        status === 'running' || (source === 'recovery' && status === 'pending')
    )
  );
}

async function withDeadline<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error('Automation daemon request timed out.')),
    5_000
  );
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
      once: true,
    });
  });
  try {
    return await Promise.race([operation(controller.signal), cancelled]);
  } finally {
    clearTimeout(timer);
  }
}

export function createAutomationDaemonHandoff(
  findDaemon: FindResidentAutomationDaemon,
  isAuthorized: (item: AutomationItem) => Promise<boolean>
) {
  let withheld = new Set<string>();
  let pending: Promise<ReadonlySet<string>> | undefined;

  async function reconcile(items: readonly AutomationItem[]): Promise<ReadonlySet<string>> {
    const eligible = items.filter(isEligible);
    let daemon: ResidentAutomationDaemon | null;
    try {
      daemon = await withDeadline(findDaemon);
    } catch {
      // Discovery could not disprove an existing owner, including after Electron restart.
      withheld = new Set([...withheld, ...eligible.map(({ id }) => id)]);
      return new Set(withheld);
    }
    if (!daemon) {
      withheld.clear();
      return new Set();
    }

    const schedules: AutomationScheduleReference[] = [];
    for (const item of eligible) {
      // Eligibility is advisory. The daemon rechecks the grant and revision at execution.
      if (
        await Promise.resolve()
          .then(() => isAuthorized(item))
          .catch(() => false)
      ) {
        schedules.push({
          automationId: item.id,
          revision: item.updatedAt,
          nextRunAt: item.nextRunAt,
        });
      }
    }
    const submitted = new Set(schedules.map(({ automationId }) => automationId));
    try {
      const owned = await withDeadline((signal) => daemon.sync(schedules, signal));
      if (!Array.isArray(owned) || owned.some((id) => !submitted.has(id))) {
        throw new Error('Invalid automation daemon receipt.');
      }
      withheld = new Set(owned);
    } catch {
      // The daemon may have committed before the acknowledgement was lost.
      withheld = new Set([...withheld, ...submitted]);
    }
    return new Set(withheld);
  }

  return {
    reconcile(items: readonly AutomationItem[]): Promise<ReadonlySet<string>> {
      return (pending ??= reconcile(items).finally(() => {
        pending = undefined;
      }));
    },
  };
}
