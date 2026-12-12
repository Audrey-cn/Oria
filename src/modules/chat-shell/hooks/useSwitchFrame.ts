import { useLayoutEffect, useRef, useState } from 'react';

/** Keep transitions disabled through the first paint of a changed identity. */
export function useSwitchFrame(key: string | null | undefined) {
  const previous = useRef(key);
  const [switching, setSwitching] = useState(false);
  const changed = previous.current !== key;
  useLayoutEffect(() => {
    if (previous.current === key) return;
    previous.current = key;
    setSwitching(true);
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setSwitching(false));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [key]);
  return changed || switching;
}
