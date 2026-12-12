export interface InstanceAuthorityApp {
  requestSingleInstanceLock(): boolean;
  on(event: 'second-instance', listener: (event: unknown, argv: string[]) => void): unknown;
  quit(): void;
}

export interface PrimaryInstanceAuthority {
  bindRestorePrimaryWindow(handler: () => void): void;
  bindSecondInstanceArguments(handler: (argv: string[]) => void): void;
}

export function acquirePrimaryInstanceAuthority(
  app: InstanceAuthorityApp
): PrimaryInstanceAuthority | undefined {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return undefined;
  }

  let restorePrimaryWindow: (() => void) | undefined;
  let restorePending = false;
  let secondInstanceArguments: ((argv: string[]) => void) | undefined;
  let pendingArguments: string[] | undefined;
  app.on('second-instance', (_event, argv) => {
    if (secondInstanceArguments) secondInstanceArguments(argv);
    else pendingArguments = argv;
    if (restorePrimaryWindow) {
      restorePrimaryWindow();
      return;
    }
    restorePending = true;
  });

  return {
    bindRestorePrimaryWindow(handler) {
      restorePrimaryWindow = handler;
      if (!restorePending) return;
      restorePending = false;
      handler();
    },
    bindSecondInstanceArguments(handler) {
      secondInstanceArguments = handler;
      if (!pendingArguments) return;
      const argv = pendingArguments;
      pendingArguments = undefined;
      handler(argv);
    },
  };
}
