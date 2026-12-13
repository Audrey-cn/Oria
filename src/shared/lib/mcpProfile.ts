import { createContext } from 'react';

/** The connector center and composer operate on the same conversation or draft profile. */
export const McpProfileContext = createContext<string | null>(null);
