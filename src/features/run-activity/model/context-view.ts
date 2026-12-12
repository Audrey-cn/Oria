import type { AgentRunEvent, RunContextItem, RunContextPack } from '../../../entities/run';
import type { RendererThreadSnapshot } from '../../../entities/thread-runtime';
import { redactRunActivityText } from './activity-redaction';

export interface ActiveModelContext {
  providerId: string;
  modelId: string;
  contextWindowTokens: number;
  budgetTokens: number;
  contextWindowSource: 'provider-metadata' | 'built-in-catalog' | 'manual-override' | 'fallback';
  maxOutputTokens?: number;
}

export type ContextBudgetDisplay = RunContextPack['budget'] & {
  isHistoricalSnapshot: boolean;
  measurement: 'provider-reported' | 'estimated';
};

export type ContextTokenUsage = NonNullable<AgentRunEvent['tokenUsage']>;

export interface ContextExplorerBucket {
  id: string;
  label: string;
  budgetTokens: number;
  usedTokens: number;
  ratio: number;
  overBudget: boolean;
}

export interface ContextExplorerView {
  id: string;
  createdAt: string;
  summary: string;
  model?: RunContextPack['model'];
  budget: RunContextPack['budget'];
  buckets: ContextExplorerBucket[];
  compaction?: RunContextPack['compaction'];
  items: RunContextItem[];
  tokenUsage?: ContextTokenUsage;
}

export interface ContextRunEvidence {
  contextPack: RunContextPack;
  tokenUsage?: ContextTokenUsage;
}

export function isCurrentThreadRunSnapshot(threadSnapshot?: RendererThreadSnapshot): boolean {
  if (!threadSnapshot) return false;
  if (threadSnapshot.status.type === 'active') return true;
  return threadSnapshot.latestTurn?.status === 'inProgress' && Boolean(threadSnapshot.model);
}

export function resolveCurrentModelContext(
  configuredModelContext: ActiveModelContext | undefined,
  threadSnapshot?: RendererThreadSnapshot
): ActiveModelContext | undefined {
  if (!isCurrentThreadRunSnapshot(threadSnapshot)) return configuredModelContext;
  return threadSnapshot?.model ?? configuredModelContext;
}

export function resolveContextUsagePercent(estimatedTokens: number, budgetTokens: number): number {
  if (!Number.isFinite(estimatedTokens) || !Number.isFinite(budgetTokens) || budgetTokens <= 0) {
    return 0;
  }
  return Math.min(Math.max(estimatedTokens, 0), budgetTokens) / budgetTokens;
}

export function resolveContextBudgetDisplay(
  contextPack: RunContextPack,
  activeModelContext?: ActiveModelContext,
  tokenUsage?: ContextTokenUsage
): ContextBudgetDisplay {
  const snapshotMatchesActiveModel = Boolean(
    activeModelContext &&
    contextPack.model?.providerId === activeModelContext.providerId &&
    contextPack.model?.modelId === activeModelContext.modelId
  );
  const shouldUseActiveBudget = Boolean(activeModelContext);
  const isHistoricalSnapshot = Boolean(
    activeModelContext &&
    (!snapshotMatchesActiveModel ||
      contextPack.budget.budgetTokens !== activeModelContext.budgetTokens)
  );
  const budgetTokens = shouldUseActiveBudget
    ? activeModelContext!.budgetTokens
    : contextPack.budget.budgetTokens;
  const measurement = tokenUsage?.source === 'provider' ? 'provider-reported' : 'estimated';
  const estimatedTokens =
    measurement === 'provider-reported'
      ? tokenUsage!.totalTokens
      : contextPack.budget.estimatedTokens;
  const usageRatio = resolveContextUsagePercent(estimatedTokens, budgetTokens);
  const pressure =
    usageRatio >= 1
      ? 'over-limit'
      : usageRatio >= contextPack.budget.compactThreshold
        ? 'critical'
        : usageRatio >= contextPack.budget.warningThreshold
          ? 'warning'
          : 'normal';

  return {
    ...contextPack.budget,
    budgetTokens,
    estimatedTokens,
    remainingTokens: budgetTokens - estimatedTokens,
    usageRatio,
    pressure,
    isHistoricalSnapshot,
    measurement,
  };
}

