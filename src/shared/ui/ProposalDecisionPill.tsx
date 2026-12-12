import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  proposalDecisionSummary,
  type ParsedProposalDecision,
  type ProposalStatus,
} from '../lib/proposal';
import './proposal-card.css';

type Receipt = { proposalId?: string; turn: string; title: string; status: ProposalStatus };
type Register = (receipt: Receipt) => () => void;

export const ProposalReceiptTurn = createContext<{ turn: string; register: Register } | null>(null);

/** Track mounted receipts, including decisions hydrated asynchronously from the ledger. */
export function useDisplayedProposalReceipts() {
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const register: Register = useCallback((receipt: Receipt) => {
    setReceipts((current) => [...current, receipt]);
    return () => setReceipts((current) => current.filter((item) => item !== receipt));
  }, []);
  return {
    scope: (turn: string) => ({ turn, register }),
    includes: (turn: string | undefined, value: ParsedProposalDecision & { proposalId?: string }) =>
      !value.comments &&
      receipts.some(
        (item) =>
          item.turn === turn &&
          item.title === value.title &&
          !(item.proposalId && value.proposalId && item.proposalId !== value.proposalId) &&
          (item.status === value.decision ||
            (item.status === 'applied' && value.decision === 'approved'))
      ),
  };
}

export function useReportProposalReceipt(
  title: string,
  status?: ProposalStatus,
  proposalId?: string
) {
  const scope = useContext(ProposalReceiptTurn);
  const turn = scope?.turn;
  const register = scope?.register;
  useEffect(() => {
    if (turn !== undefined && status && register)
      return register({ turn, title: title.trim(), status, proposalId });
  }, [register, turn, title, status, proposalId]);
}

export function ProposalDecisionPill({
  decision,
  language,
  children,
}: {
  decision: ParsedProposalDecision;
  language: string;
  children?: React.ReactNode;
}) {
  const summary = proposalDecisionSummary(decision, language);
  return (
    <p className="ncc-proposal-receipt ncc-decision-pill" title={summary}>
      <span className="ncc-receipt-name">{summary}</span>
      {children}
    </p>
  );
}
