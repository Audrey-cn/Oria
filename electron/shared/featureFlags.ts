/**
 * Codex-style Feature Flags system.
 * Simple flag management with environment variable override and runtime toggles.
 */

type FlagValue = boolean | string | number;

const FLAGS = new Map<string, FlagValue>();
const ENV_SOURCE_FLAGS = new Set<string>();

export function readEnvFeatureFlags(env = process.env): Record<string, FlagValue> {
  const flags = new Map<string, FlagValue>();
  // Apply Oria values last so case-insensitive flag names retain prefix precedence.
  for (const prefix of ['NEW_CC_FLAG_', 'ORIA_FLAG_']) {
    for (const [key, rawValue] of Object.entries(env)) {
      if (!key.startsWith(prefix) || rawValue === undefined) continue;
      const name = key.slice(prefix.length).toLowerCase();
      if (rawValue === 'true' || rawValue === '1') flags.set(name, true);
      else if (rawValue === 'false' || rawValue === '0') flags.set(name, false);
      else if (!isNaN(Number(rawValue))) flags.set(name, Number(rawValue));
      else flags.set(name, rawValue);
    }
  }
  return Object.fromEntries(flags);
}

for (const [name, value] of Object.entries(readEnvFeatureFlags())) {
  ENV_SOURCE_FLAGS.add(name);
  FLAGS.set(name, value);
}

/** True when an environment override seeded the flag at startup. */
export function hasEnvFlagOverride(name: string): boolean {
  return ENV_SOURCE_FLAGS.has(name.toLowerCase());
}

export function setFlag(name: string, value: FlagValue) {
  FLAGS.set(name.toLowerCase(), value);
}

export function getFlag(name: string): FlagValue | undefined {
  return FLAGS.get(name.toLowerCase());
}

export function isEnabled(name: string): boolean {
  return FLAGS.get(name.toLowerCase()) === true;
}

/** Default flags — register at startup */
export function registerDefaultFlags(defaults: Record<string, FlagValue>) {
  for (const [name, value] of Object.entries(defaults)) {
    const key = name.toLowerCase();
    if (!FLAGS.has(key)) {
      FLAGS.set(key, value);
    }
  }
}

// Register baseline defaults
registerDefaultFlags({
  // Capability gates consumed by main IPC handlers (Computer Use/SSH) and the
  // preload Browser gate. The SSH setting and startup environment can override
  // this baseline through applyPersistedFeatureFlags.
  enableComputerUse: true,
  enableBrowser: true,
  enableSSH: true,
});
