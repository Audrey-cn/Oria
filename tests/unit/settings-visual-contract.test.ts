import { describe, expect, it } from 'vitest';

import { inspectSettingsSources } from '../../tools/verify-settings-alignment.mjs';

describe('Settings alignment verifier contract', () => {
  it('reports every accessible route and legacy Settings-only wrappers', () => {
    const report = inspectSettingsSources({
      routeSource: "view: 'general'\nview: 'models'",
      files: {
        'General.tsx': '<SettingsSection><SettingsCard /></SettingsSection>',
        'Models.tsx': '<div className="max-w-[960px] space-y-10" />',
      },
    });
    expect(report.routes).toEqual(['general', 'models']);
    expect(report.violations).toEqual([
      { file: 'Models.tsx', rule: 'legacy-page-wrapper', match: 'max-w-[960px]' },
      { file: 'Models.tsx', rule: 'legacy-section-rhythm', match: 'space-y-10' },
    ]);
  });

  it('flags a local section-stack rhythm only on view-section roots', () => {
    const report = inspectSettingsSources({
      routeSource: "view: 'permissions'\nview: 'logs'",
      files: {
        'Router.tsx': '<section data-settings-view="permissions" className="space-y-4">',
        'LogsSection.tsx': '<section data-settings-editor="logs" className="min-w-0 space-y-4">',
      },
    });
    expect(report.routes).toEqual(['logs', 'permissions']);
    expect(report.violations).toEqual([
      {
        file: 'Router.tsx',
        rule: 'legacy-section-stack-rhythm',
        match: 'data-settings-view="permissions" className="space-y-4',
      },
    ]);
  });

  it('moves record-matched violations into the allowlist instead of the violation list', () => {
    const report = inspectSettingsSources({
      routeSource: "view: 'models'",
      files: {
        'Models.tsx': '<div className="max-w-[960px] space-y-10" />',
      },
      allowlist: [
        {
          file: 'Models.tsx',
          rule: 'legacy-section-rhythm',
          pattern: 'space-y-10',
          reason: 'Documented preview surface with explicit secondary rhythm.',
        },
      ],
    });
    expect(report.violations).toEqual([
      { file: 'Models.tsx', rule: 'legacy-page-wrapper', match: 'max-w-[960px]' },
    ]);
    expect(report.allowlisted).toEqual([
      {
        file: 'Models.tsx',
        rule: 'legacy-section-rhythm',
        match: 'space-y-10',
        reason: 'Documented preview surface with explicit secondary rhythm.',
      },
    ]);
  });

  it('deduplicates and sorts routes from repeated view literals', () => {
    const report = inspectSettingsSources({
      routeSource: "view: 'logs'\nview: 'general'\nview: 'logs'",
      files: {},
    });
    expect(report.routes).toEqual(['general', 'logs']);
    expect(report.violations).toEqual([]);
  });
});
