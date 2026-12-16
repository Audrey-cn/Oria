import { useCallback, useEffect, useState } from 'react';
import type {
  AgentTaskProposal,
  AgentTaskProposalDecision,
} from '../../../../electron/shared/bot-task-ledger';

function api() {
  return typeof window === 'undefined' ? undefined : window.electronAPI?.botTaskLedger;
}

export interface AgentTaskProposalsController {
  proposals: AgentTaskProposal[];
  /** Settles the request in the main process; the list then refreshes from its event. */
  resolve: (id: string, decision: AgentTaskProposalDecision) => Promise<boolean>;
}

/**
 * Task starts and cancels the Agent asked for (oria_task_start / oria_task_cancel). They live in
 * the main process until the user confirms, so a closed window or a restart never loses or
 * auto-approves one.
 */
export function useAgentTaskProposals(enabled = true): AgentTaskProposalsController {
  const [proposals, setProposals] = useState<AgentTaskProposal[]>([]);

  useEffect(() => {
    const ledger = api();
    if (!enabled || !ledger?.listAgentProposals) return undefined;
    let alive = true;
    void ledger
      .listAgentProposals()
      .then((pending) => {
        if (alive) setProposals(pending);
      })
      .catch(() => undefined);
    const unsubscribe = ledger.onAgentProposal?.((pending) => {
      if (alive) setProposals(pending);
    });
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, [enabled]);

  const resolve = useCallback(async (id: string, decision: AgentTaskProposalDecision) => {
    const ledger = api();
    if (!ledger?.resolveAgentProposal) return false;
    try {
      const result = await ledger.resolveAgentProposal(id, decision);
      // Drop it locally at once; the main-process event confirms the same state.
      setProposals((previous) => previous.filter((item) => item.id !== id));
      return result.ok;
    } catch {
      return false;
    }
  }, []);

  return { proposals, resolve };
}
