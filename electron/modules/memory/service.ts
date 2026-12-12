import { extractMemoryCandidates } from './extractor';
import { redactSecrets } from '@oria/agent-core';
import {
  createProductionProposalLedgerService,
  type ProposalLedgerItem,
  type ProposalRecordInput,
} from '../proposal-ledger';
import {
  buildKnowledgeItemsWithProvenance,
  type KnowledgeItem,
  type MemoryItemWithProvenance,
} from './retrieval';

/** Anything that can list the live durable memories (e.g. a `MemoryStore`). */
export interface MemoryKnowledgeSource {
  all(): readonly MemoryItemWithProvenance[];
}

/**
 * Read-side memory service. Knowledge Items are grouped by topic with aggregated
 * conversation/note provenance so callers can trace every fact to its source.
 */
export class MemoryService {
  constructor(private readonly source: MemoryKnowledgeSource) {}

  retrieveKnowledgeItems(query = '', limit = 10): KnowledgeItem[] {
    return buildKnowledgeItemsWithProvenance(this.source.all(), query).slice(0, limit);
  }
}

export interface MemoryProposalRecorder {
  recordProposal(input: ProposalRecordInput): Promise<ProposalLedgerItem>;
}

export interface MemoryProposalOptions {
  memoryPolicy: 'disabled' | 'proposal' | 'project-auto';
  projectId?: string;
  sessionId: string;
  runId?: string;
  stepId?: string;
  ledger?: MemoryProposalRecorder;
}

/**
 * Review-first automatic learning. Extracted candidates become pending project
 * proposals; this path never mutates the recalled-memory store directly.
 */
export async function recordMemoryProposalFromText(
  userText: string,
  options: MemoryProposalOptions
): Promise<ProposalLedgerItem[]> {
  if (options.memoryPolicy === 'disabled' || !options.projectId) return [];
  try {
    const candidates = extractMemoryCandidates([userText ?? '']);
    if (candidates.length === 0) return [];
    const ledger = options.ledger ?? createProductionProposalLedgerService();
    return await Promise.all(
      candidates.map((candidate) =>
        ledger.recordProposal({
          sessionId: options.sessionId,
          runId: options.runId,
          stepId: options.stepId,
          kind: 'memory',
          scope: 'project',
          content: redactSecrets(candidate.text),
          reason: 'Automatically extracted durable memory; user review required.',
        })
      )
    );
  } catch {
    return [];
  }
}
