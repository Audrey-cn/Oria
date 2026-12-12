import { describe, expect, it } from 'vitest';

import { parseSettingsUiEvidence } from '../../tools/lib/codex-settings-ui-evidence.mjs';

const fixture = () => ({
  css: [
    '--spacing:.25rem',
    '--container-2xl:42rem',
    '--container-3xl:48rem',
    '--text-xs:11px',
    '--text-sm:12px',
    '--text-base:14px',
    '--text-heading-lg:24px',
    '--radius-2xl-base:1rem',
    'body[data-codex-window-type=electron]{--padding-row-y:calc(var(--spacing) * 1.25);--height-token-nav-row:calc(var(--text-base) * 1.5 + var(--padding-row-y) * 2);--padding-panel-base:calc(var(--spacing) * 5)}',
    '--padding-row-x:calc(var(--spacing) * 2)',
    '--height-token-settings-row:4rem',
    '.pb-8{padding-bottom:calc(var(--spacing) * 8)}',
    '.gap-10{gap:calc(var(--spacing) * 10)}',
    '.gap-4{gap:calc(var(--spacing) * 4)}',
    '.inset-x-4{inset-inline:calc(var(--spacing) * 4)}',
    '.h-\\[0\\.5px\\]{height:.5px}',
  ].join(';'),
  initialJs:
    'clamp(240px,var(--codex-sidebar-preferred-width,275px),min(520px,calc(100vw - 320px)));max-w-3xl max-w-2xl after:inset-x-4 after:h-[0.5px]',
  settingsJs: 'flex flex-col gap-4',
  assets: {
    css: 'app-fixture.css',
    initialJs: 'app-initial-fixture.js',
    settingsJs: 'settings-page-fixture.js',
  },
});

describe('parseSettingsUiEvidence', () => {
  it('normalizes the complete Codex Settings numeric contract with matching provenance', () => {
    const evidence = parseSettingsUiEvidence(fixture());

    expect(evidence).toMatchObject({
      typography: { basePx: 14, secondaryPx: 12, auxiliaryPx: 11, pageTitlePx: 24 },
      content: { normalMaxPx: 768, embeddedMaxPx: 672, panelPaddingPx: 20 },
      rhythm: { headerBottomPx: 32, sectionGapPx: 40, settingsRowMinPx: 64 },
      sidebar: { preferredPx: 275, minimumPx: 240, detailMinimumPx: 320 },
      navigation: { rowHeightPx: 31, paddingInlinePx: 8, groupGapPx: 16 },
      card: { radiusPx: 16, dividerPx: 0.5, dividerInsetPx: 16 },
    });
    expect(evidence.sources).toMatchObject({
      typography: { kind: 'code', asset: 'app-fixture.css' },
      content: { kind: 'code', asset: 'app-fixture.css' },
      rhythm: { kind: 'code', asset: 'app-fixture.css' },
      sidebar: { kind: 'code', asset: 'app-initial-fixture.js' },
      navigation: { kind: 'code', asset: 'settings-page-fixture.js' },
      navigationGeometry: {
        kind: 'code',
        asset: 'app-fixture.css',
        excerpt: '.gap-4{gap:calc(var(--spacing) * 4)}',
      },
      card: { kind: 'code', asset: 'app-initial-fixture.js' },
      page: { kind: 'code', asset: 'app-initial-fixture.js' },
    });
  });

  it.each([
    ['derivation', 'css', '--spacing:.25rem', 'spacing token'],
    ['typography', 'css', '--text-base:14px', 'base text'],
    ['typography', 'css', '--text-sm:12px', 'secondary text'],
    ['typography', 'css', '--text-xs:11px', 'auxiliary text'],
    ['typography', 'css', '--text-heading-lg:24px', 'page title'],
    ['content', 'css', '--container-3xl:48rem', 'normal content width'],
    ['content', 'css', '--container-2xl:42rem', 'embedded content width'],
    ['content', 'css', '--padding-panel-base:calc(var(--spacing) * 5)', 'panel padding'],
    ['rhythm', 'css', '.pb-8{padding-bottom:calc(var(--spacing) * 8)}', 'header bottom gap'],
    ['rhythm', 'css', '.gap-10{gap:calc(var(--spacing) * 10)}', 'section gap'],
    ['rhythm', 'css', '--height-token-settings-row:4rem', 'settings row minimum height'],
    [
      'sidebar',
      'initialJs',
      'clamp(240px,var(--codex-sidebar-preferred-width,275px),min(520px,calc(100vw - 320px)))',
      'sidebar clamp',
    ],
    [
      'navigation',
      'css',
      '--height-token-nav-row:calc(var(--text-base) * 1.5 + var(--padding-row-y) * 2)',
      'navigation row height',
    ],
    ['navigation', 'css', '--padding-row-x:calc(var(--spacing) * 2)', 'navigation inline padding'],
    ['navigation', 'settingsJs', 'gap-4', 'navigation group gap'],
    ['navigation', 'css', '.gap-4{gap:calc(var(--spacing) * 4)}', 'navigation group gap geometry'],
    ['card', 'css', '--radius-2xl-base:1rem', 'card radius'],
    ['card', 'css', '.h-\\[0\\.5px\\]{height:.5px}', 'divider thickness'],
    ['card', 'css', '.inset-x-4{inset-inline:calc(var(--spacing) * 4)}', 'divider inset'],
    ['card', 'initialJs', 'after:h-[0.5px]', 'divider usage'],
    ['page', 'initialJs', 'max-w-3xl', 'normal page width'],
    ['page', 'initialJs', 'max-w-2xl', 'embedded page width'],
  ])('rejects missing %s evidence', (_group, key, token, label) => {
    const input = fixture();
    input[key] = input[key].replace(token, '');

    expect(() => parseSettingsUiEvidence(input)).toThrow(
      `Missing Codex Settings evidence: ${label}`
    );
  });
});
