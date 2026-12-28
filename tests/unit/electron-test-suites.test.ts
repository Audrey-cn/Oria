import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ELECTRON_SUITE_CATEGORIES,
  ELECTRON_TEST_SUITES,
  selectElectronSpecs,
  validateElectronTestSuites,
} from '../../tools/electron-test-suites.mjs';
import {
  buildElectronTestRun,
  parseElectronTestArguments,
  runElectronTests,
} from '../../tools/run-electron-tests.mjs';

const discoveredFiles = readdirSync('tests/electron')
  .filter((file) => file.endsWith('.spec.ts'))
  .sort();

describe('Electron suite manifest', () => {
  it('classifies every discovered spec exactly once', () => {
    expect(validateElectronTestSuites({ discoveredFiles })).toEqual({ ok: true, errors: [] });
  });

  it('requires separate source and packaged lifecycle entry specs', () => {
    expect(discoveredFiles).toEqual(
      expect.arrayContaining([
        'backend-driven-lifecycle.spec.ts',
        'backend-driven-packaged-lifecycle.spec.ts',
        'cua-driver-source-lifecycle.spec.ts',
        'cua-driver-packaged-lifecycle.spec.ts',
      ])
    );
  });

  it('rejects an unclassified new spec', () => {
    expect(
      validateElectronTestSuites({ discoveredFiles: [...discoveredFiles, 'new.spec.ts'] }).errors
    ).toContain('Unclassified Electron spec: new.spec.ts');
  });

  it('rejects duplicate membership', () => {
    const suites = structuredClone(ELECTRON_TEST_SUITES);
    suites['authority-neutral'].push(suites['oria-core-source'][0]);

    expect(validateElectronTestSuites({ discoveredFiles, suites }).errors).toEqual(
      expect.arrayContaining([expect.stringContaining('Duplicate Electron spec')])
    );
  });

  it('keeps category order stable', () => {
    expect(ELECTRON_SUITE_CATEGORIES).toEqual([
      'oria-core-source',
      'authority-neutral',
      'legacy-audit',
      'packaged',
    ]);
  });

  it('keeps the default selection Hermes-first', () => {
    expect(selectElectronSpecs({ categories: ['oria-core-source', 'authority-neutral'] })).toEqual([
      'tests/electron/companion-desktop.spec.ts',
      'tests/electron/oria-core-first-message-no-welcome-flash.spec.ts',
      'tests/electron/oria-core-streaming-tools-visibility.spec.ts',
      'tests/electron/oria-core-streaming-tools-mac-dup.spec.ts',
      'tests/electron/oria-core-artifacts-inline-preview.spec.ts',
      'tests/electron/oria-core-session-delete.spec.ts',
      'tests/electron/oria-core-ux4-quick-look.spec.ts',
      'tests/electron/oria-core-ux4-mac-acceptance.spec.ts',
      'tests/electron/oria-core-chat-shell.spec.ts',
      'tests/electron/oria-core-ponytail.spec.ts',
      'tests/electron/oria-core-first-model.spec.ts',
      'tests/electron/oria-core-subagents-panel.spec.ts',
      'tests/electron/oria-core-team-lineage.spec.ts',
      'tests/electron/oria-core-workspace-tab-engine.spec.ts',
      'tests/electron/oria-core-model-authority.spec.ts',
      'tests/electron/codex-settings-alignment.spec.ts',
      'tests/electron/codex-sidebar-alignment.spec.ts',
      'tests/electron/codex-summary-panel-alignment.spec.ts',
      'tests/electron/privacy-dock.spec.ts',
      'tests/electron/window-drag-regions.spec.ts',
      'tests/electron/window-resume.spec.ts',
      'tests/electron/oria-core-conversation-scope.spec.ts',
      'tests/electron/oria-core-profile-handoff-workflows.spec.ts',
      'tests/electron/oria-core-canonical-handoff.spec.ts',
      'tests/electron/oria-core-canonical-archive.spec.ts',
      'tests/electron/oria-core-ssh-workspace.spec.ts',
      'tests/electron/oria-core-project-worktree-actions.spec.ts',
      'tests/electron/oria-engine-lifecycle.spec.ts',
      'tests/electron/oria-engine-preload.spec.ts',
      'tests/electron/settings-reliability.spec.ts',
      'tests/electron/oria-core-turn-queue.spec.ts',
      'tests/electron/oria-core-ci-smoke.spec.ts',
      'tests/electron/thread-header-menu.spec.ts',
      'tests/electron/composer-turn-control.spec.ts',
      'tests/electron/context-timeline-accessibility.spec.ts',
      'tests/electron/oria-core-approval-lifecycle.spec.ts',
      'tests/electron/task-canvas-visual-hierarchy.spec.ts',
      'tests/electron/task-switcher-queue.spec.ts',
      'tests/electron/terminal-reconnect.spec.ts',
      'tests/electron/oria-core-agents-and-channels.spec.ts',
      'tests/electron/advisory-flow.spec.ts',
      'tests/electron/automation-relaunch-recovery.spec.ts',
      'tests/electron/canonical-native-flow.spec.ts',
      'tests/electron/connector-broker-lifecycle.spec.ts',
      'tests/electron/feature-flag-runtime-authority.spec.ts',
      'tests/electron/ipc-integration.spec.ts',
      'tests/electron/mcp-oauth-boundary.spec.ts',
      'tests/electron/professional-coding-flow.spec.ts',
    ]);
  });

  it('routes profile handoff acceptance through Hermes source only', () => {
    const profileHandoffSpec = 'tests/electron/oria-core-profile-handoff-workflows.spec.ts';

    expect(selectElectronSpecs({ categories: ['oria-core-source'] })).toContain(profileHandoffSpec);
    expect(selectElectronSpecs({ categories: ['authority-neutral'] })).not.toContain(
      profileHandoffSpec
    );
  });

  it('routes model authority acceptance through Hermes source only', () => {
    const modelAuthoritySpec = 'tests/electron/oria-core-model-authority.spec.ts';

    expect(selectElectronSpecs({ categories: ['oria-core-source'] })).toContain(modelAuthoritySpec);
    expect(selectElectronSpecs({ categories: ['authority-neutral'] })).not.toContain(
      modelAuthoritySpec
    );
  });

  it('routes Agents and Profile channels acceptance through Hermes source only', () => {
    const agentsAndChannelsSpec = 'tests/electron/oria-core-agents-and-channels.spec.ts';

    expect(selectElectronSpecs({ categories: ['oria-core-source'] })).toContain(
      agentsAndChannelsSpec
    );
    expect(selectElectronSpecs({ categories: ['authority-neutral'] })).not.toContain(
      agentsAndChannelsSpec
    );
  });

  it('routes explicit conversation scope acceptance through Hermes source only', () => {
    const conversationScopeSpec = 'tests/electron/oria-core-conversation-scope.spec.ts';

    expect(selectElectronSpecs({ categories: ['oria-core-source'] })).toContain(
      conversationScopeSpec
    );
    expect(selectElectronSpecs({ categories: ['authority-neutral'] })).not.toContain(
      conversationScopeSpec
    );
  });

  it('keeps compatibility imports in source builds and current lifecycle tests in production', () => {
    expect(selectElectronSpecs({ categories: ['legacy-audit'] })).toEqual(
      expect.arrayContaining([
        'tests/electron/mcp-oauth-legacy-lifecycle.spec.ts',
        'tests/electron/mcp-static-credential-legacy-lifecycle.spec.ts',
      ])
    );
    expect(selectElectronSpecs({ categories: ['packaged'], packagedProfile: 'default' })).toEqual(
      expect.arrayContaining([
        'tests/electron/backend-driven-packaged-lifecycle.spec.ts',
        'tests/electron/oria-core-mcp-packaged.spec.ts',
      ])
    );
    expect(() =>
      buildElectronTestRun(
        parseElectronTestArguments(['--category', 'packaged', '--profile', 'legacy-qa'])
      )
    ).toThrow('selection is empty');
  });

  it('keeps scoped RPE rehearsal out of the stable desktop profile', () => {
    const spec = 'tests/electron/rpe-composer-rehearsal.spec.ts';
    expect(
      selectElectronSpecs({ categories: ['packaged'], packagedProfile: 'rpe-candidate' })
    ).toEqual([spec]);
    expect(
      selectElectronSpecs({ categories: ['packaged'], packagedProfile: 'default' })
    ).not.toContain(spec);
  });

  it('selects packaged files by profile', () => {
    expect(selectElectronSpecs({ categories: ['packaged'], packagedProfile: 'default' })).toContain(
      'tests/electron/oria-core-ponytail-packaged.spec.ts'
    );
    expect(selectElectronSpecs({ categories: ['packaged'], packagedProfile: 'cua-live' })).toEqual([
      'tests/electron/cua-driver-packaged-lifecycle.spec.ts',
    ]);
  });

  it('builds Playwright argv for the explicit Hermes-first selection', () => {
    const request = parseElectronTestArguments([
      '--category',
      'oria-core-source',
      '--category',
      'authority-neutral',
      '--build',
      '--',
      '--headed',
    ]);

    expect(buildElectronTestRun(request)).toEqual({
      build: true,
      categories: ['oria-core-source', 'authority-neutral'],
      packagedProfile: undefined,
      validateOnly: false,
      selectedFiles: [
        'tests/electron/companion-desktop.spec.ts',
        'tests/electron/oria-core-first-message-no-welcome-flash.spec.ts',
        'tests/electron/oria-core-streaming-tools-visibility.spec.ts',
        'tests/electron/oria-core-streaming-tools-mac-dup.spec.ts',
        'tests/electron/oria-core-artifacts-inline-preview.spec.ts',
        'tests/electron/oria-core-session-delete.spec.ts',
        'tests/electron/oria-core-ux4-quick-look.spec.ts',
        'tests/electron/oria-core-ux4-mac-acceptance.spec.ts',
        'tests/electron/oria-core-chat-shell.spec.ts',
        'tests/electron/oria-core-ponytail.spec.ts',
        'tests/electron/oria-core-first-model.spec.ts',
        'tests/electron/oria-core-subagents-panel.spec.ts',
        'tests/electron/oria-core-team-lineage.spec.ts',
        'tests/electron/oria-core-workspace-tab-engine.spec.ts',
        'tests/electron/oria-core-model-authority.spec.ts',
        'tests/electron/codex-settings-alignment.spec.ts',
        'tests/electron/codex-sidebar-alignment.spec.ts',
        'tests/electron/codex-summary-panel-alignment.spec.ts',
        'tests/electron/privacy-dock.spec.ts',
        'tests/electron/window-drag-regions.spec.ts',
        'tests/electron/window-resume.spec.ts',
        'tests/electron/oria-core-conversation-scope.spec.ts',
        'tests/electron/oria-core-profile-handoff-workflows.spec.ts',
        'tests/electron/oria-core-canonical-handoff.spec.ts',
        'tests/electron/oria-core-canonical-archive.spec.ts',
        'tests/electron/oria-core-ssh-workspace.spec.ts',
        'tests/electron/oria-core-project-worktree-actions.spec.ts',
        'tests/electron/oria-engine-lifecycle.spec.ts',
        'tests/electron/oria-engine-preload.spec.ts',
        'tests/electron/settings-reliability.spec.ts',
        'tests/electron/oria-core-turn-queue.spec.ts',
        'tests/electron/oria-core-ci-smoke.spec.ts',
        'tests/electron/thread-header-menu.spec.ts',
        'tests/electron/composer-turn-control.spec.ts',
        'tests/electron/context-timeline-accessibility.spec.ts',
        'tests/electron/oria-core-approval-lifecycle.spec.ts',
        'tests/electron/task-canvas-visual-hierarchy.spec.ts',
        'tests/electron/task-switcher-queue.spec.ts',
        'tests/electron/terminal-reconnect.spec.ts',
        'tests/electron/oria-core-agents-and-channels.spec.ts',
        'tests/electron/advisory-flow.spec.ts',
        'tests/electron/automation-relaunch-recovery.spec.ts',
        'tests/electron/canonical-native-flow.spec.ts',
        'tests/electron/connector-broker-lifecycle.spec.ts',
        'tests/electron/feature-flag-runtime-authority.spec.ts',
        'tests/electron/ipc-integration.spec.ts',
        'tests/electron/mcp-oauth-boundary.spec.ts',
        'tests/electron/professional-coding-flow.spec.ts',
      ],
      playwrightArgs: [
        'playwright',
        'test',
        'tests/electron/companion-desktop.spec.ts',
        'tests/electron/oria-core-first-message-no-welcome-flash.spec.ts',
        'tests/electron/oria-core-streaming-tools-visibility.spec.ts',
        'tests/electron/oria-core-streaming-tools-mac-dup.spec.ts',
        'tests/electron/oria-core-artifacts-inline-preview.spec.ts',
        'tests/electron/oria-core-session-delete.spec.ts',
        'tests/electron/oria-core-ux4-quick-look.spec.ts',
        'tests/electron/oria-core-ux4-mac-acceptance.spec.ts',
        'tests/electron/oria-core-chat-shell.spec.ts',
        'tests/electron/oria-core-ponytail.spec.ts',
        'tests/electron/oria-core-first-model.spec.ts',
        'tests/electron/oria-core-subagents-panel.spec.ts',
        'tests/electron/oria-core-team-lineage.spec.ts',
        'tests/electron/oria-core-workspace-tab-engine.spec.ts',
        'tests/electron/oria-core-model-authority.spec.ts',
        'tests/electron/codex-settings-alignment.spec.ts',
        'tests/electron/codex-sidebar-alignment.spec.ts',
        'tests/electron/codex-summary-panel-alignment.spec.ts',
        'tests/electron/privacy-dock.spec.ts',
        'tests/electron/window-drag-regions.spec.ts',
        'tests/electron/window-resume.spec.ts',
        'tests/electron/oria-core-conversation-scope.spec.ts',
        'tests/electron/oria-core-profile-handoff-workflows.spec.ts',
        'tests/electron/oria-core-canonical-handoff.spec.ts',
        'tests/electron/oria-core-canonical-archive.spec.ts',
        'tests/electron/oria-core-ssh-workspace.spec.ts',
        'tests/electron/oria-core-project-worktree-actions.spec.ts',
        'tests/electron/oria-engine-lifecycle.spec.ts',
        'tests/electron/oria-engine-preload.spec.ts',
        'tests/electron/settings-reliability.spec.ts',
        'tests/electron/oria-core-turn-queue.spec.ts',
        'tests/electron/oria-core-ci-smoke.spec.ts',
        'tests/electron/thread-header-menu.spec.ts',
        'tests/electron/composer-turn-control.spec.ts',
        'tests/electron/context-timeline-accessibility.spec.ts',
        'tests/electron/oria-core-approval-lifecycle.spec.ts',
        'tests/electron/task-canvas-visual-hierarchy.spec.ts',
        'tests/electron/task-switcher-queue.spec.ts',
        'tests/electron/terminal-reconnect.spec.ts',
        'tests/electron/oria-core-agents-and-channels.spec.ts',
        'tests/electron/advisory-flow.spec.ts',
        'tests/electron/automation-relaunch-recovery.spec.ts',
        'tests/electron/canonical-native-flow.spec.ts',
        'tests/electron/connector-broker-lifecycle.spec.ts',
        'tests/electron/feature-flag-runtime-authority.spec.ts',
        'tests/electron/ipc-integration.spec.ts',
        'tests/electron/mcp-oauth-boundary.spec.ts',
        'tests/electron/professional-coding-flow.spec.ts',
        '--config',
        'playwright.electron.config.ts',
        '--headed',
      ],
    });
  });

  it('rejects a category flag without a value', () => {
    expect(() => parseElectronTestArguments(['--category'])).toThrow('--category requires a value');
  });

  it('requires packaged profiles only for packaged selections', () => {
    expect(() =>
      buildElectronTestRun(parseElectronTestArguments(['--category', 'packaged']))
    ).toThrow('Packaged Electron selection requires --profile');
    expect(() =>
      buildElectronTestRun(
        parseElectronTestArguments(['--category', 'oria-core-source', '--profile', 'default'])
      )
    ).toThrow('--profile is valid only with the packaged category');
  });

  it('preserves Playwright nonzero exit status for non-gating audits', () => {
    const calls: Array<{ command: string; args: string[]; shell: boolean }> = [];
    const status = runElectronTests(['--category', 'legacy-audit'], {
      cwd: process.cwd(),
      spawnSync(command: string, args: string[], options: { shell: boolean }) {
        calls.push({ command, args, shell: options.shell });
        return { status: 7 };
      },
    });

    expect(status).toBe(7);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ command: process.execPath, shell: false });
    expect(calls[0]?.args[0]).toMatch(/@playwright[/\\]test[/\\]cli\.js$/);
    expect(calls[0]?.args[1]).toBe('test');
  });

  it('routes public npm commands through explicit suite selections', () => {
    const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };

    expect(packageJson.scripts['test:electron']).toBe(
      'cross-env NEW_CC_SKIP_PACKAGED_E2E=1 node tools/run-electron-tests.mjs --build --category oria-core-source --category authority-neutral'
    );
    expect(packageJson.scripts['test:electron:oria-core']).toBe(
      'cross-env NEW_CC_SKIP_PACKAGED_E2E=1 node tools/run-electron-tests.mjs --build --category oria-core-source'
    );
    expect(packageJson.scripts['test:electron:legacy-audit']).toBe(
      'cross-env NEW_CC_SKIP_PACKAGED_E2E=1 node tools/run-electron-tests.mjs --build --category legacy-audit'
    );
    expect(packageJson.scripts['test:electron:packaged']).toBe(
      'cross-env NEW_CC_SKIP_PACKAGED_E2E=0 node tools/run-electron-tests.mjs --category packaged --profile default'
    );
  });
});
