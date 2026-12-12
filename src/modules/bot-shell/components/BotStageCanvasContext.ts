import { createContext } from 'react';
import type { Proposal } from '../../../shared/lib/proposal';
import type { ProposalStageControls } from '../../../shared/ui/ProposalCard';

export type BotStageCanvasTarget =
  | { kind: 'file'; path: string; title?: string; sessionId?: string }
  | {
      kind: 'proposal';
      proposal: Proposal;
      selectedOptionId?: string;
      sessionId?: string;
      controls?: ProposalStageControls;
    };

export const BotStageCanvasContext = createContext<((target: BotStageCanvasTarget) => void) | null>(
  null
);
