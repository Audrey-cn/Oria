import type { IpcRenderer, IpcRendererEvent } from 'electron';
import type {
  WorkspaceContentSearchOptions,
  WorkspaceFilesystemApi,
  WorkspaceFsChange,
} from '../../src/types/electron-api-features';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

/** Envelope for `filesystem:readFileDataUrl*` (F6 binary reads). */
export interface BinaryReadDataUrlResponse {
  ok: boolean;
  /** `data:<mime>;base64,…` payload (present when `ok`). */
  dataUrl?: string;
  /** MIME type used in the data URL (present when `ok`). */
  mimeType?: string;
  /** Size of the file that was read, in bytes (present when `ok`). */
  byteSize?: number;
  /** Machine-readable failure code (present when not `ok`). */
  code?: string;
  error?: string;
}

/** Envelope for `filesystem:dataUrlReadMax:get` / `:set` (F6). */
export interface DataUrlReadMaxResponse {
  ok: boolean;
  /** Effective cap in MB (present when `ok`). */
  maxMb?: number;
  /** Official ship default in MB (present when `ok`). */
  defaultMaxMb?: number;
  /** Effective cap in bytes (present when `ok`). */
  maxBytes?: number;
  /** Machine-readable failure code (present when not `ok`). */
  code?: string;
  error?: string;
}

export function createFilesystemApi(ipcRenderer: IpcRenderer) {
  return {
    activateSessionWorkspace: (sessionId: string) =>
      ipcRenderer.invoke(ch('filesystem:activate-session-workspace'), sessionId),
    selectWorkspace: () => ipcRenderer.invoke(ch('filesystem:selectWorkspace')),
    selectFiles: () => ipcRenderer.invoke(ch('filesystem:selectFiles')),
    saveClipboardFile: (fileName: string, base64Data: string) =>
      ipcRenderer.invoke(ch('filesystem:saveClipboardFile'), fileName, base64Data),
    readDirectory: (dirPath: string, sessionId?: string) =>
      ipcRenderer.invoke(ch('filesystem:readDirectory'), dirPath, sessionId),
    readFile: (filePath: string, ...session: [sessionId?: string]) =>
      ipcRenderer.invoke(ch('filesystem:readFile'), filePath, ...session),
    writeFile: (
      filePath: string,
      content: string,
      sessionId?: string,
      options?: { createOnly?: boolean }
    ) => ipcRenderer.invoke(ch('filesystem:writeFile'), filePath, content, sessionId, options),
    deleteFile: (filePath: string, ...session: [sessionId?: string]) =>
      ipcRenderer.invoke(ch('filesystem:deleteFile'), filePath, ...session),
    // F12 trash/rename — official Hermes Desktop parity. The official exposes
    // renamePath/trashPath as TOP-LEVEL preload methods (oriaCore:fs:rename /
    // oriaCore:fs:trash); New CC keeps them namespaced under `filesystem.`.
    renamePath: (targetPath: string, newName: string, ...session: [sessionId?: string]) =>
      ipcRenderer.invoke(ch('filesystem:renamePath'), targetPath, newName, ...session),
    trashPath: (targetPath: string, ...session: [sessionId?: string]) =>
      ipcRenderer.invoke(ch('filesystem:trashPath'), targetPath, ...session),
    movePath: (sourcePath: string, destinationDir: string, sessionId?: string) =>
      ipcRenderer.invoke(
        ch('filesystem:movePath'),
        sourcePath,
        destinationDir,
        sessionId
      ) as ReturnType<WorkspaceFilesystemApi['movePath']>,
    searchContent: (
      rootPath: string,
      query: string,
      options?: WorkspaceContentSearchOptions & { sessionId?: string },
      sessionId?: string
    ) =>
      ipcRenderer.invoke(
        ch('filesystem:searchContent'),
        rootPath,
        query,
        options,
        sessionId
      ) as ReturnType<WorkspaceFilesystemApi['searchContent']>,
    watchWorkspace: (rootPath: string, sessionId?: string) =>
      ipcRenderer.invoke(ch('filesystem:watchWorkspace'), rootPath, sessionId) as ReturnType<
        WorkspaceFilesystemApi['watchWorkspace']
      >,
    unwatchWorkspace: (watchId: string) =>
      ipcRenderer.invoke(ch('filesystem:unwatchWorkspace'), watchId) as ReturnType<
        WorkspaceFilesystemApi['unwatchWorkspace']
      >,
    onWorkspaceFsChanged: (callback: (change: WorkspaceFsChange) => void) => {
      const channel = ch('filesystem:workspace-changed');
      const listener = (_event: IpcRendererEvent, change: WorkspaceFsChange) => callback(change);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    },
    // F23 git root — official Hermes Desktop parity (oriaCore:fs:gitRoot).
    // Read query: resolves the raw `string | null` contract, no envelope.
    gitRoot: (startPath: string) => ipcRenderer.invoke(ch('filesystem:gitRoot'), startPath),
    createDirectory: (dirPath: string, ...session: [sessionId?: string]) =>
      ipcRenderer.invoke(ch('filesystem:createDirectory'), dirPath, ...session),
    saveFile: (defaultPath: string, content: string) =>
      ipcRenderer.invoke(ch('filesystem:saveFile'), defaultPath, content),
    // Binary / data-URL reads (F6, official Hermes Desktop parity). The
    // optional sessionId scopes the read to that session's bound workspace
    // root (oria-shell previews); without it the sender's active
    // workspace root is used — same posture as readFile.
    readFileDataUrl: (filePath: string, sessionId?: string) =>
      ipcRenderer.invoke(
        ch('filesystem:readFileDataUrl'),
        filePath,
        sessionId
      ) as Promise<BinaryReadDataUrlResponse>,
    readFileDataUrlForAttach: (filePath: string, sessionId?: string) =>
      ipcRenderer.invoke(
        ch('filesystem:readFileDataUrlForAttach'),
        filePath,
        sessionId
      ) as Promise<BinaryReadDataUrlResponse>,
    // Repo-wide fuzzy `@` search. sessionId scopes the root to that session's
    // workspace; without it the sender's active workspace root is used.
    searchWorkspaceFiles: (rootPath: string, query: string, limit?: number, sessionId?: string) =>
      ipcRenderer.invoke(
        ch('filesystem:searchWorkspaceFiles'),
        rootPath,
        query,
        limit,
        sessionId
      ) as Promise<{
        ok: boolean;
        files?: Array<{ relativePath: string; isDirectory: false }>;
        error?: string;
      }>,
    openInEditor: (
      targetPath: string,
      editor?: 'auto' | 'vscode' | 'cursor' | 'antigravity' | 'zed',
      sessionId?: string
    ) =>
      ipcRenderer.invoke(ch('filesystem:openInEditor'), targetPath, editor, sessionId) as Promise<{
        ok: boolean;
        editor?: string;
        error?: string;
      }>,
    dataUrlReadMax: {
      get: () =>
        ipcRenderer.invoke(ch('filesystem:dataUrlReadMax:get')) as Promise<DataUrlReadMaxResponse>,
      set: (maxMb: number) =>
        ipcRenderer.invoke(
          ch('filesystem:dataUrlReadMax:set'),
          maxMb
        ) as Promise<DataUrlReadMaxResponse>,
    },
  };
}
