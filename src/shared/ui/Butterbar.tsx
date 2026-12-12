import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

export interface ButterbarItem {
  id: string;
  message: ReactNode;
  action?: { label: string; onClick: () => void };
}

let items: readonly ButterbarItem[] = [];
const listeners = new Set<() => void>();
const publish = (next: readonly ButterbarItem[]) => {
  items = next;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Register a notice and return a disposer scoped to this registration. */
export function registerButterbar(item: ButterbarItem): () => void {
  publish([...items.filter((entry) => entry.id !== item.id), item]);
  return () => {
    if (items.includes(item)) publish(items.filter((entry) => entry !== item));
  };
}
export function useButterbarItems() {
  return useSyncExternalStore(
    subscribe,
    () => items,
    () => items
  );
}
export function Butterbar() {
  const notices = useButterbarItems();
  const [activeId, setActiveId] = useState<string>();
  const [paused, setPaused] = useState(false);
  const index = Math.max(
    0,
    notices.findIndex((entry) => entry.id === activeId)
  );
  const item = notices[index];
  useEffect(() => {
    if (paused || notices.length < 2 || !item) return;
    const timer = window.setTimeout(
      () => setActiveId(notices[(index + 1) % notices.length].id),
      3000
    );
    return () => window.clearTimeout(timer);
  }, [notices, index, item, paused]);
  if (!item) return null;
  return (
    <div
      role="region"
      aria-label="Notices"
      data-slot="butterbar"
      className="flex h-6 shrink-0 items-center justify-center gap-2 bg-control px-2 text-[11px] text-text-200"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false);
      }}
    >
      <span className="min-w-0 truncate">{item.message}</span>
      {item.action && (
        <button type="button" onClick={item.action.onClick} className="shrink-0 underline">
          {item.action.label}
        </button>
      )}
      {notices.length > 1 && (
        <span className="flex shrink-0 gap-1">
          {notices.map((entry, i) => (
            <button
              type="button"
              key={entry.id}
              aria-label={`Notice ${i + 1}`}
              aria-current={i === index}
              onClick={() => setActiveId(entry.id)}
              className={i === index ? 'text-text-100' : 'text-text-500'}
            >
              ●
            </button>
          ))}
        </span>
      )}
    </div>
  );
}
