import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SafetySettingsSection } from '../../src/widgets/settings-shell/ui/SafetySettingsSection';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SafetySettingsSection', () => {
  it('renders a fail-closed unavailable state without the Hermes bridge', () => {
    vi.stubGlobal('window', { electronAPI: undefined });

    const html = renderToStaticMarkup(<SafetySettingsSection language="en" />);

    expect(html).toContain('Oria Core runtime is unavailable.');
  });

  it('renders a shared loading row before the safety configuration resolves', () => {
    vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });

    const html = renderToStaticMarkup(<SafetySettingsSection language="en" />);

    expect(html).toContain('data-oria-core-safety-settings');
    expect(html).toContain('Safety');
    expect(html).toContain('Loading');
    expect(html).not.toContain('Save changes');
    expect(html).toContain('data-settings-card="default"');
  });

  it('uses one shared card and row stack for the safety draft fields', () => {
    vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });

    const html = renderToStaticMarkup(<SafetySettingsSection language="en" />);

    expect(html.match(/data-settings-card="default"/g)).toHaveLength(1);
    expect(html).toContain('role="status"');
    expect(html).not.toContain('rounded-lg border border-border-subtle bg-control/40 p-3');
  });

  it('renders localized zh copy', () => {
    vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });

    const html = renderToStaticMarkup(<SafetySettingsSection language="zh" />);

    expect(html).toContain('安全');
    expect(html).not.toContain('审批模式');
    expect(html).not.toContain('审批等待时间');
    expect(html).not.toContain('保存更改');
  });
});
