import { app, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { ch } from '../../shared/ipc-channels';
import { auxiliaryTasksByRoutingSlot, parseApiRoutingTarget } from '../../shared/cli-routing';
import type { OriaCoreRuntimeService } from '../oria-engine/service-types';
import { RoutingPolicyStore } from '../cli-agent-bot/routing-policy';
import { getVaultConfig, rebuildVaultIndex } from '../memory/vault';
import { windowRegistryService } from '../window-registry';
import {
  getRsiReview,
  refreshDreamRsiProposals,
  resolveRsiProposal,
  type RsiReviewEffects,
} from './dream-evolve';
import { rsiProposalIdSchema } from './telemetry-archive';

const actionSchema = z.enum(['accept', 'dismiss', 'rollback']);

let reviewEffects: RsiReviewEffects = {};

export function getConfiguredRsiReviewEffects(): RsiReviewEffects {
  return reviewEffects;
}

export function configureRsiAuxiliaryModelSync(
  runtime: Pick<OriaCoreRuntimeService, 'setAuxiliaryModel'>
): () => void {
  const effects: RsiReviewEffects = {
    async syncAuxiliaryModels(slot, selection) {
      const route =
        selection.engine === 'oria-core' ? parseApiRoutingTarget(selection.model) : undefined;
      for (const task of auxiliaryTasksByRoutingSlot[slot] ?? []) {
        await runtime.setAuxiliaryModel({
          profile: null,
          task,
          provider: route?.provider ?? null,
          model: route?.model ?? null,
        });
      }
    },
  };
  reviewEffects = effects;
  return () => {
    if (reviewEffects === effects) reviewEffects = {};
  };
}

function requireMainWindow(event: IpcMainInvokeEvent): void {
  if (
    event.sender.isDestroyed() ||
    windowRegistryService.getByWebContentsId(event.sender.id)?.type !== 'main' ||
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame
  )
    throw new Error('Main window access required.');
}

export function registerRsiIpc(): void {
  ipcMain.handle(ch('rsi:list-proposals'), async (event) => {
    requireMainWindow(event);
    return getRsiReview(
      (await getVaultConfig()).vaultPath,
      new RoutingPolicyStore(app.getPath('userData')),
      reviewEffects
    );
  });
  ipcMain.handle(ch('rsi:scan-proposals'), async (event) => {
    requireMainWindow(event);
    const { vaultPath } = await getVaultConfig();
    const index = await rebuildVaultIndex(vaultPath);
    const effects = reviewEffects;
    await refreshDreamRsiProposals(vaultPath, index, undefined, effects);
    return getRsiReview(vaultPath, new RoutingPolicyStore(app.getPath('userData')), effects);
  });
  ipcMain.handle(ch('rsi:resolve-proposal'), async (event, id: unknown, action: unknown) => {
    requireMainWindow(event);
    const proposalId = rsiProposalIdSchema.parse(id);
    const decision = actionSchema.parse(action);
    return resolveRsiProposal(
      (await getVaultConfig()).vaultPath,
      new RoutingPolicyStore(app.getPath('userData')),
      proposalId,
      decision,
      reviewEffects
    );
  });
}
