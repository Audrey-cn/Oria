import type { IpcRenderer } from 'electron';

export interface HarnessFocusEvent {
  focus: string;
  updatedAt: string;
}

export interface HarnessStepItem {
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';
}

export interface HarnessStepsEvent {
  steps: HarnessStepItem[];
  totalCount: number;
  completedCount: number;
  inProgressCount: number;
  failedCount: number;
  percent: number;
  updatedAt: string;
}

export interface HarnessClarificationQuestion {
  question: string;
  options: string[];
  isMultiSelect: boolean;
}

export interface HarnessQuestionEvent {
  questions: HarnessClarificationQuestion[];
  createdAt: string;
}

export function createHarnessProgressApi(ipcRenderer: IpcRenderer) {
  return {
    onFocus: (callback: (state: HarnessFocusEvent, sessionId?: string) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: HarnessFocusEvent,
        sessionId?: string
      ) => callback(state, sessionId);
      ipcRenderer.on('oria:progress-focus', handler);
      return () => ipcRenderer.removeListener('oria:progress-focus', handler);
    },
    onSteps: (callback: (snapshot: HarnessStepsEvent, sessionId?: string) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        snapshot: HarnessStepsEvent,
        sessionId?: string
      ) => callback(snapshot, sessionId);
      ipcRenderer.on('oria:progress-steps', handler);
      return () => ipcRenderer.removeListener('oria:progress-steps', handler);
    },
    onQuestion: (callback: (payload: HarnessQuestionEvent, sessionId?: string) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        payload: HarnessQuestionEvent,
        sessionId?: string
      ) => callback(payload, sessionId);
      ipcRenderer.on('oria:progress-question', handler);
      return () => ipcRenderer.removeListener('oria:progress-question', handler);
    },
  };
}
