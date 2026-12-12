import { ipcMain } from 'electron';
import {
  estimateStrategyCosts,
  estimateTokensFromText,
} from '../../modules/agent-bridge/cost-estimator';
import { findPricing } from '../../modules/usage-tracker';

interface EstimateRequest {
  modelId?: string;
  /** Pre-computed input tokens (e.g. ContextPack.estimatedTokens). */
  inputTokens?: number;
  /** Or raw text to estimate input tokens from when inputTokens is absent. */
  inputText?: string;
  baseMaxTokens?: number;
}

/** Per-strategy token + cost preview for the model-strategy picker. */
export function registerCostEstimateHandlers(): void {
  ipcMain.handle('agent:estimate-strategy-costs', async (_event, req: EstimateRequest = {}) => {
    const inputTokens =
      typeof req.inputTokens === 'number'
        ? req.inputTokens
        : estimateTokensFromText(req.inputText ?? '');
    const pricing = req.modelId ? (findPricing(req.modelId) ?? null) : null;
    return estimateStrategyCosts({
      inputTokens,
      baseMaxTokens: req.baseMaxTokens,
      pricing,
    });
  });
}
