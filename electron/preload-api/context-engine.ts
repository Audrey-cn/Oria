import type { IpcRenderer } from 'electron';
import type {
  CompactContextRequest,
  ContextCompactionResult,
  RecordToolDigestRequest,
} from '../modules/context-engine';

import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard
import type {
  ContextCoolingAsset,
  ContextHygieneApplyRequest,
  ContextHygieneApplyResult,
  ContextHygieneIpcResult,
  ContextHygieneSummary,
  ContextHygieneSummaryInput,
} from '../modules/context-engine/hygiene-types';

const HYGIENE_CHANNELS = {
  summary: 'context-engine:get-hygiene-summary',
  apply: 'context-engine:apply-hygiene-plan',
} as const;

export function createContextEngineApi(ipcRenderer: IpcRenderer) {
  return {
    getCoolingPool: () =>
      ipcRenderer.invoke(ch('context-engine:get-cooling-pool')) as Promise<
        ContextHygieneIpcResult<ContextCoolingAsset[]>
      >,
    getHygieneSummary: (input: ContextHygieneSummaryInput) =>
      ipcRenderer.invoke(HYGIENE_CHANNELS.summary, input) as Promise<
        ContextHygieneIpcResult<ContextHygieneSummary>
      >,
    applyHygienePlan: (request: ContextHygieneApplyRequest) =>
      ipcRenderer.invoke(HYGIENE_CHANNELS.apply, request) as Promise<
        ContextHygieneIpcResult<ContextHygieneApplyResult>
      >,
    compactSession: (request: CompactContextRequest) =>
      ipcRenderer.invoke(
        ch('context-engine:compact-session'),
        request
      ) as Promise<ContextCompactionResult>,
    recordToolDigest: (request: RecordToolDigestRequest) =>
      ipcRenderer.invoke(ch('context-engine:record-tool-digest'), request) as Promise<unknown>,
  };
}
