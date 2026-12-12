import { describe, expect, it } from 'vitest';
import { FULL_PRODUCT_SHELL_CAPABILITIES } from '../../src/shared/types/product-shell-capabilities';
import { ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES } from '../../src/modules/oria-shell/model/oriaCoreProductShellCapabilities';

describe('product shell capability descriptors', () => {
  it('keeps the existing complete shell as the opt-in full default', () => {
    expect(FULL_PRODUCT_SHELL_CAPABILITIES).toEqual({
      header: {
        progress: true,
        workspace: true,
        goal: true,
        pin: true,
        rename: true,
        gitActions: true,
      },
      sidebar: {
        sessionRename: true,
        sessionDelete: true,
        projectDelete: true,
        help: true,
      },
      composer: { runningSubmit: 'queue', attachments: true, goal: true },
      settings: {
        archivedSessions: true,
        sections: {
          general: true,
          models: true,
          permissions: true,
          capabilities: true,
          dataPrivacy: true,
          advanced: true,
        },
        advancedSections: {
          interface: true,
          shortcuts: true,
          externalAdvisers: true,
          selfCheck: true,
          logs: true,
          about: true,
        },
      },
    });
  });

  it('publishes the controls backed by the integrated Hermes shell', () => {
    expect(ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES).toEqual({
      header: {
        progress: true,
        workspace: true,
        goal: false,
        pin: true,
        rename: true,
        gitActions: true,
      },
      sidebar: {
        sessionRename: true,
        sessionDelete: true,
        projectDelete: true,
        help: false,
      },
      composer: {
        runningSubmit: 'queue',
        attachments: true,
        goal: true,
        desktopParity: {
          attachments: 'available',
          fileReferences: 'available',
          folderReferences: 'hidden',
          urlReferences: 'available',
          slashCommands: 'available',
          errorRecovery: {
            retry: true,
            diagnostics: true,
            repair: true,
            settings: true,
          },
        },
      },
      settings: {
        archivedSessions: true,
        sections: {
          general: true,
          models: true,
          permissions: true,
          capabilities: false,
          dataPrivacy: true,
          advanced: true,
        },
        advancedSections: {
          interface: true,
          shortcuts: true,
          externalAdvisers: false,
          selfCheck: true,
          logs: true,
          about: true,
        },
      },
    });
  });

  it('keeps unavailable Hermes Desktop composer affordances fail-closed', () => {
    expect(ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.composer).toMatchObject({
      runningSubmit: 'queue',
      goal: true,
    });

    expect(ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.composer.desktopParity).toEqual({
      attachments: 'available',
      fileReferences: 'available',
      folderReferences: 'hidden',
      urlReferences: 'available',
      slashCommands: 'available',
      errorRecovery: {
        retry: true,
        diagnostics: true,
        repair: true,
        settings: true,
      },
    });
  });
});
