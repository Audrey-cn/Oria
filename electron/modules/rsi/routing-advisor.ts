import { selectionToRoutingTarget } from '../../shared/cli-routing';
import { createHash } from 'node:crypto';
import {
  routingTuneProposalSchema,
  type RoutingFitness,
  type RoutingTuneProposal,
} from '../../shared/rsi';
import type {
  CliRoutingPolicy,
  CliRoutingSelection,
  CliRoutingSlot,
  CliRoutingTarget,
} from '../../../src/types/electron-api-features';
import type { RsiOutcome } from './telemetry-archive';

export const DEFAULT_MIN_ROUTING_SAMPLES = 5;
const SUCCESS_MARGIN = 0.12;
const LATENCY_MARGIN = 0.35;

export type RsiRoutingPolicy = Pick<CliRoutingPolicy, 'routingEnabled'> & {
  slots: Partial<Record<CliRoutingSlot, CliRoutingSelection | { target: CliRoutingTarget }>>;
};

export { routingTuneProposalSchema, type RoutingFitness, type RoutingTuneProposal };

export function rsiProposalId(...identity: string[]): string {
  return 'rsi-' + createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 32);
}

function measure(outcomes: readonly RsiOutcome[]): RoutingFitness[] {
  const groups = new Map<string, RsiOutcome[]>();
  for (const outcome of outcomes) {
    const key = `${outcome.slot}/${outcome.target}`;
    const group = groups.get(key) ?? [];
    group.push(outcome);
    groups.set(key, group);
  }
  return [...groups.keys()].sort().map((key) => {
    const group = groups.get(key)!;
    const { slot, target } = group[0];
    const samples = group.length;
    const latencies = group.map(({ latencyMs }) => latencyMs).sort((a, b) => a - b);
    const lower = latencies[Math.floor((samples - 1) / 2)];
    const upper = latencies[Math.floor(samples / 2)];
    return {
      slot,
      target,
      samples,
      successRate: group.filter(({ succeeded }) => succeeded).length / samples,
      retryRate: group.filter(({ retried }) => retried).length / samples,
      regenerationRate: group.filter(({ userRegenerated }) => userRegenerated).length / samples,
      medianLatencyMs: lower + (upper - lower) / 2,
    };
  });
}

function qualifies(current: RoutingFitness, candidate: RoutingFitness): boolean {
  if (candidate.successRate - current.successRate >= SUCCESS_MARGIN - Number.EPSILON) return true;
  return (
    candidate.successRate === current.successRate &&
    candidate.retryRate <= current.retryRate &&
    candidate.regenerationRate <= current.regenerationRate &&
    current.medianLatencyMs > 0 &&
    candidate.medianLatencyMs <= current.medianLatencyMs * (1 - LATENCY_MARGIN)
  );
}

export function evaluateRoutingFitness(
  outcomes: readonly RsiOutcome[],
  currentPolicy: RsiRoutingPolicy,
  { minSamples = DEFAULT_MIN_ROUTING_SAMPLES }: { minSamples?: number } = {}
): { metrics: RoutingFitness[]; proposals: RoutingTuneProposal[] } {
  if (!Number.isSafeInteger(minSamples) || minSamples < 1) {
    throw new RangeError('minSamples must be a positive integer.');
  }
  const metrics = measure(outcomes);
  const proposals: RoutingTuneProposal[] = [];
  const slots = new Set<CliRoutingSlot>(metrics.map(({ slot }) => slot));
  for (const slot of slots) {
    const selection = currentPolicy.slots[slot];
    const primary =
      currentPolicy.routingEnabled && selection
        ? 'engine' in selection
          ? selectionToRoutingTarget(selection)
          : selection.target
        : 'oria-default';
    const eligible = metrics.filter((entry) => entry.slot === slot && entry.samples >= minSamples);
    const current = eligible.find(({ target }) => target === primary);
    if (!current) continue;
    const [recommended] = eligible
      .filter((entry) => entry.target !== primary && qualifies(current, entry))
      .sort(
        (a, b) =>
          b.successRate - a.successRate ||
          a.retryRate - b.retryRate ||
          a.regenerationRate - b.regenerationRate ||
          a.medianLatencyMs - b.medianLatencyMs ||
          b.samples - a.samples
      );
    if (!recommended) continue;
    const rationale =
      recommended.successRate > current.successRate
        ? `Observed success rose from ${(current.successRate * 100).toFixed(1)}% to ${(recommended.successRate * 100).toFixed(1)}%.`
        : `Observed median latency fell from ${current.medianLatencyMs} ms to ${recommended.medianLatencyMs} ms with equal success and no increase in retries or regenerations.`;
    proposals.push({
      id: rsiProposalId('routing-tune', slot, primary, recommended.target),
      kind: 'routing-tune',
      slot,
      currentTarget: primary,
      recommendedTarget: recommended.target,
      rationale,
      evidence: { current, recommended },
      verifierGate: 'empirical-routing-metrics',
      status: 'pending',
    });
  }
  return { metrics, proposals };
}
