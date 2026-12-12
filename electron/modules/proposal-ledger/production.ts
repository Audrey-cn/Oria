import { app } from 'electron';
import { createProposalLedgerService } from './service';

/** Shared production root for proposal persistence and installed skill discovery/loading. */
export function getProductionLearningRootPath(): string {
  return app.getPath('userData');
}

export function createProductionProposalLedgerService() {
  return createProposalLedgerService({ rootPath: getProductionLearningRootPath() });
}
