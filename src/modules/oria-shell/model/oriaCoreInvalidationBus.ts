export type OriaCoreInvalidationDomain =
  'skills' | 'mcp' | 'cron' | 'memory' | 'workspace' | 'profiles' | 'config';

declare global {
  interface WindowEventMap {
    'oria-core:invalidate': CustomEvent<readonly OriaCoreInvalidationDomain[]>;
    'oria-core:invalidated': CustomEvent<readonly OriaCoreInvalidationDomain[]>;
  }
}

type RuntimeEvent = { type: string; payload?: unknown };
type Listener = (domains: readonly OriaCoreInvalidationDomain[]) => void;
interface InvalidationSource {
  oriaCore?: {
    onEvent?: (listener: (event: RuntimeEvent) => void) => (() => void) | undefined;
    onProfilesChanged?: (listener: () => void) => (() => void) | undefined;
  };
  focusTarget?: Partial<
    Pick<EventTarget, 'addEventListener' | 'removeEventListener' | 'dispatchEvent'>
  >;
}
const allDomains: readonly OriaCoreInvalidationDomain[] = [
  'skills',
  'mcp',
  'cron',
  'memory',
  'workspace',
  'profiles',
  'config',
];

function eventDomains(event: RuntimeEvent): readonly OriaCoreInvalidationDomain[] {
  const { type } = event;
  if (/^(cron|routine|scheduled)\./u.test(type)) return ['cron'];
  if (type === 'mcp.changed' || type === 'plugins.changed') return ['mcp', 'config'];
  if (type === 'memory.changed') return ['memory'];
  if (type === 'session.updated' || type === 'config.changed') return ['config'];
  if (type === 'message.complete') return ['workspace'];
  if (type !== 'tool.complete') return [];
  const payload =
    event.payload && typeof event.payload === 'object'
      ? (event.payload as Record<string, unknown>)
      : {};
  const tool = String(payload.tool ?? payload.tool_name ?? payload.name ?? '').toLowerCase();
  if (/^skills?_/u.test(tool)) return ['skills', 'config'];
  if (/^(mcp|plugins?)(?:_|\.|$)/u.test(tool)) return ['mcp', 'config'];
  if (tool === 'cronjob' || tool === 'schedule_cronjob') return ['cron'];
  if (tool === 'memory') return ['memory'];
  if (
    /^(write_file|write|patch|file_patch|apply_patch|edit_file|replace_text|terminal|shell|process|git)(?:_|$)/u.test(
      tool
    )
  )
    return ['workspace'];
  return [];
}

/** One renderer subscription, with trailing 200 ms burst coalescing for shared caches. */
export function createOriaCoreInvalidationBus(
  getSource: () => InvalidationSource | undefined = () =>
    typeof window === 'undefined'
      ? undefined
      : { oriaCore: window.electronAPI?.oriaCore, focusTarget: window }
) {
  const subscribers = new Set<{
    domains: readonly OriaCoreInvalidationDomain[];
    listener: Listener;
  }>();
  const pending = new Set<OriaCoreInvalidationDomain>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let detach: (() => void) | undefined;
  let target: InvalidationSource['focusTarget'];

  const emit = (domains: readonly OriaCoreInvalidationDomain[]) => {
    if (!subscribers.size || !domains.length) return;
    domains.forEach((domain) => pending.add(domain));
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const changed = [...pending];
      pending.clear();
      if (typeof CustomEvent !== 'undefined') {
        target?.dispatchEvent?.(new CustomEvent('oria-core:invalidated', { detail: changed }));
      }
      for (const subscriber of [...subscribers]) {
        if (!subscribers.has(subscriber)) continue;
        const relevant = changed.filter((domain) => subscriber.domains.includes(domain));
        if (relevant.length) subscriber.listener(relevant);
      }
    }, 200);
  };
  const cleanup = () => {
    detach?.();
    detach = undefined;
    target = undefined;
    clearTimeout(timer);
    timer = undefined;
    pending.clear();
  };
  const attach = () => {
    const source = getSource();
    target = source?.focusTarget;
    const stopEvents = source?.oriaCore?.onEvent?.((event) => emit(eventDomains(event)));
    const stopProfiles = source?.oriaCore?.onProfilesChanged?.(() => emit(['profiles']));
    let lastFocusEmitAt = 0;
    const onFocus = () => {
      const now = Date.now();
      if (lastFocusEmitAt > 0 && now - lastFocusEmitAt < 15_000) return;
      lastFocusEmitAt = now;
      emit(allDomains);
    };
    const onInvalidate = (event: Event) => {
      const detail: unknown = (event as CustomEvent).detail;
      if (Array.isArray(detail))
        emit(
          detail.filter((domain): domain is OriaCoreInvalidationDomain =>
            allDomains.includes(domain)
          )
        );
    };
    source?.focusTarget?.addEventListener?.('focus', onFocus);
    source?.focusTarget?.addEventListener?.('oria-core:invalidate', onInvalidate);
    detach = () => {
      stopEvents?.();
      stopProfiles?.();
      source?.focusTarget?.removeEventListener?.('focus', onFocus);
      source?.focusTarget?.removeEventListener?.('oria-core:invalidate', onInvalidate);
    };
  };
  return {
    subscribe(domains: readonly OriaCoreInvalidationDomain[], listener: Listener) {
      const subscriber = { domains: [...domains], listener };
      subscribers.add(subscriber);
      if (subscribers.size === 1) attach();
      return () => {
        if (subscribers.delete(subscriber) && !subscribers.size) cleanup();
      };
    },
    emit,
    resetForTests() {
      subscribers.clear();
      cleanup();
    },
  };
}

export const oriaCoreInvalidationBus = createOriaCoreInvalidationBus();
