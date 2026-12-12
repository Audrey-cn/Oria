import { createContext } from 'react';

/** Shares workspace mutations through the desktop frame without coupling its tab renderers. */
export const OriaCoreWorkspaceMutationContext = createContext<number | null>(null);
