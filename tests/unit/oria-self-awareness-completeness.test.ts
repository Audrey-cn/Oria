import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { settingsTabsFor } from '../../src/widgets/settings-shell/model/settings-pages';
import type {
  SettingsAvailability,
  SettingsTopLevel,
} from '../../src/widgets/settings-shell/model/types';
import {
  buildOriaBotCapabilitySummary,
  buildOriaDesktopSelfAwareness,
} from '../../src/shared/lib/oriaSelfAwareness';
import { parseConnectorActionJson } from '../../src/shared/ui/ConnectorActionCard';
import {
  botShellPromptWithContext,
  botShellVisiblePrompt,
} from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import { stripUserMessageContext } from '../../src/shared/utils/userMessageDisplayText';
import { publishOriaDesktopSkills } from '../../electron/modules/oria-engine/workbench-style';

const ALL_AVAILABLE: SettingsAvailability = {
  about: true,
  general: true,
  models: true,
  agents: true,
  usage: true,
  enginesRouting: true,
  agentChannels: true,
  capabilityCenter: true,
  pocketServer: true,
  permissions: true,
  memoryContext: true,
  dataPrivacy: true,
  maintenance: true,
  projectsWorkspaces: true,
  environments: true,
  terminalExecution: true,
  git: true,
  worktrees: true,
  ssh: true,
  voice: true,
  browser: true,
  computerUse: true,
  archivedChats: true,
  developerMode: true,
  shortcuts: true,
};

