import { createContext } from 'react';
import type { BotHandoffReturnRef } from '../../../shared/lib/botHandoff';

/** Opens the target Bot thread (and its task view) for a returned handoff; null when unavailable. */
export const BotHandoffNavigationContext = createContext<
  ((ref: BotHandoffReturnRef) => void) | null
>(null);
