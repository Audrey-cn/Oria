import { readMigratedStorageItem, writeMigratedStorageItem } from './oriaStorage';
export const botAppearanceStorageKey = 'oria:bot-appearance:v1';
export const legacyBotAppearanceStorageKey = 'new-cc-bot-appearance:v1';
export const botAppearanceChangedEvent = 'oria:bot-appearance-changed';

// Match the public Oria Core named-profile contract. Default uses a separate identity;
// whitespace and case must not silently select another profile's appearance.
const isNamedProfile = (profile: string) =>
  typeof profile === 'string' &&
  profile !== 'default' &&
  /^[a-z0-9][a-z0-9_-]{0,63}$/u.test(profile);

function updateStore(update: (store: Record<string, unknown>) => boolean): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = readMigratedStorageItem(
      botAppearanceStorageKey,
      legacyBotAppearanceStorageKey,
      window.localStorage
    );
    if (!raw) return;
    const store: unknown = JSON.parse(raw);
    if (store === null || typeof store !== 'object' || Array.isArray(store)) return;
    if (!update(store as Record<string, unknown>)) return;
    // Both keys live in one JSON document: a failed write retains the full source.
    writeMigratedStorageItem(
      botAppearanceStorageKey,
      JSON.stringify(store),
      legacyBotAppearanceStorageKey,
      window.localStorage
    );
    window.dispatchEvent(new Event(botAppearanceChangedEvent));
  } catch {
    // Preferences are best effort. A storage failure must not turn an already
    // committed native profile mutation into a failure that callers might retry.
  }
}

/** Move the source identity in one write; stale destination customization is replaced. */
export function migrateBotAppearanceProfile(fromProfile: string, toProfile: string): void {
  if (!isNamedProfile(fromProfile) || !isNamedProfile(toProfile) || fromProfile === toProfile) {
    return;
  }
  updateStore((store) => {
    const fromKey = `profile:${fromProfile}`;
    if (!Object.prototype.hasOwnProperty.call(store, fromKey)) return false;
    store[`profile:${toProfile}`] = store[fromKey];
    delete store[fromKey];
    return true;
  });
}

/** Remove only a confirmed deleted named profile's persisted customization. */
export function removeBotAppearanceProfile(profile: string): void {
  if (!isNamedProfile(profile)) return;
  updateStore((store) => {
    const key = `profile:${profile}`;
    if (!Object.prototype.hasOwnProperty.call(store, key)) return false;
    delete store[key];
    return true;
  });
}
