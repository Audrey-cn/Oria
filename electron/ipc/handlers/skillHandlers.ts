import { ipcMain, app, dialog } from 'electron';
import path from 'node:path';
import {
  collectRuntimeSkills,
  matchSkills,
  buildSkillInstruction,
  clearSkillCache,
  type SkillDefinition,
} from '../../modules/skill-injector/index';
import { pluginRegistryService } from '../../modules/plugins';
import { skillMarketplaceService } from '../../modules/skill-marketplace';
import { windowRegistryService } from '../../modules/window-registry';
import type { OriaCoreHostEvent } from '../../modules/oria-engine/service-types';
import type {
  SkillInstallRequest,
  SkillLocalInstallRequest,
  SkillMarketplaceQuery,
  InstalledSkillRecord,
} from '../../modules/skill-marketplace';

type MainWindowIpcEvent = {
  sender?: {
    id?: number;
    isDestroyed?: () => boolean;
    send?: (channel: string, payload: unknown) => void;
  };
};

function mainWindowAuthorized(event: MainWindowIpcEvent | null | undefined): boolean {
  const sender = event?.sender;
  if (sender?.isDestroyed?.() === true || typeof sender?.id !== 'number') return false;
  return windowRegistryService.getByWebContentsId(sender.id)?.type === 'main';
}

function mainWindowAccessError() {
  return { ok: false as const, error: 'Main window access required.' };
}

function invalidateEngineSkills(event: MainWindowIpcEvent, result: object): void {
  const sender = event.sender;
  if (typeof sender?.id !== 'number' || sender.isDestroyed?.()) return;
  if ('ok' in result && result.ok !== true) return;
  try {
    // The capability bus already invalidates skills for skill tool completions.
    // This event has no session ID and does not create a chat tool entry.
    sender.send?.('oria-engine:event', {
      ownerId: sender.id,
      receivedAt: Date.now(),
      type: 'tool.complete',
      payload: { tool: 'skill_manage' },
    } satisfies OriaCoreHostEvent);
  } catch {
    // The initiating window can close while the skill package is being installed.
  }
}

function getSkillRootDir(): string {
  return app.getPath('userData');
}

function getClaudeCommandsDir(): string {
  return path.join(app.getPath('home'), '.claude', 'commands');
}

/** Local skills, Claude commands, and real SKILL.md files from enabled plugins. */
async function collectAvailableSkills(
  includeDisabled = false
): Promise<{ skills: SkillDefinition[]; records: InstalledSkillRecord[] }> {
  const pluginSources = await pluginRegistryService.getEnabledSkillSources().catch(() => []);
  const records =
    typeof skillMarketplaceService.listInstalled === 'function'
      ? skillMarketplaceService.listInstalled()
      : [];
  return {
    skills: collectRuntimeSkills(getSkillRootDir(), getClaudeCommandsDir(), pluginSources, {
      includeDisabled,
    }),
    records,
  };
}

function installedRecordForSkill(
  skill: SkillDefinition,
  records: InstalledSkillRecord[]
): InstalledSkillRecord | undefined {
  return records.find((record) => {
    const relative = path.relative(record.path, skill.filePath);
    return relative === 'SKILL.md' || relative === `.${path.sep}SKILL.md`;
  });
}

function mapSkill(s: SkillDefinition, records: InstalledSkillRecord[]) {
  const installedRecord = installedRecordForSkill(s, records);
  return {
    id: s.name,
    name: s.name,
    description: s.description || '',
    filePath: s.filePath,
    enabled: installedRecord?.enabled !== false,
    tags: s.triggers,
    contentLength: s.body.length,
  };
}

export function registerSkillHandlers(): void {
  ipcMain.handle('skill:list', async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    const { skills, records } = await collectAvailableSkills(true);
    return skills.map((skill) => mapSkill(skill, records));
  });

  ipcMain.handle('skill:get-content', async (event, skillId: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    const { skills } = await collectAvailableSkills(true);
    const skill = skills.find((s) => s.name === skillId);
    return skill?.body ?? null;
  });

  ipcMain.handle('skill:match', async (event, message: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    const { skills, records } = await collectAvailableSkills();
    const matched = matchSkills(skills, message);
    return matched.map((skill) => mapSkill(skill, records));
  });

  ipcMain.handle('skill:build-injection', async (event, message: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    const { skills } = await collectAvailableSkills();
    const matched = matchSkills(skills, message);
    return buildSkillInstruction(matched);
  });

  ipcMain.handle('skill:rescan', async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    clearSkillCache();
    const { skills, records } = await collectAvailableSkills(true);
    return skills.map((skill) => mapSkill(skill, records));
  });

  ipcMain.handle('skill:list-marketplace', async (event, query: SkillMarketplaceQuery = {}) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    return skillMarketplaceService.listMarketplace(query);
  });

  ipcMain.handle('skill:get-marketplace-detail', async (event, slug: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    return skillMarketplaceService.getMarketplaceDetail(slug);
  });

  ipcMain.handle('skill:list-marketplace-sources', async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    return skillMarketplaceService.listSources();
  });

  ipcMain.handle('skill:list-installed-records', async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    return skillMarketplaceService.listInstalled();
  });

  ipcMain.handle('skill:install-from-marketplace', async (event, request: SkillInstallRequest) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    const result = await skillMarketplaceService.installFromMarketplace(request);
    invalidateEngineSkills(event, result);
    return result;
  });

  ipcMain.handle('skill:select-local-package', async (event) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    const result = await dialog.showOpenDialog({
      title: 'Install local skill',
      properties: ['openFile', 'openDirectory'],
      filters: [
        { name: 'Skill packages', extensions: ['zip', 'md'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle(
    'skill:install-from-local-path',
    async (event, request: SkillLocalInstallRequest) => {
      if (!mainWindowAuthorized(event)) return mainWindowAccessError();
      const result = await skillMarketplaceService.installFromLocalPath(request);
      invalidateEngineSkills(event, result);
      return result;
    }
  );

  ipcMain.handle('skill:uninstall', async (event, slug: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    const result = skillMarketplaceService.uninstall(slug);
    invalidateEngineSkills(event, result);
    return result;
  });

  ipcMain.handle('skill:set-enabled', async (event, slug: string, enabled: boolean) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    if (typeof enabled !== 'boolean') {
      throw new Error('Skill enabled state must be a boolean.');
    }
    const result = skillMarketplaceService.setEnabled(slug, enabled);
    invalidateEngineSkills(event, result);
    return result;
  });

  ipcMain.handle('skill:update', async (event, slug: string) => {
    if (!mainWindowAuthorized(event)) return mainWindowAccessError();
    const result = await skillMarketplaceService.update(slug);
    invalidateEngineSkills(event, result);
    return result;
  });
}
