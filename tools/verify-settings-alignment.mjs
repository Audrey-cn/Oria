// Settings visual alignment verifier.
//
// Narrow, Settings-scoped source contract for the migrated Settings pages:
// - Reports the accessible route list (Settings catalog routes + shell utility
//   routes) so route/@3-viewport/@theme/language coverage can be checked.
// - Flags only explicit legacy marker patterns inside the Settings page files
//   listed in the plan File Structure. It does NOT scan application JSX and
//   does NOT flag `rounded-[16px]` (or any marker) outside those files.
// - Exemptions are limited to a small explicit allowlist; every entry must
//   carry a file, a rule/pattern, and a written reason.
//
// CLI: node tools/verify-settings-alignment.mjs [--json]
//   Exits non-zero when unexplained violations, missing page roots, missing
//   route screenshot coverage, or a vanished scanned file are detected.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Rules — the three plan-prescribed markers plus the contextual view-stack
// rhythm rule. Rule order is the violation emission order per file.
// ---------------------------------------------------------------------------
export const SETTINGS_ALIGNMENT_RULES = [
  ['legacy-page-wrapper', /max-w-\[960px\]/g],
  ['legacy-section-rhythm', /space-y-10/g],
  ['local-main-card', /rounded-\[16px\][^"']*\bborder\b/g],
  // A local `space-y-N` on a `data-settings-view` section root replaces the
  // shared page/section gap with a magic local rhythm. Contextual so that
  // editor chrome (e.g. `data-settings-editor="logs"`) and component-internal
  // stacks are not misflagged.
  ['legacy-section-stack-rhythm', /data-settings-view="[^"]+"[^>]*space-y-[0-9.]+/g],
];

// The scanned Settings page files — the plan File Structure page list plus the
// content router that owns every view-section root.
export const SETTINGS_SCAN_FILES = [
  'src/widgets/settings-shell/ui/SettingsContentRouter.tsx',
  'src/widgets/settings-shell/ui/EnginesRoutingSettingsSection.tsx',
  'src/widgets/settings-shell/ui/DiagnosticsFeedbackSection.tsx',
  'src/widgets/settings-shell/ui/PersonalSettingsSections.tsx',
  'src/widgets/settings-shell/ui/AppearanceSettingsSection.tsx',
  'src/widgets/settings-shell/ui/ChatSettingsSection.tsx',
  'src/widgets/settings-shell/ui/SafetySettingsSection.tsx',
  'src/widgets/settings-shell/ui/MemorySettingsSection.tsx',
  'src/features/permission-settings/ui/PermissionSettingsSection.tsx',
  'src/widgets/settings-shell/ui/WorkspaceSettingsSection.tsx',
  'src/widgets/settings-shell/ui/EnvCredentialsSection.tsx',
  'src/widgets/settings-shell/ui/RuntimeSettingsSection.tsx',
  'src/widgets/settings-shell/ui/ToolsetsSettingsSection.tsx',
  'src/features/settings-maintenance/ui/NotificationsSection.tsx',
  'src/features/settings-maintenance/ui/ShortcutsSettingsSection.tsx',
  'src/features/settings-maintenance/ui/DataSettingsSection.tsx',
  'src/features/settings-maintenance/ui/AboutSettingsSection.tsx',
  'src/features/settings-maintenance/ui/ArchivedConversationManager.tsx',
  'src/features/self-check/ui/SelfCheckSection.tsx',
  'src/features/logs/ui/LogsSection.tsx',
  'src/features/model-management/ui/OriaCoreModelManagementSection.tsx',
  'src/features/model-management/ui/ModelManagementSection.tsx',
  'src/features/plugin-management/ui/PluginManagementSection.tsx',
  'src/features/ssh-connection/ui/SshConnectionSection.tsx',
  'src/features/oria-channels/ui/OriaCoreChannelsSettingsSection.tsx',
  'src/widgets/settings-shell/ui/GitSettingsSection.tsx',
  'src/widgets/settings-shell/ui/UsageSettingsSection.tsx',
  'src/modules/oria-shell/components/OpsSettingsSection.tsx',
  'src/modules/oria-shell/components/SettingsCapabilitySection.tsx',
  'src/modules/oria-shell/components/HubPanelChrome.tsx',
  'src/modules/oria-shell/components/SkillsPanel.tsx',
  'src/modules/oria-shell/components/McpPanel.tsx',
  'src/modules/oria-shell/components/CronPanel.tsx',
];

const CATALOG_SOURCE = 'src/widgets/settings-shell/model/catalog.ts';
const ROUTER_SOURCE = 'src/widgets/settings-shell/ui/SettingsContentRouter.tsx';
const SNAPSHOT_DIR = 'tests/screenshots/screenshots/__snapshots__/settings-alignment.spec.ts';

// Shell utility routes (SettingsPanel utility items) beyond the catalog.
const UTILITY_ROUTES = ['about', 'diagnostics'];

// Per-route screenshot matrix: route x (dark zh viewports + light en standard).
const SCREENSHOT_MATRIX = [
  'dark-zh-standard',
  'dark-zh-medium',
  'dark-zh-compact',
  'light-en-standard',
];

function ruleMatchesAllowlist(violation, record) {
  if (record.file !== violation.file) return false;
  if (record.rule !== undefined && record.rule !== violation.rule) return false;
  if (record.pattern !== undefined && record.pattern !== violation.match) return false;
  return true;
}

/**
 * Pure source contract inspector.
 *
 * @param {{
 *   routeSource: string,
 *   files: Record<string, string>,
 *   allowlist?: Array<{file: string, rule?: string, pattern?: string, reason: string}>,
 * }} input
 * @returns {{routes: string[], violations: Array<{file: string, rule: string, match: string}>, allowlisted: Array<{file: string, rule: string, match: string, reason: string}>}}
 */
export function inspectSettingsSources({ routeSource, files, allowlist = [] }) {
  const routes = [...routeSource.matchAll(/view:\s*'([^']+)'/g)].map((match) => match[1]);
  const violations = Object.entries(files).flatMap(([file, source]) =>
    SETTINGS_ALIGNMENT_RULES.flatMap(([rule, pattern]) =>
      [...source.matchAll(pattern)].map((match) => ({ file, rule, match: match[0] }))
    )
  );
  const allowlistedViolations = violations.filter((violation) =>
    allowlist.some((record) => ruleMatchesAllowlist(violation, record))
  );
  const allowlisted = allowlistedViolations.map((violation) => ({
    ...violation,
    reason: allowlist.find((record) => ruleMatchesAllowlist(violation, record)).reason,
  }));
  return {
    routes: [...new Set(routes)].sort(),
    violations: violations.filter((violation) => !allowlistedViolations.includes(violation)),
    allowlisted,
  };
}

function readRepoFile(relativePath) {
  return readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function deriveCatalogRoutes(catalogSource) {
  return [...catalogSource.matchAll(/internal\(\s*'([^']+)'/g)].map((match) => match[1]);
}

function routeSourceFor(catalogSource) {
  const routes = [...deriveCatalogRoutes(catalogSource), ...UTILITY_ROUTES];
  return routes.map((route) => `view: '${route}'`).join('\n');
}

function snapshotFileNames() {
  const flavor = process.env.VISUAL_BASELINE_FLAVOR?.trim();
  const base = path.join(ROOT, SNAPSHOT_DIR);
  const dirs = flavor ? [path.join(base, flavor), base] : [base];
  const names = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      if (/\.png$/u.test(entry)) names.push(entry);
    }
  }
  return names;
}

function missingScreenshotCoverage(routes) {
  const names = snapshotFileNames();
  const missing = [];
  for (const route of routes) {
    for (const matrix of SCREENSHOT_MATRIX) {
      const pattern = new RegExp(`^settings-${route}-${matrix}-[^/]*[.]png$`, 'u');
      if (!names.some((name) => pattern.test(name))) {
        missing.push({ route, matrix });
      }
    }
  }
  return missing;
}

function buildReport() {
  const missingScannedFiles = SETTINGS_SCAN_FILES.filter(
    (file) => !existsSync(path.join(ROOT, file))
  );
  const catalogSource = existsSync(path.join(ROOT, CATALOG_SOURCE))
    ? readRepoFile(CATALOG_SOURCE)
    : '';
  const routerSource = existsSync(path.join(ROOT, ROUTER_SOURCE))
    ? readRepoFile(ROUTER_SOURCE)
    : '';
  const files = Object.fromEntries(
    SETTINGS_SCAN_FILES.filter((file) => existsSync(path.join(ROOT, file))).map((file) => [
      file,
      readRepoFile(file),
    ])
  );
  const contract = inspectSettingsSources({
    routeSource: routeSourceFor(catalogSource),
    files,
  });
  const routes = contract.routes;
  const missingPageRoots = routes.filter((route) => !routerSource.includes(`case '${route}':`));
  const missingScreenshots = missingScreenshotCoverage(routes);
  return {
    routes,
    scannedFiles: Object.keys(files),
    violations: contract.violations,
    allowlisted: contract.allowlisted,
    missingScannedFiles,
    missingPageRoots,
    missingScreenshots,
    pass:
      contract.violations.length === 0 &&
      missingPageRoots.length === 0 &&
      missingScreenshots.length === 0 &&
      missingScannedFiles.length === 0,
  };
}

function summary(report) {
  const lines = [
    `Settings alignment report — routes: ${report.routes.length}`,
    `scanned files: ${report.scannedFiles.length}`,
    `violations: ${report.violations.length}`,
    `allowlisted: ${report.allowlisted.length}`,
    `missing page roots: ${report.missingPageRoots.length || 'none'}`,
    `missing screenshots: ${report.missingScreenshots.length || 'none'}`,
  ];
  for (const violation of report.violations) {
    lines.push(`VIOLATION ${violation.file} [${violation.rule}] "${violation.match}"`);
  }
  for (const entry of report.allowlisted) {
    lines.push(`allowlisted ${entry.file} [${entry.rule}] "${entry.match}" - ${entry.reason}`);
  }
  for (const route of report.missingPageRoots) {
    lines.push(`MISSING PAGE ROOT ${route} - no content-router case`);
  }
  for (const item of report.missingScreenshots) {
    lines.push(`MISSING SCREENSHOT ${item.route}/${item.matrix}`);
  }
  lines.push(report.pass ? 'PASS' : 'FAIL');
  return lines.join('\n');
}

function isMain() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  return path.resolve(argv1) === fileURLToPath(import.meta.url);
}

if (isMain()) {
  const report = buildReport();
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${summary(report)}\n`);
  }
  process.exit(report.pass ? 0 : 1);
}
