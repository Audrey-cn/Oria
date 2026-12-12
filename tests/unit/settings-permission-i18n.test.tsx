import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { i18n } from '../../src/shared/i18n';
import { PermissionSettingsSection } from '../../src/features/permission-settings/ui/PermissionSettingsSection';
import type { AppSettings } from '../../src/types';

function settings(language: 'en' | 'zh'): AppSettings {
  return {
    language,
    runMode: 'standard',
  } as AppSettings;
}

afterEach(() => i18n.setLocale('en'));

describe('Permission Settings locale authority', () => {
  it('uses the shared section, card, and row-stack hierarchy', () => {
    const html = renderToStaticMarkup(
      <PermissionSettingsSection settings={settings('en')} t={{}} />
    );

    expect(html).toContain('data-settings-section="true"');
    expect(html).toContain('data-settings-card="default"');
    expect(html).toContain('data-settings-row-stack="true"');
    // Advanced rules have a separate disclosure below the default policy.
    expect(html.match(/data-settings-card="default"/g)).toHaveLength(2);
    expect(html).toContain('data-advanced-safety-rules');
    expect(html.match(/data-settings-row="default"/g)).toHaveLength(4);
    expect(html).toContain('rounded-[var(--settings-card-radius)]');
  });

  it('renders English permission copy from the settings language without persistent grants', () => {
    i18n.setLocale('zh');

    const html = renderToStaticMarkup(
      <PermissionSettingsSection settings={settings('en')} t={{}} />
    );

    expect(html).toContain('Default security policy for new conversations');
    expect(html).toContain('Advanced safety rules');
    expect(html).not.toContain('Evaluator model');
    expect(html).not.toContain('运行模式');
    expect(html).not.toContain('Persistent grants');
    expect(html).not.toContain('data-permission-grants-loading');
    expect(html).not.toContain('No handler registered');
  });

  it('renders Chinese permission copy from the settings language without English-only failures', () => {
    i18n.setLocale('en');

    const html = renderToStaticMarkup(
      <PermissionSettingsSection settings={settings('zh')} t={{}} />
    );

    expect(html).toContain('新对话默认安全策略');
    expect(html).toContain('高级安全规则');
    expect(html).not.toContain('评估器模型');
    expect(html).not.toContain('Run Mode');
    expect(html).not.toContain('Persistent grants');
    expect(html).not.toContain('data-permission-grants-loading');
    expect(html).not.toContain('No handler registered');
  });
});
