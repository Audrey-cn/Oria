export interface ComputerUseState {
  isActive: boolean;
  startedAt: number | null;
  screenshotUrl: string | null;
  action: string | null;
  source?: 'browser' | 'ipc';
}

let currentState: ComputerUseState = {
  isActive: false,
  startedAt: null,
  screenshotUrl: null,
  action: null,
};

type StateChangeListener = (state: ComputerUseState) => void;
const listeners = new Set<StateChangeListener>();

const emergencyShortcuts = ['CommandOrControl+.', 'Escape'] as const;
const registeredShortcuts = new Set<string>();
type ShortcutRegistry = {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
};
let shortcutRegistry: ShortcutRegistry | undefined;
type EmergencyStopListener = () => void | Promise<void>;
const emergencyStopListeners = new Set<EmergencyStopListener>();
const gatewayActivities = new Set<symbol>();
let stopping: Promise<void> | undefined;

export function configureComputerUseEmergencyStop(registry: ShortcutRegistry): () => void {
  shortcutRegistry = registry;
  if (currentState.isActive || gatewayActivities.size) registerEmergencyShortcuts();
  return () => {
    unregisterEmergencyShortcuts();
    shortcutRegistry = undefined;
    stopComputerUse();
  };
}

export function registerComputerUseEmergencyStopListener(
  listener: EmergencyStopListener
): () => void {
  emergencyStopListeners.add(listener);
  return () => {
    emergencyStopListeners.delete(listener);
  };
}

export function trackGatewayComputerUse(): () => void {
  if (!currentState.isActive && !gatewayActivities.size) {
    try {
      registerEmergencyShortcuts();
    } catch (error) {
      console.warn('[ComputerUse] Could not register gateway emergency shortcuts', error);
    }
  }
  const activity = Symbol();
  gatewayActivities.add(activity);
  return () => {
    gatewayActivities.delete(activity);
    if (!currentState.isActive && !gatewayActivities.size) unregisterEmergencyShortcuts();
  };
}

export function emergencyStopComputerUse(): Promise<void> {
  if (stopping) return stopping;
  stopComputerUse();
  // A synchronous exception from one handler must still allow the others to stop.
  const results = [...emergencyStopListeners].map(async (listener) => listener());
  stopping = Promise.allSettled(results)
    .then((settled) => {
      if (settled.some((result) => result.status === 'rejected')) {
        throw new Error('One or more computer use actions could not be stopped.');
      }
    })
    .finally(() => {
      stopping = undefined;
    });
  return stopping;
}

function unregisterEmergencyShortcuts(): void {
  for (const shortcut of registeredShortcuts) shortcutRegistry?.unregister(shortcut);
  registeredShortcuts.clear();
}

function registerEmergencyShortcuts(): void {
  if (!shortcutRegistry) return;
  try {
    for (const shortcut of emergencyShortcuts) {
      if (
        shortcutRegistry.register(shortcut, () => {
          if (!registeredShortcuts.has(shortcut)) return;
          console.info('[ComputerUse] Emergency stop', { shortcut });
          void emergencyStopComputerUse().catch((error: unknown) => {
            console.warn('[ComputerUse] Cancellation failed', error);
          });
        })
      ) {
        registeredShortcuts.add(shortcut);
      } else {
        console.warn('[ComputerUse] Emergency shortcut unavailable', { shortcut });
      }
    }
  } catch (error) {
    unregisterEmergencyShortcuts();
    throw error;
  }
}

function notifyListeners(): void {
  const snapshot = { ...currentState };
  for (const listener of listeners) {
    // A closed renderer or failed observer must not strand an agent action as active.
    try {
      listener(snapshot);
    } catch {
      /* Continue notifying other live observers. */
    }
  }
}

export function startComputerUse(action: string, source: 'browser' | 'ipc' = 'browser'): void {
  if (!currentState.isActive && !gatewayActivities.size) registerEmergencyShortcuts();
  currentState = {
    isActive: true,
    startedAt: Date.now(),
    screenshotUrl: null,
    action,
    source,
  };
  notifyListeners();
}

export function stopComputerUse(): void {
  if (!gatewayActivities.size) unregisterEmergencyShortcuts();
  if (!currentState.isActive && currentState.screenshotUrl === null) return;
  currentState = {
    isActive: false,
    startedAt: null,
    screenshotUrl: null,
    action: null,
  };
  notifyListeners();
}

export function updateScreenshot(dataUrl: string): void {
  currentState = {
    ...currentState,
    screenshotUrl: dataUrl,
  };
  notifyListeners();
}

export function getComputerUseState(): ComputerUseState {
  return { ...currentState };
}

export function subscribeStateChange(listener: StateChangeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
