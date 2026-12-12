import { ipcMain } from 'electron';
import {
  resolveStrategyModel,
  classifyModelTier,
  type StrategyKey,
} from '../../modules/agent-bridge/model-router';

interface ResolveRequest {
  strategy: StrategyKey;
  availableModels?: string[];
  currentModelId: string;
  overrides?: Partial<Record<StrategyKey, string>>;
}

/**
 * Preview which model a strategy would route to within the active provider's models.
 * The renderer (which already has the provider's model list) passes it in.
 */
export function registerModelRouterHandlers(): void {
  ipcMain.handle('agent:resolve-strategy-model', async (_event, req: ResolveRequest) => {
    return resolveStrategyModel({
      strategy: req.strategy,
      availableModels: req.availableModels ?? [],
      currentModelId: req.currentModelId,
      overrides: req.overrides,
    });
  });

  ipcMain.handle('agent:classify-model-tier', async (_event, modelId: string) =>
    classifyModelTier(modelId)
  );
}
