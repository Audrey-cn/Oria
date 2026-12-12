import type { IpcRenderer } from 'electron';
import type {
  SkillInstallRequest,
  SkillInstallResult,
  SkillLocalInstallRequest,
  SkillMarketplaceDetail,
  SkillMarketplaceItem,
  SkillMarketplaceQuery,
  SkillMarketplaceSource,
  InstalledSkillRecord,
} from '../modules/skill-marketplace';

import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard
type SkillEntry = {
  id: string;
  name: string;
  filePath: string;
  enabled: boolean;
  tags: string[];
  contentLength: number;
};

function isMissingHandlerError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('No handler registered');
}

export function createSkillApi(ipcRenderer: IpcRenderer) {
  return {
    list: (): Promise<SkillEntry[]> => ipcRenderer.invoke(ch('skill:list')),

    getContent: (skillId: string): Promise<string | null> =>
      ipcRenderer.invoke(ch('skill:get-content'), skillId),

    match: (message: string): Promise<Array<{ id: string; name: string; tags: string[] }>> =>
      ipcRenderer.invoke(ch('skill:match'), message),

    buildInjection: (message: string): Promise<string> =>
      ipcRenderer.invoke(ch('skill:build-injection'), message),

    rescan: (): Promise<SkillEntry[]> => ipcRenderer.invoke(ch('skill:rescan')),

    listMarketplace: (
      query?: SkillMarketplaceQuery
    ): Promise<{
      skills: SkillMarketplaceItem[];
      total: number;
      sources: SkillMarketplaceSource[];
    }> =>
      ipcRenderer.invoke(ch('skill:list-marketplace'), query ?? {}).catch((error: unknown) => {
        if (isMissingHandlerError(error)) return { skills: [], total: 0, sources: [] };
        throw error;
      }),

    getMarketplaceDetail: (slug: string): Promise<SkillMarketplaceDetail> =>
      ipcRenderer.invoke(ch('skill:get-marketplace-detail'), slug),

    listMarketplaceSources: (): Promise<SkillMarketplaceSource[]> =>
      ipcRenderer.invoke(ch('skill:list-marketplace-sources')).catch((error: unknown) => {
        if (isMissingHandlerError(error)) return [];
        throw error;
      }),

    listInstalledRecords: (): Promise<InstalledSkillRecord[]> =>
      ipcRenderer.invoke(ch('skill:list-installed-records')).catch((error: unknown) => {
        if (isMissingHandlerError(error)) return [];
        throw error;
      }),

    installFromMarketplace: (request: SkillInstallRequest): Promise<SkillInstallResult> =>
      ipcRenderer.invoke(ch('skill:install-from-marketplace'), request),

    selectLocalPackage: (): Promise<string | null> =>
      ipcRenderer.invoke(ch('skill:select-local-package')),

    installFromLocalPath: (request: SkillLocalInstallRequest): Promise<SkillInstallResult> =>
      ipcRenderer.invoke(ch('skill:install-from-local-path'), request),

    uninstall: (slug: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke(ch('skill:uninstall'), slug),

    setEnabled: (slug: string, enabled: boolean): Promise<InstalledSkillRecord> =>
      ipcRenderer.invoke(ch('skill:set-enabled'), slug, enabled),

    update: (slug: string): Promise<SkillInstallResult> =>
      ipcRenderer.invoke(ch('skill:update'), slug),
  };
}
