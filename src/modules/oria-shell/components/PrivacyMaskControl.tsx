import { Eye, EyeOff } from 'lucide-react';
import { useSyncExternalStore } from 'react';

const storageKey = 'oria:privacy-mask';
const storeKey = Symbol.for('oria.privacy-mask-store');
const disabled = () => false;

function readInitialValue(window: Window): boolean {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(storageKey);
  } catch {
    // The legacy preference can still be available.
  }
  try {
    const legacy = window.sessionStorage.getItem(storageKey);
    if (legacy === null) return stored === 'true';
    if (stored === null) {
      stored = legacy;
      window.localStorage.setItem(storageKey, stored);
    }
    window.sessionStorage.removeItem(storageKey);
  } catch {
    // Keep the preference in memory if storage is unavailable.
  }
  return stored === 'true';
}

function createPrivacyMaskStore(window: Window) {
  let enabled = readInitialValue(window);
  const listeners = new Set<() => void>();

  const apply = (value: boolean) => {
    enabled = value;
    const root = window.document.documentElement;
    if (enabled) root.dataset.privacyMask = 'true';
    else delete root.dataset.privacyMask;
    for (const listener of listeners) listener();
  };

  const setEnabled = (value: boolean) => {
    try {
      window.localStorage.setItem(storageKey, String(value));
    } catch {
      // The mask still applies for this window.
    }
    apply(value);
  };

  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey && event.key !== null) return;
    try {
      const storage = window.localStorage;
      if (event.storageArea !== storage) return;
      apply(storage.getItem(storageKey) === 'true');
    } catch {
      // Keep the current value if storage becomes unavailable.
    }
  };

  const toggle = () => setEnabled(!enabled);
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.altKey &&
      event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      (event.code === 'KeyP' || event.key.toLowerCase() === 'p') &&
      !event.repeat
    ) {
      event.preventDefault();
      toggle();
    }
  };

  apply(enabled);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('storage', onStorage);
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => enabled,
    setEnabled,
    toggle,
    dispose() {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('storage', onStorage);
    },
  };
}

const renderer =
  typeof window === 'undefined'
    ? undefined
    : (window as Window & { [storeKey]?: ReturnType<typeof createPrivacyMaskStore> });
const store = renderer && (renderer[storeKey] ??= createPrivacyMaskStore(renderer));
const subscribeOnServer = () => () => {};
import.meta.hot?.dispose(() => {
  if (renderer?.[storeKey] !== store || !store) return;
  store.dispose();
  delete renderer[storeKey];
});

export function PrivacyMaskControl({ language }: { language: 'zh' | 'en' }) {
  const enabled = useSyncExternalStore(
    store?.subscribe ?? subscribeOnServer,
    store?.getSnapshot ?? disabled,
    disabled
  );
  const label = language === 'zh' ? '录屏隐私遮罩 (⌥⇧P)' : 'Screen-share privacy mask (⌥⇧P)';
  return (
    <span className="no-drag inline-flex shrink-0 items-center gap-1" data-privacy-mask-control>
      {enabled && (
        <button
          type="button"
          onClick={() => store?.setEnabled(false)}
          className="h-6 rounded-full border border-border-subtle bg-control px-2 text-[11px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
        >
          {language === 'zh' ? '隐私遮罩已开启' : 'Privacy mask on'}
        </button>
      )}
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={enabled}
        onClick={store?.toggle}
        className={`flex h-8 w-8 items-center justify-center rounded-[10px] transition-colors ${
          enabled
            ? 'bg-control-hover text-text-100'
            : 'text-text-400 hover:bg-control-hover hover:text-text-100'
        }`}
      >
        {enabled ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
      </button>
    </span>
  );
}
