/**
 * Global Motion provider.
 *
 * Wraps the app in Framer Motion's MotionConfig to inject reduced-motion
 * preference. Place at the top of the component tree (near React.StrictMode).
 *
 * Usage:
 *   <MotionProvider>
 *     <App />
 *   </MotionProvider>
 */

import type { ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import { useReducedMotion } from './useReducedMotion';

interface MotionProviderProps {
  children: ReactNode;
}

export function MotionProvider({ children }: MotionProviderProps) {
  const shouldReduceMotion = useReducedMotion();

  return (
    <MotionConfig reducedMotion={shouldReduceMotion ? 'always' : 'never'}>{children}</MotionConfig>
  );
}
