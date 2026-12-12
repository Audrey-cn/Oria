// Codex's unoverridden root uses the browser-default 16px rem conversion.
const CSS_PIXELS_PER_REM = 16;

const requireEvidence = (candidates, pattern, label) => {
  for (const candidate of candidates) {
    const match = candidate.text.match(pattern);
    if (match) return { ...candidate, match };
  }
  throw new Error(`Missing Codex Settings evidence: ${label}`);
};

const toNumber = (match, index = 1) => Number(match[index]);

const source = ({ asset, match }) => ({ kind: 'code', asset, excerpt: match[0] });

const remToPx = (value) => value * CSS_PIXELS_PER_REM;

export function parseSettingsUiEvidence({ css, initialJs, settingsJs, assets = {} }) {
  const cssSource = { asset: assets.css ?? 'app.css', text: css };
  const initialSource = { asset: assets.initialJs ?? 'app-initial.js', text: initialJs };
  const settingsSource = { asset: assets.settingsJs ?? 'settings-page.js', text: settingsJs };

  const spacing = requireEvidence([cssSource], /--spacing:([\d.]+)rem/, 'spacing token');
  const spacingPx = remToPx(toNumber(spacing.match));
  const base = requireEvidence([cssSource], /--text-base:(\d+)px/, 'base text');
  const secondary = requireEvidence([cssSource], /--text-sm:(\d+)px/, 'secondary text');
  const auxiliary = requireEvidence([cssSource], /--text-xs:(\d+)px/, 'auxiliary text');
  const pageTitle = requireEvidence([cssSource], /--text-heading-lg:(\d+)px/, 'page title');
  const normalWidth = requireEvidence(
    [cssSource],
    /--container-3xl:([\d.]+)rem/,
    'normal content width'
  );
  const embeddedWidth = requireEvidence(
    [cssSource],
    /--container-2xl:([\d.]+)rem/,
    'embedded content width'
  );
  const panelPadding = requireEvidence(
    [cssSource],
    /\[data-codex-window-type=electron\][^{]*\{[^}]*--padding-panel-base:calc\(var\(--spacing\) \* ([\d.]+)\)/,
    'panel padding'
  );
  const headerBottom = requireEvidence(
    [cssSource],
    /\.pb-(8)\{padding-bottom:calc\(var\(--spacing\) \* \1\)\}/,
    'header bottom gap'
  );
  const sectionGap = requireEvidence(
    [cssSource],
    /\.gap-(10)\{gap:calc\(var\(--spacing\) \* \1\)\}/,
    'section gap'
  );
  const settingsRow = requireEvidence(
    [cssSource],
    /--height-token-settings-row:([\d.]+)rem/,
    'settings row minimum height'
  );
  const sidebar = requireEvidence(
    [initialSource, cssSource],
    /clamp\((\d+)px,\s*var\(--codex-sidebar-preferred-width,(\d+)px\),\s*min\([^,]+,\s*calc\(100vw\s*-\s*(\d+)px\)\)\)/,
    'sidebar clamp'
  );
  const navigationRow = requireEvidence(
    [cssSource],
    /\[data-codex-window-type=electron\][^{]*\{[^}]*--padding-row-y:calc\(var\(--spacing\) \* ([\d.]+)\);--height-token-nav-row:calc\(var\(--text-base\) \* ([\d.]+) \+ var\(--padding-row-y\) \* ([\d.]+)\)/,
    'navigation row height'
  );
  const navigationPadding = requireEvidence(
    [cssSource],
    /--padding-row-x:calc\(var\(--spacing\) \* ([\d.]+)\)/,
    'navigation inline padding'
  );
  const navigationGroup = requireEvidence(
    [settingsSource],
    /flex flex-col gap-(4)/,
    'navigation group gap'
  );
  const navigationGroupGeometry = requireEvidence(
    [cssSource],
    /\.gap-(4)\{gap:calc\(var\(--spacing\) \* \1\)\}/,
    'navigation group gap geometry'
  );
  const cardRadius = requireEvidence([cssSource], /--radius-2xl-base:([\d.]+)rem/, 'card radius');
  const divider = requireEvidence(
    [cssSource],
    /\.h-\\\[0\\\.5px\\\]\{height:(\.?5)px\}/,
    'divider thickness'
  );
  const dividerInset = requireEvidence(
    [cssSource],
    /\.inset-x-(4)\{inset-inline:calc\(var\(--spacing\) \* \1\)\}/,
    'divider inset'
  );
  const dividerUsage = requireEvidence(
    [initialSource],
    /after:inset-x-4[\s\S]{0,240}?after:h-\[0\.5px\]/,
    'divider usage'
  );
  const normalPage = requireEvidence(
    [settingsSource, initialSource],
    /max-w-3xl/,
    'normal page width'
  );
  const embeddedPage = requireEvidence(
    [settingsSource, initialSource],
    /max-w-2xl/,
    'embedded page width'
  );

  const navigationRowPx =
    toNumber(base.match) * toNumber(navigationRow.match, 2) +
    spacingPx * toNumber(navigationRow.match) * toNumber(navigationRow.match, 3);

  return {
    typography: {
      basePx: toNumber(base.match),
      secondaryPx: toNumber(secondary.match),
      auxiliaryPx: toNumber(auxiliary.match),
      pageTitlePx: toNumber(pageTitle.match),
    },
    content: {
      normalMaxPx: remToPx(toNumber(normalWidth.match)),
      embeddedMaxPx: remToPx(toNumber(embeddedWidth.match)),
      panelPaddingPx: spacingPx * toNumber(panelPadding.match),
    },
    rhythm: {
      headerBottomPx: spacingPx * toNumber(headerBottom.match),
      sectionGapPx: spacingPx * toNumber(sectionGap.match),
      settingsRowMinPx: remToPx(toNumber(settingsRow.match)),
    },
    sidebar: {
      preferredPx: toNumber(sidebar.match, 2),
      minimumPx: toNumber(sidebar.match),
      detailMinimumPx: toNumber(sidebar.match, 3),
    },
    navigation: {
      rowHeightPx: navigationRowPx,
      paddingInlinePx: spacingPx * toNumber(navigationPadding.match),
      groupGapPx: spacingPx * toNumber(navigationGroup.match),
    },
    card: {
      radiusPx: remToPx(toNumber(cardRadius.match)),
      dividerPx: toNumber(divider.match),
      dividerInsetPx: spacingPx * toNumber(dividerInset.match),
    },
    sources: {
      spacing: source(spacing),
      typography: source(base),
      secondaryTypography: source(secondary),
      auxiliaryTypography: source(auxiliary),
      pageTitle: source(pageTitle),
      content: source(normalWidth),
      embeddedContent: source(embeddedWidth),
      panelPadding: source(panelPadding),
      headerBottom: source(headerBottom),
      rhythm: source(sectionGap),
      settingsRow: source(settingsRow),
      sidebar: source(sidebar),
      navigation: source(navigationGroup),
      navigationRow: source(navigationRow),
      navigationPadding: source(navigationPadding),
      navigationGeometry: source(navigationGroupGeometry),
      card: source(dividerUsage),
      cardRadius: source(cardRadius),
      divider: source(divider),
      dividerInset: source(dividerInset),
      page: source(normalPage),
      embeddedPage: source(embeddedPage),
    },
  };
}
