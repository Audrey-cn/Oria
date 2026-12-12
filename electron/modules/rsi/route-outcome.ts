import type { CliRoutingSelection, CliRoutingSlot } from '../../../src/types/electron-api-features';
import { selectionToRoutingTarget } from '../../shared/cli-routing';
import { loggerService } from '../logger/service';
import { getVaultConfig } from '../memory/vault';
import { recordRsiOutcome, rsiTargetSchema } from './telemetry-archive';

type RecordOutcome = (succeeded: boolean, selection?: CliRoutingSelection) => void;

/** Keep the attempts of one request in the same vault, off its completion path. */
export function createRsiRouteRecorder(
  slot: CliRoutingSlot,
  now: () => number = () => performance.now()
): (route: CliRoutingSelection, retried: boolean) => RecordOutcome {
  let vaultPath: string | undefined;
  let pendingWrite = Promise.resolve();
  return (route, retried) => {
    const startedAt = now();
    let recorded = false;
    return (succeeded, selection = route) => {
      if (recorded) return;
      recorded = true;
      const target = rsiTargetSchema.safeParse(selectionToRoutingTarget(selection));
      const outcome = {
        slot,
        target: target.success
          ? target.data
          : selectionToRoutingTarget({ engine: selection.engine, model: 'default' }),
        latencyMs: Math.max(0, now() - startedAt),
        succeeded,
        retried,
        userRegenerated: false,
        timestamp: new Date().toISOString(),
      };
      pendingWrite = pendingWrite
        .then(async () => {
          vaultPath ??= (await getVaultConfig()).vaultPath;
          await recordRsiOutcome(vaultPath, outcome);
        })
        .catch((error: unknown) =>
          loggerService.log('warn', 'Could not record routed outcome', 'rsi', {
            slot,
            error: error instanceof Error ? error.name : typeof error,
          })
        );
    };
  };
}