const SIDEBAR_TOP_LEVEL_PAGES: readonly SettingsTopLevel[] = [
  'general',
  'archived-chats',
  'models',
  'agent-channels',
  'skills-plugins',
  'permissions',
  'memory-context',
  'projects-workspaces',
  'voice',
  'about',
];

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('Agent & Bot self-awareness completeness (anti-drift contract)', () => {
  it('documents every live Settings sidebar page and tab in oria-settings-and-surface/SKILL.md', async () => {
    const manual = await readFile(
      path.resolve('resources/oria-core-skills/oria-settings-and-surface/SKILL.md'),
      'utf8'
    );

    const documentedViewIds = new Set<string>();
    for (const page of SIDEBAR_TOP_LEVEL_PAGES) {
      documentedViewIds.add(page);
      for (const tab of settingsTabsFor(page, ALL_AVAILABLE)) {
        documentedViewIds.add(tab.view);
      }
    }

    for (const viewId of documentedViewIds) {
      expect(
        manual,
        `Missing Settings view ID \`${viewId}\` in oria-settings-and-surface/SKILL.md`
      ).toContain(`\`${viewId}\``);
    }
  });

  it('covers every major shipped Workbench, Bot, and Desktop capability in oria-settings-and-surface/SKILL.md', async () => {
    const manual = await readFile(
      path.resolve('resources/oria-core-skills/oria-settings-and-surface/SKILL.md'),
      'utf8'
    );

    for (const capability of [
      'Custody Mode',
      '托管模式',
      'Forward to Partner',
      '气泡转发',
      'Progressive Onboarding',
      'Desktop Companion',
      'closeToCompanion',
      'Quick Window',
      'Memory Starmap',
      'Memory Dream',
      'dreamConsolidationMode',
      'Data Migration',
      'Five-Axis Routing',
      'oria_connectors_list',
      'oria-connector-action',
      'Connections & Channels',
      '连接与频道',
      'Daemon Sync',
      'Pocket Server',
      'Docker Bot-Computer',
      'Credential Vault',
      'PromptCacheProof',
      'desktop_preview',
      'cua-driver',
      'oria_settings_get',
      'oria_settings_set',
      'System Self-Check',
    ]) {
      expect(
        manual,
        `Missing shipped feature "${capability}" in oria-settings-and-surface/SKILL.md`
      ).toContain(capability);
    }
  });

  it('documents every interactive chat card fence and ships a valid oria-connector-action example', async () => {
    const uiCards = await readFile(
      path.resolve('resources/oria-core-skills/oria-ui-cards/SKILL.md'),
      'utf8'
    );

    for (const fence of [
      '## oria-proposal',
      '## oria-bot-draft',
      '## oria-group-draft',
      '## oria-takeover-request',
      '## oria-connector-action',
      '::preview{file=',
    ]) {
      expect(uiCards).toContain(fence);
    }

    const connectorExample = uiCards.match(/```oria-connector-action\r?\n([\s\S]*?)\r?\n```/);
    expect(connectorExample).not.toBeNull();
    expect(parseConnectorActionJson(connectorExample![1])).toEqual({
      connectorId: 'gmail',
      name: 'Gmail',
      action: 'connect',
      reason: expect.stringMatching(/\S/),
    });
  });

  it('gives both Chief Oria and Specialist Bots self-awareness while keeping visible history clean', () => {
    for (const language of ['zh', 'en'] as const) {
      const chiefAwareness = buildOriaDesktopSelfAwareness(language);
      expect(chiefAwareness.length).toBeLessThan(900);
      expect(chiefAwareness).not.toMatch(/manage_connections|nousresearch|portal\.nous/i);

      const botSummary = buildOriaBotCapabilitySummary(language);
      expect(botSummary.length).toBeLessThan(500);
      expect(botSummary).toContain('oria_connectors_list');
      expect(botSummary).toContain('oria-connector-action');
      expect(botSummary).toContain('oria_settings_get');
      expect(botSummary).toContain('oria-settings-and-surface');
      expect(botSummary).toContain('oria-ui-cards');
      expect(botSummary).not.toMatch(/manage_connections|nousresearch|portal\.nous/i);

      const prompt = '帮我连接 Gmail';
      const chiefWire = botShellPromptWithContext(prompt, null, true, [], language);
      expect(chiefWire).toContain('"memoryStarmap":');
      expect(botShellVisiblePrompt(chiefWire)).toBe(prompt);
      expect(stripUserMessageContext(chiefWire)).toBe(prompt);

      const specialistWire = botShellPromptWithContext(prompt, 'scout', true, [], language);
      expect(specialistWire).not.toContain('"memoryStarmap":');
      expect(specialistWire).toContain('"oriaCapabilities":');
      expect(specialistWire).toContain('oria_connectors_list');
      expect(specialistWire).toContain('oria-connector-action');
      expect(botShellVisiblePrompt(specialistWire)).toBe(prompt);
      expect(stripUserMessageContext(specialistWire)).toBe(prompt);
    }
  });

  it('refreshes outdated built-in manuals for resumed Chief and Specialist Bot profiles', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-resume-skills-'));
    roots.push(root);
    const scoutDir = path.join(root, 'profiles', 'scout');
    for (const profileDir of [root, scoutDir]) {
      const outdated = path.join(profileDir, 'skills', 'oria-settings-and-surface');
      await mkdir(outdated, { recursive: true });
      await writeFile(path.join(outdated, 'SKILL.md'), 'Stale beta.9 manual');
    }

    await publishOriaDesktopSkills(null, root);
    await publishOriaDesktopSkills('scout', root);

    const expectedManual = await readFile(
      path.resolve('resources/oria-core-skills/oria-settings-and-surface/SKILL.md'),
      'utf8'
    );
    const expectedCards = await readFile(
      path.resolve('resources/oria-core-skills/oria-ui-cards/SKILL.md'),
      'utf8'
    );

    for (const profileDir of [root, scoutDir]) {
      expect(
        await readFile(
          path.join(profileDir, 'skills', 'oria-settings-and-surface', 'SKILL.md'),
          'utf8'
        )
      ).toBe(expectedManual);
      expect(
        await readFile(path.join(profileDir, 'skills', 'oria-ui-cards', 'SKILL.md'), 'utf8')
      ).toBe(expectedCards);
    }
  });
});
