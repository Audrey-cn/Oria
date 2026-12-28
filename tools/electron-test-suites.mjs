const SPEC_ROOT = 'tests/electron';

export const ELECTRON_SUITE_CATEGORIES = Object.freeze([
  'oria-core-source',
  'authority-neutral',
  'legacy-audit',
  'packaged',
]);

export const ELECTRON_TEST_SUITES = {
  'oria-core-source': [
    'companion-desktop.spec.ts',
    'oria-core-first-message-no-welcome-flash.spec.ts',
    'oria-core-streaming-tools-visibility.spec.ts',
    'oria-core-streaming-tools-mac-dup.spec.ts',
    'oria-core-artifacts-inline-preview.spec.ts',
    'oria-core-session-delete.spec.ts',
    'oria-core-ux4-quick-look.spec.ts',
    'oria-core-ux4-mac-acceptance.spec.ts',
    'oria-core-chat-shell.spec.ts',
    'oria-core-ponytail.spec.ts',
    'oria-core-first-model.spec.ts',
    'oria-core-subagents-panel.spec.ts',
    'oria-core-team-lineage.spec.ts',
    'oria-core-workspace-tab-engine.spec.ts',
    'oria-core-model-authority.spec.ts',
    'codex-settings-alignment.spec.ts',
    'codex-sidebar-alignment.spec.ts',
    'codex-summary-panel-alignment.spec.ts',
    'privacy-dock.spec.ts',
    'window-drag-regions.spec.ts',
    'window-resume.spec.ts',
    'oria-core-conversation-scope.spec.ts',
    'oria-core-profile-handoff-workflows.spec.ts',
    'oria-core-canonical-handoff.spec.ts',
    'oria-core-canonical-archive.spec.ts',
    'oria-core-ssh-workspace.spec.ts',
    'oria-core-project-worktree-actions.spec.ts',
    'oria-engine-lifecycle.spec.ts',
    'oria-engine-preload.spec.ts',
    'settings-reliability.spec.ts',
    'oria-core-turn-queue.spec.ts',
    'oria-core-ci-smoke.spec.ts',
    'thread-header-menu.spec.ts',
    'composer-turn-control.spec.ts',
    'context-timeline-accessibility.spec.ts',
    'oria-core-approval-lifecycle.spec.ts',
    'task-canvas-visual-hierarchy.spec.ts',
    'task-switcher-queue.spec.ts',
    'terminal-reconnect.spec.ts',
  ],
  'authority-neutral': [
    'advisory-flow.spec.ts',
    'automation-relaunch-recovery.spec.ts',
    'canonical-native-flow.spec.ts',
    'connector-broker-lifecycle.spec.ts',
    'feature-flag-runtime-authority.spec.ts',
    'ipc-integration.spec.ts',
    'mcp-oauth-boundary.spec.ts',
    'professional-coding-flow.spec.ts',
  ],
  'legacy-audit': [
    'agent-capability-import.spec.ts',
    'backend-driven-lifecycle.spec.ts',
    'backend-driven-ui-parity.spec.ts',
    'capability-center-unification.spec.ts',
    'cua-driver-source-lifecycle.spec.ts',
    'mcp-oauth-legacy-lifecycle.spec.ts',
    'mcp-static-credential-legacy-lifecycle.spec.ts',
    'plugin-legacy-registry-migration.spec.ts',
    'sidebar-render-loop-smoke.spec.ts',
    'smoke.spec.ts',
    'unified-permission-engine.spec.ts',
  ],
  packaged: [
    { file: 'rpe-composer-rehearsal.spec.ts', profile: 'rpe-candidate' },
    { file: 'backend-driven-packaged-lifecycle.spec.ts', profile: 'default' },
    { file: 'connector-broker-packaged.spec.ts', profile: 'default' },
    { file: 'oria-core-mcp-packaged.spec.ts', profile: 'default' },
    { file: 'oria-core-packaged-runtime.spec.ts', profile: 'default' },
    { file: 'oria-core-ponytail-packaged.spec.ts', profile: 'default' },
    { file: 'oria-core-voice-cancel-packaged.spec.ts', profile: 'default' },
    { file: 'cua-driver-packaged-lifecycle.spec.ts', profile: 'cua-live' },
  ],
};

ELECTRON_TEST_SUITES['oria-core-source'].push('oria-core-agents-and-channels.spec.ts');

function entryFile(entry) {
  return typeof entry === 'string' ? entry : entry.file;
}

export function validateElectronTestSuites({ discoveredFiles, suites = ELECTRON_TEST_SUITES }) {
  const errors = [];
  const categories = Object.keys(suites);
  const unknownCategories = categories.filter(
    (category) => !ELECTRON_SUITE_CATEGORIES.includes(category)
  );
  for (const category of unknownCategories) {
    errors.push(`Unknown Electron suite category: ${category}`);
  }
  if (categories.join('\0') !== ELECTRON_SUITE_CATEGORIES.join('\0')) {
    errors.push(`Electron suite category order must be: ${ELECTRON_SUITE_CATEGORIES.join(', ')}`);
  }

  const membership = new Map();
  for (const category of ELECTRON_SUITE_CATEGORIES) {
    for (const entry of suites[category] ?? []) {
      const file = entryFile(entry);
      if (!file.endsWith('.spec.ts')) {
        errors.push(`Invalid Electron spec path: ${file}`);
      }
      const owners = membership.get(file) ?? [];
      owners.push(category);
      membership.set(file, owners);
    }
  }

  for (const [file, owners] of membership) {
    if (owners.length > 1) {
      errors.push(`Duplicate Electron spec: ${file} (${owners.join(', ')})`);
    }
    if (!discoveredFiles.includes(file)) {
      errors.push(`Missing Electron spec: ${file}`);
    }
  }
  for (const file of discoveredFiles) {
    if (!membership.has(file)) {
      errors.push(`Unclassified Electron spec: ${file}`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function selectElectronSpecs({
  categories,
  packagedProfile,
  suites = ELECTRON_TEST_SUITES,
}) {
  const files = [];
  for (const category of categories) {
    if (!ELECTRON_SUITE_CATEGORIES.includes(category)) {
      throw new Error(`Unknown Electron suite category: ${category}`);
    }
    for (const entry of suites[category] ?? []) {
      if (
        category === 'packaged' &&
        packagedProfile !== undefined &&
        typeof entry !== 'string' &&
        entry.profile !== packagedProfile
      ) {
        continue;
      }
      files.push(`${SPEC_ROOT}/${entryFile(entry)}`);
    }
  }
  return files;
}
