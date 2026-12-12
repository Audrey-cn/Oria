import { AgentMailboxBus } from '@oria/agent-core';

const productionMailboxBus = new AgentMailboxBus();

/**
 * Shared leaf singleton for inter-agent and background-task mailbox delivery.
 * Kept in a zero-cycle leaf module so both composition roots and kernel adapters
 * can attach without introducing runtime import cycles.
 */
export function getProductionMailboxBus(): AgentMailboxBus {
  return productionMailboxBus;
}
