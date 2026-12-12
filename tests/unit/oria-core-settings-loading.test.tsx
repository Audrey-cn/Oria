import { Suspense } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderOriaCoreSettingsOverlay } from '../../src/modules/oria-shell/components/renderOriaCoreSettingsOverlay';

vi.mock('../../src/modules/oria-shell/components/SettingsCapabilitySection', () => ({
  SettingsCapabilitySection: () => <div>Capabilities ready</div>,
}));
vi.mock('../../src/modules/oria-shell/components/ArtifactsSettingsSection', () => ({
  ArtifactsSettingsSection: () => <div>Artifacts ready</div>,
}));
vi.mock('../../src/modules/oria-shell/components/OpsSettingsSection', () => ({
  OpsSettingsSection: () => <div>Maintenance ready</div>,
}));

afterEach(cleanup);

it('keeps all three Settings Suspense fallbacks free of raw loading text', async () => {
  const overlay = renderOriaCoreSettingsOverlay({
    settings: { language: 'en' },
    projectsController: { projects: [] },
    projection: {},
    chat: {},
  } as Parameters<typeof renderOriaCoreSettingsOverlay>[0]);
  const { renderCapabilitySection, renderArtifactsSection, renderMaintenanceSection } =
    overlay.props.render().props;

  render(
    <Suspense fallback={null}>
      {renderCapabilitySection('discover')}
      {renderArtifactsSection({}, 'en')}
      {renderMaintenanceSection()}
    </Suspense>
  );

  expect(screen.queryAllByText(/^Loading[.\u2026]*$/i)).toHaveLength(0);
  await act(() => vi.dynamicImportSettled());
  expect(await screen.findByText('Capabilities ready')).toBeTruthy();
  expect(await screen.findByText('Artifacts ready')).toBeTruthy();
  expect(await screen.findByText('Maintenance ready')).toBeTruthy();
});
