const key = (profile: string | null) => `oria.model-speed.v1.${JSON.stringify(profile)}`;

const listeners = new Set<(profile: string | null, fast: boolean) => void>();

export function subscribeProfileModelSpeed(
  listener: (profile: string | null, fast: boolean) => void
) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readProfileModelSpeed(profile: string | null): boolean {
  try {
    return localStorage.getItem(key(profile)) === 'fast';
  } catch {
    return false;
  }
}

export function writeProfileModelSpeed(profile: string | null, fast: boolean): void {
  localStorage.setItem(key(profile), fast ? 'fast' : 'normal');
  for (const listener of listeners) listener(profile, fast);
}
