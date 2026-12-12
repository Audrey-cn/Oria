import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PermissionSettingsSection } from '../../src/features/permission-settings/ui/PermissionSettingsSection';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Internal evaluator settings', () => {
  it('leaves an existing evaluator override untouched when Settings opens', () => {
    const getEvaluatorModel = vi.fn(async () => ({ modelId: 'saved-evaluator' }));
    const setEvaluatorModel = vi.fn();
    vi.stubGlobal('electronAPI', { agent: { getEvaluatorModel, setEvaluatorModel } });
    render(<PermissionSettingsSection settings={{ language: 'en', runMode: 'standard' }} t={{}} />);
    expect(screen.queryByRole('combobox', { name: 'Evaluator model', hidden: true })).toBeNull();
    expect(getEvaluatorModel).not.toHaveBeenCalled();
    expect(setEvaluatorModel).not.toHaveBeenCalled();
  });
});
