import type { ProductShellCapabilities } from '../../../shared/types/product-shell-capabilities';

export const ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES = {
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
} as const satisfies ProductShellCapabilities;
