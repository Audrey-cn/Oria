import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

/**
 * Review preview returned alongside `startReview`. Legacy callers ignored it;
 * 'staged' and preview-gated 'current-changes' show it before sending.
 */
export interface ReviewStartApiResult {
  ok: boolean;
  session?: { id: string; title?: string; status: string; totalFindings: number };
  error?: string;
  preview?: {
    snapshotId: string;
    files: string[];
    omitted: string[];
    recipient: string;
    partial: boolean;
  };
  /** 'no-issues' only for an explicit sentinel; 'unparsed'/'partial' are not clean results. */
  outcome?: 'findings' | 'no-issues' | 'unparsed' | 'partial';
  /** The model that actually produced the findings. */
  model?: string;
  problems?: Array<{ severity: string; title: string; description: string }>;
}

export function createReviewApi(ipcRenderer: IpcRenderer) {
  return {
    startReview: (request: {
      rootPath: string;
      scope: 'current-changes' | 'staged' | 'last-7-days' | 'last-30-days' | 'all';
      modelId?: string;
      sessionTitle?: string;
      /** true: collect and return a preview; the model is not called. */
      previewOnly?: boolean;
      /** snapshotId from the preview; the send is rejected if content changed. */
      snapshotId?: string;
      /** Project workspace session; checked in main before any send. */
      workspaceSessionId?: string;
    }) => ipcRenderer.invoke(ch('code-review:start'), request) as Promise<ReviewStartApiResult>,

    listSessions: () =>
      ipcRenderer.invoke(ch('code-review:list-sessions')) as Promise<
        Array<{
          id: string;
          title?: string;
          scopeDescription?: string;
          status: string;
          totalFindings: number;
          fixedFindings: number;
          createdAt: string;
        }>
      >,

    getFindings: (sessionId: string) =>
      ipcRenderer.invoke(ch('code-review:get-findings'), sessionId) as Promise<
        Array<{
          id: string;
          sessionId: string;
          filePath: string;
          lineStart?: number;
          lineEnd?: number;
          severity: string;
          checker: string;
          title: string;
          description: string;
          suggestion?: string;
          status: string;
          fixedAt?: string;
        }>
      >,

    updateFinding: (findingId: string, status: string) =>
      ipcRenderer.invoke(ch('code-review:update-finding'), { findingId, status }) as Promise<{
        ok: boolean;
        error?: string;
      }>,
  };
}
