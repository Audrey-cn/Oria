import { useMemo } from 'react';
import type { AgentRunEvent } from '../../../entities/run';
import type { ThreeStreamState, TurnItem } from '../model/turnItemTypes';
import { buildThreeStreamState } from '../model/turnItemTypes';
import { runEventToTurnItem } from '../model/turnItemBuilder';

export function useTurnItems(events: AgentRunEvent[]): ThreeStreamState {
  return useMemo(() => {
    const items: TurnItem[] = [];
    for (const event of events) {
      const item = runEventToTurnItem(event);
      if (item) items.push(item);
    }
    return buildThreeStreamState(items);
  }, [events]);
}
