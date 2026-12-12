import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import type { ChatMessage } from '../../../entities/session';

type Choices = Record<string, boolean>;
const ChoicesContext = createContext<{
  choices: Choices;
  set: (key: string, value: boolean) => void;
} | null>(null);
export const TurnDisclosureScope = createContext<string | undefined>(undefined);

export function TurnDisclosures({
  scope,
  messages,
  children,
}: {
  scope: string;
  messages?: readonly ChatMessage[];
  children: ReactNode;
}) {
  const storageKey = 'oria:turn-disclosures:' + scope;
  const [choices, setChoices] = useState<Choices>(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '{}');
      if (saved && typeof saved === 'object')
        return Object.fromEntries(Object.entries(saved).filter(([, v]) => typeof v === 'boolean'));
    } catch {
      /* Storage is optional in private and embedded surfaces. */
    }
    return {};
  });
  const current = useRef(choices);
  const save = useCallback(
    (next: Choices) => {
      current.current = next;
      setChoices(next);
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* Keep in memory. */
      }
    },
    [storageKey]
  );
  const aliases = useMemo(() => {
    const result = new Map<string, string>();
    for (const row of messages ?? []) {
      if (row.role === 'user' && row.optimisticUserId && row.oriaCoreRowId != null)
        result.set(row.optimisticUserId, 'row:' + row.oriaCoreRowId);
    }
    return result;
  }, [messages]);
  useLayoutEffect(() => {
    if (!aliases.size) return;
    let next: Choices | undefined;
    for (const [key, value] of Object.entries(current.current)) {
      let ids: unknown;
      try {
        ids = JSON.parse(key);
      } catch {
        continue;
      }
      if (!Array.isArray(ids) || ids.length !== 2) continue;
      const canonical = aliases.get(ids[0]);
      if (!canonical) continue;
      const newKey = JSON.stringify([canonical, ids[1]]);
      next ??= { ...current.current };
      next[newKey] ??= value;
      delete next[key];
    }
    if (next) save(next);
  }, [aliases, save]);
  const set = (key: string, value: boolean) => {
    save(
      Object.fromEntries(
        [...Object.entries(current.current).filter(([id]) => id !== key), [key, value]].slice(-512)
      )
    );
  };
  return <ChoicesContext.Provider value={{ choices, set }}>{children}</ChoicesContext.Provider>;
}

/** Only explicit user choices persist. Untouched defaults follow the current phase. */
export function useTurnDisclosure(
  id: string | undefined,
  defaultOpen: boolean,
  revealChildren: boolean | readonly string[] = false
) {
  const store = useContext(ChoicesContext);
  const turn = useContext(TurnDisclosureScope);
  const [local, setLocal] = useState<boolean>();
  const key = id && turn ? JSON.stringify([turn, id]) : undefined;
  if (!key || !store) return [local ?? defaultOpen, setLocal] as const;
  const childOpen = Array.isArray(revealChildren)
    ? revealChildren.some((childId) => store.choices[JSON.stringify([turn, childId])])
    : revealChildren &&
      Object.keys(store.choices).some(
        (childKey) =>
          childKey !== key &&
          childKey.startsWith('[' + JSON.stringify(turn) + ',') &&
          store.choices[childKey]
      );
  return [
    store.choices[key] ?? (defaultOpen || childOpen),
    (value: boolean) => store.set(key, value),
  ] as const;
}