export function resolveLatestContextRunEvidence(
  events: readonly AgentRunEvent[]
): ContextRunEvidence | undefined {
  const contextEvent = [...events].reverse().find((event) => event.contextPack);
  if (!contextEvent?.contextPack) return undefined;
  const tokenUsage = contextEvent.runId
    ? [...events].reverse().find((event) => event.runId === contextEvent.runId && event.tokenUsage)
        ?.tokenUsage
    : contextEvent.tokenUsage;
  return { contextPack: contextEvent.contextPack, tokenUsage };
}

export function buildContextView(
  events: readonly AgentRunEvent[],
  threadSnapshot?: RendererThreadSnapshot
): ContextExplorerView | undefined {
  const evidence = resolveLatestContextRunEvidence(events);
  const hasCurrentRunSnapshot = isCurrentThreadRunSnapshot(threadSnapshot);
  const runtimeContext = hasCurrentRunSnapshot ? threadSnapshot?.context : undefined;
  if (!evidence && !runtimeContext) return undefined;
  const contextPack = evidence?.contextPack;
  const tokenUsage =
    runtimeContext?.measurement === 'provider-reported'
      ? {
          inputTokens: runtimeContext.inputTokens ?? 0,
          outputTokens: runtimeContext.outputTokens ?? 0,
          totalTokens: runtimeContext.estimatedTokens,
          cachedInputTokens: runtimeContext.cachedInputTokens ?? 0,
          cacheWriteInputTokens: runtimeContext.cacheWriteInputTokens ?? 0,
          modelContextWindow: runtimeContext.contextWindowTokens,
          source: 'provider' as const,
        }
      : evidence?.tokenUsage;
  const baseBudget = contextPack?.budget;
  const warningThreshold = baseBudget?.warningThreshold ?? 0.7;
  const compactThreshold = baseBudget?.compactThreshold ?? 0.9;
  const usageRatio = runtimeContext?.usageRatio ?? baseBudget?.usageRatio ?? 0;
  const pressure =
    usageRatio >= 1
      ? 'over-limit'
      : usageRatio >= compactThreshold
        ? 'critical'
        : usageRatio >= warningThreshold
          ? 'warning'
          : 'normal';
  const items = contextPack?.items ?? [];
  const createdAt =
    contextPack?.createdAt ?? runtimeContext?.measuredAt ?? threadSnapshot!.updatedAt;

  return {
    id: contextPack ? `context:${contextPack.createdAt}` : `context:runtime:${threadSnapshot!.id}`,
    createdAt,
    summary: redactRunActivityText(contextPack?.summary ?? 'Runtime context usage'),
    model: hasCurrentRunSnapshot
      ? (threadSnapshot?.model ?? contextPack?.model)
      : contextPack?.model,
    budget: runtimeContext
      ? {
          budgetTokens: runtimeContext.budgetTokens,
          estimatedTokens: runtimeContext.estimatedTokens,
          remainingTokens: runtimeContext.remainingTokens,
          usageRatio,
          warningThreshold,
          compactThreshold,
          pressure,
          itemCount: items.length,
          truncatedItemCount: items.filter((item) => item.truncated).length,
          byKind: baseBudget?.byKind ?? {},
          byBucket: baseBudget?.byBucket ?? {},
        }
      : baseBudget!,
    buckets: Object.entries(baseBudget?.byBucket ?? {}).map(([id, bucket]) => ({
      id,
      ...bucket,
    })),
    compaction: contextPack?.compaction,
    tokenUsage,
    items: items.map((item) => ({
      ...item,
      title: redactRunActivityText(item.title),
      source: item.source ? redactRunActivityText(item.source) : undefined,
      control: item.control
        ? {
            ...item.control,
            reason: item.control.reason ? redactRunActivityText(item.control.reason) : undefined,
          }
        : undefined,
    })),
  };
}

export function resolveContextSelection(
  view: ContextExplorerView | undefined,
  selectedItemId?: string
): string | undefined {
  if (!view || !selectedItemId) return undefined;
  return view.items.some((item) => item.id === selectedItemId) ? selectedItemId : undefined;
}
