import { act, render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => cleanup());

// ---- botAppearance persona types ----
import {
  getBotAppearance,
  defaultObjectCompanion,
  saveBotAppearance,
} from '../../src/modules/bot-shell/model/botAppearance';

describe('Bot personas', () => {
  it('getBotAppearance returns the paper boat for the Chief Bot when none stored', () => {
    localStorage.clear();
    const appearance = getBotAppearance(null);
    expect(appearance.persona).toBe('paper-boat');
  });

  it('saveBotAppearance roundtrips persona through storage', () => {
    saveBotAppearance('test-persona-slug', { persona: 'sky-moon' });
    const appearance = getBotAppearance('test-persona-slug');
    expect(appearance.persona).toBe('sky-moon');
    // cleanup
    saveBotAppearance('test-persona-slug', { persona: undefined });
  });

  it('getBotAppearance with invalid planted persona falls back to the assigned object', () => {
    const key = 'oria:bot-appearance:v1';
    const store = { 'profile:invalid-persona-slug': { persona: 'invalid-value' } };
    localStorage.setItem(key, JSON.stringify(store));
    const appearance = getBotAppearance('invalid-persona-slug');
    expect(appearance.persona).toBe(defaultObjectCompanion('invalid-persona-slug'));
    localStorage.removeItem(key);
  });
});

// ---- OnboardingWizard ----
import { useAppStore } from '../../src/stores/useAppStore';
import { OnboardingWizard } from '../../src/Onboarding';

it('keeps preview identity changes out of persisted settings and appearance', async () => {
  localStorage.clear();
  useAppStore.getState().updateSettings({ language: 'zh', defaultLandingMode: 'workbench' });
  const originalName = useAppStore.getState().settings.userName;
  const onClose = vi.fn();
  await act(async () => render(<OnboardingWizard mode="preview" onClose={onClose} />));
  fireEvent.change(screen.getByLabelText('你的称呼（可选）'), {
    target: { value: 'Preview user' },
  });
  fireEvent.click(screen.getByRole('button', { name: '纸飞机' }));
  fireEvent.click(screen.getByRole('button', { name: '下一步' }));
  fireEvent.click(screen.getByRole('button', { name: '先体验界面，稍后配置' }));
  fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(useAppStore.getState().settings.userName).toBe(originalName);
  expect(localStorage.getItem('oria:bot-appearance:v1')).toBeNull();
});

// ---- migrationImporters ----
import { MIGRATION_IMPORTERS } from '../../src/widgets/onboarding/migrationImporters';

describe('MIGRATION_IMPORTERS', () => {
  it('has exactly 5 importers', () => {
    expect(MIGRATION_IMPORTERS).toHaveLength(5);
  });

  it('contains the 5 expected ids', () => {
    const ids = MIGRATION_IMPORTERS.map((i) => i.id);
    expect(ids).toContain('claude-code');
    expect(ids).toContain('cursor');
    expect(ids).toContain('codex-cli');
    expect(ids).toContain('openclaw-hermes');
    expect(ids).toContain('windsurf');
  });

  it('each importer has bilingual names and imports', () => {
    for (const imp of MIGRATION_IMPORTERS) {
      expect(imp.name).toBeTruthy();
      expect(imp.nameZh).toBeTruthy();
      expect(imp.imports.length).toBeGreaterThan(0);
      expect(imp.importsZh.length).toBeGreaterThan(0);
    }
  });
});
