import { useCallback, useEffect, useRef, useState } from 'react';
import type { RpeComponentAction, RpeComponentState } from '@electron/shared/rpe-workflow';

export function useRpeComponent(reload: () => void) {
  const [state, setState] = useState<RpeComponentState | null>(null);
  const [error, setError] = useState(false);
  const api = window.electronAPI?.rpeWorkflow;
  const revision = useRef({ value: 0 }).current;
  const fingerprint = useRef<string | null>(null);
  const refresh = useRef(reload);
  refresh.current = reload;
  const receive = useCallback(
    (value: RpeComponentState) => {
      revision.value++;
      if (fingerprint.current && fingerprint.current !== value.current.sha256) refresh.current();
      fingerprint.current = value.current.sha256;
      setState(value);
      setError(false);
    },
    [revision]
  );
  const run = useCallback(
    (action: RpeComponentAction) => {
      if (!api?.component) return;
      const id = ++revision.value;
      void api.component(action).then(
        (result) => {
          if (id === revision.value) receive(result);
        },
        () => {
          if (id === revision.value) setError(true);
        }
      );
    },
    [api, receive, revision]
  );
  useEffect(() => {
    const off = api?.onComponentChanged?.(receive);
    run({ type: 'state' });
    return () => {
      revision.value++;
      off?.();
    };
  }, [api, receive, run, revision]);
  return { state, error, run };
}
