import type { IpcRenderer } from 'electron';
import type {
  ProposalDecision,
  ProposalDecisionDetails,
  ProposalApplyOptions,
  ProposalLedgerItem,
  ProposalListFilter,
  ProposalRecordInput,
} from '../modules/proposal-ledger';

import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard
export function createProposalLedgerApi(ipcRenderer: IpcRenderer) {
  return {
    list: (filter?: ProposalListFilter) =>
      ipcRenderer.invoke(ch('proposal-ledger:list'), filter) as Promise<ProposalLedgerItem[]>,
    record: (input: ProposalRecordInput) =>
      ipcRenderer.invoke(ch('proposal-ledger:record'), input) as Promise<ProposalLedgerItem>,
    decide: (id: string, decision: ProposalDecision, details?: ProposalDecisionDetails) =>
      ipcRenderer.invoke(ch('proposal-ledger:decide'), {
        id,
        decision,
        ...(details ? { details } : {}),
      }) as Promise<ProposalLedgerItem>,
    apply: (id: string, options?: ProposalApplyOptions) =>
      ipcRenderer.invoke(ch('proposal-ledger:apply'), {
        id,
        options,
      }) as Promise<ProposalLedgerItem>,
  };
}
