import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getAutomationLabels } from '../../src/features/automation-management';

const repoRoot = resolve(__dirname, '../..');
const automationRoot = join(repoRoot, 'src/features/automation-management');
const overlayPath = join(repoRoot, 'src/modules/chat-shell/components/ChatShellOverlays.tsx');
const capabilityHubPath = join(repoRoot, 'src/widgets/codex-shell/ui/SkillsAndPluginsHub.tsx');
const settingsI18nDir = join(repoRoot, 'src/widgets/settings-shell/model');
const settingsI18nPath = join(settingsI18nDir, 'i18n.ts');
const settingsI18nEnPath = join(settingsI18nDir, 'i18n.en.ts');
const settingsI18nZhPath = join(settingsI18nDir, 'i18n.zh.ts');
const modelManagementPath = join(
  repoRoot,
  'src/features/model-management/ui/ModelManagementSection.tsx'
);

function automationSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filePath = join(directory, entry.name);
    if (entry.isDirectory()) return automationSourceFiles(filePath);
    if (!/\.tsx?$/.test(entry.name)) return [];
    if (entry.name === 'AutomationTriggersEditor.tsx' || entry.name === 'i18n.ts') return [];
    return [filePath];
  });
}

function requiredAutomationLabelKeys(): string[] {
  const keys = new Set<string>();
  for (const filePath of automationSourceFiles(automationRoot)) {
    const source = readFileSync(filePath, 'utf8');
    for (const match of source.matchAll(/\bt\.([A-Za-z][A-Za-z0-9_]*)/g)) {
      keys.add(match[1]);
    }
    for (const match of source.matchAll(/(?:labelKey|nameKey|promptKey):\s*'([^']+)'/g)) {
      keys.add(match[1]);
    }
  }
  return [...keys].sort();
}

describe('automation i18n ownership', () => {
  it('provides complete English and Chinese feature-owned labels', () => {
    const en = getAutomationLabels('en');
    const zh = getAutomationLabels('zh');

    expect(en.automations).toBe('Scheduled');
    expect(zh.automations).toBe('计划任务');
    expect(getAutomationLabels('fr')).toBe(en);

    for (const key of requiredAutomationLabelKeys()) {
      expect(en[key], `missing English automation label: ${key}`).toBeTruthy();
      expect(zh[key], `missing Chinese automation label: ${key}`).toBeTruthy();
    }
  });

  it('keeps the unified capability center on the automation public entry', () => {
    const source = readFileSync(capabilityHubPath, 'utf8');
    const unrelatedOverlaySource = readFileSync(overlayPath, 'utf8');

    expect(source).toContain('getAutomationLabels');
    expect(source).not.toContain('widgets/settings-shell/model/i18n');
    expect(unrelatedOverlaySource).not.toContain('getAutomationLabels');
  });

  it('does not leave feature-exclusive automation keys in Settings i18n', () => {
    const source = readFileSync(settingsI18nPath, 'utf8');
    const staleKeys = [
      ...source.matchAll(
        /^\s{2}(automation[A-Za-z0-9_]*|automations|automationsDesc|confirmDeleteAutomation):/gm
      ),
    ]
      .map((match) => match[1])
      .filter((key) => key !== 'automationEdit');

    expect(staleKeys).toEqual([]);
  });

  it('retains the existing Settings compatibility label used by model management', () => {
    const settingsSource = [settingsI18nEnPath, settingsI18nZhPath]
      .map((p) => readFileSync(p, 'utf8'))
      .join('\n');
    const modelManagementSource = readFileSync(modelManagementPath, 'utf8');

    expect(modelManagementSource).toContain('t.automationEdit');
    expect(settingsSource.match(/^\s{2}automationEdit:/gm)).toHaveLength(2);
  });

  it('does not let the ownership test scan its own generated labels', () => {
    expect(
      automationSourceFiles(automationRoot).map((filePath) => basename(filePath))
    ).not.toContain('i18n.ts');
  });
});
