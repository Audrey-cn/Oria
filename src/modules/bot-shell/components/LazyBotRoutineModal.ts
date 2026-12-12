import { lazy } from 'react';

/** Both composers defer the routine editor until an explicit setup action. */
export const LazyBotRoutineModal = lazy(() =>
  import('./BotRoutineModal').then(({ BotRoutineModal }) => ({ default: BotRoutineModal }))
);
