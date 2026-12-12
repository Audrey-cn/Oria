export type RunningTurnSubmitAction = 'queue' | 'steer' | 'hidden';
export type ComposerAffordanceState = 'available' | 'disabled' | 'hidden';

export interface ComposerDesktopParityCapabilities {
  attachments: ComposerAffordanceState;
  fileReferences: ComposerAffordanceState;
  folderReferences: ComposerAffordanceState;
  urlReferences: ComposerAffordanceState;
  slashCommands: ComposerAffordanceState;
  errorRecovery: {
    retry: boolean;
    diagnostics: boolean;
    repair: boolean;
    settings: boolean;
  };
}

export interface ProductShellCapabilities {
  header: {
    progress: boolean;
    workspace: boolean;
    goal: boolean;
    pin: boolean;
    rename: boolean;
    gitActions: boolean;
  };
  sidebar: {
    sessionRename: boolean;
    sessionDelete: boolean;
    projectDelete: boolean;
    help: boolean;
  };
  composer: {
    runningSubmit: RunningTurnSubmitAction;
    attachments: boolean;
    goal: boolean;
    desktopParity?: ComposerDesktopParityCapabilities;
  };
  settings: {
    archivedSessions: boolean;
    sections: {
      general: boolean;
      models: boolean;
      permissions: boolean;
      capabilities: boolean;
      dataPrivacy: boolean;
      advanced: boolean;
    };
    advancedSections: {
      interface: boolean;
      shortcuts: boolean;
      externalAdvisers: boolean;
      selfCheck: boolean;
      logs: boolean;
      about: boolean;
    };
  };
}

export const FULL_PRODUCT_SHELL_CAPABILITIES = {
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
} as const satisfies ProductShellCapabilities;
