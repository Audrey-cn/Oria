import { createContext } from 'react';

/** The active thread owns submission; all assistant text segments share that owner. */
export const ProposalDecisionContext = createContext<{
  onSubmitDecision?: (promptText: string) => void | Promise<void>;
  disabled?: boolean;
  superseded?: boolean;
}>({});
