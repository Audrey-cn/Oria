import type { RpeWorkflowApi } from '../../electron/shared/rpe-workflow';
declare global {
  interface ElectronAPI {
    rpeWorkflow: RpeWorkflowApi;
  }
}
export {};
