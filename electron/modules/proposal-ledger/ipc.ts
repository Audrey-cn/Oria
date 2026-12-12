import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { windowRegistryService } from '../window-registry';
import { createProductionProposalLedgerService } from './production';
import type {
  ProposalApplyOptions,
  ProposalDecision,
  ProposalDecisionDetails,
  ProposalListFilter,
  ProposalRecordInput,
} from './types';

function requireMainOrThreadWindow(event: IpcMainInvokeEvent): void {
  const { sender, senderFrame } = event;
  const type = windowRegistryService.getByWebContentsId(sender.id)?.type;
  if (
    sender.isDestroyed() ||
    (type !== 'main' && type !== 'thread') ||
    !senderFrame ||
    senderFrame !== sender.mainFrame
  ) {
    throw new Error('Main or thread window access required.');
  }
}

export function registerProposalLedgerIpc(): void {
  const service = createProductionProposalLedgerService();
  ipcMain.handle('proposal-ledger:list', async (_event, filter?: ProposalListFilter) =>
    (await service.listProposals(filter)).filter((proposal) => !proposal.rpeReceipt)
  );
  ipcMain.handle('proposal-ledger:record', async (event, input: ProposalRecordInput) => {
    requireMainOrThreadWindow(event);
    return service.recordProposal(input);
  });
  ipcMain.handle(
    'proposal-ledger:decide',
    async (
      event,
      payload: { id: string; decision: ProposalDecision; details?: ProposalDecisionDetails }
    ) => {
      requireMainOrThreadWindow(event);
      return service.decideProposal(payload.id, payload.decision, payload.details);
    }
  );
  ipcMain.handle(
    'proposal-ledger:apply',
    async (event, payload: { id: string; options?: ProposalApplyOptions }) => {
      requireMainOrThreadWindow(event);
      return service.applyProposal(payload.id, payload.options);
    }
  );
}
