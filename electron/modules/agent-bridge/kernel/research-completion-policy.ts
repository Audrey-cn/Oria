import type { ResearchDepth } from '../tool-policy';

export interface ResearchValidationSnapshot {
  ready: boolean;
  issues: string[];
}

export interface ResearchCompletionInput {
  depth: ResearchDepth;
  receiptCount: number;
  validation?: ResearchValidationSnapshot;
  correctiveAttempts: number;
  maxCorrectiveAttempts?: number;
}

export type ResearchCompletionDecision =
  | { action: 'complete'; outcomeStatus: 'satisfied'; reason: string }
  | { action: 'correct'; outcomeStatus: 'partial'; reason: string }
  | { action: 'complete'; outcomeStatus: 'partial'; reason: string };

export function decideResearchCompletion(
  input: ResearchCompletionInput
): ResearchCompletionDecision {
  const sufficient =
    input.depth === 'lookup' ? input.receiptCount > 0 : input.validation?.ready === true;
  if (sufficient) {
    return {
      action: 'complete',
      outcomeStatus: 'satisfied',
      reason:
        input.depth === 'lookup'
          ? 'Lookup produced a host-verified source receipt.'
          : 'Research evidence gate passed.',
    };
  }

  const reason =
    input.depth === 'lookup'
      ? 'Lookup stopped without a host-verified source receipt.'
      : input.validation
        ? `Research evidence gate did not pass: ${input.validation.issues.join(' ')}`
        : 'Research stopped before validate_research_evidence was called.';
  if (input.correctiveAttempts < (input.maxCorrectiveAttempts ?? 1)) {
    return { action: 'correct', outcomeStatus: 'partial', reason };
  }
  return { action: 'complete', outcomeStatus: 'partial', reason };
}

export function buildResearchCorrectionTurn(
  startTurn: import('@oria/agent-core').StartTurnRequest,
  depth: ResearchDepth,
  reason: string
): import('@oria/agent-core').StartTurnRequest {
  const { userMessageId: _originalUserMessageId, ...rest } = startTurn;
  const action =
    depth === 'lookup'
      ? 'Use a native search or fetch tool and base the concise answer on the returned host evidence receipt.'
      : 'Use the sourceId values returned in evidenceReceipts, call validate_research_evidence, then either fill the evidence gaps or explicitly narrow and label the final conclusions.';
  return {
    ...rest,
    turnId: `${startTurn.turnId}:research-correct:1`,
    userMessage: `Research completion check: ${reason}\n\n${action}\nDo not restart the research from scratch. Perform only the missing verification and then answer naturally.`,
  };
}
