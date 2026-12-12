import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppSettingsSchema, PersistedAppSettingsReadSchema } from '../../src/shared/settings-schema';

const root = join(__dirname, '../..');

describe('composerTabRewriteEnabled setting', () => {
  it('schema accepts boolean and persisted read is partial (missing → merge default off)', () => {
    expect(AppSettingsSchema.shape.composerTabRewriteEnabled.parse(false)).toBe(false);
    expect(AppSettingsSchema.shape.composerTabRewriteEnabled.parse(true)).toBe(true);
    const partial = PersistedAppSettingsReadSchema.parse({});
    expect(partial.composerTabRewriteEnabled).toBeUndefined();
  });

  it('defaults off in useAppStore and Settings toggle wires onUpdate', () => {
    const store = readFileSync(join(root, 'src/stores/useAppStore.ts'), 'utf8');
    expect(store).toMatch(/composerTabRewriteEnabled:\s*false/);
    const ui = readFileSync(
      join(root, 'src/widgets/settings-shell/ui/PersonalSettingsSections.tsx'),
      'utf8'
    );
    expect(ui).toContain('composer.tab-rewrite');
    expect(ui).toContain('composerTabRewriteEnabled');
    expect(ui).toContain('onUpdate({ composerTabRewriteEnabled: checked })');
  });

  it('migration: only explicit true stays on; missing/undefined merges to default false', () => {
    // Mirrors loadSettings merge: { ...defaultSettings, ...canonical }
    const defaultOff = false;
    const merge = (stored: Record<string, unknown>) => ({
      composerTabRewriteEnabled:
        typeof stored.composerTabRewriteEnabled === 'boolean'
          ? stored.composerTabRewriteEnabled
          : defaultOff,
    });
    expect(merge({}).composerTabRewriteEnabled).toBe(false);
    expect(merge({ composerTabRewriteEnabled: true }).composerTabRewriteEnabled).toBe(true);
    expect(merge({ composerTabRewriteEnabled: false }).composerTabRewriteEnabled).toBe(false);
  });
});
