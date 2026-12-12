interface ProcessNavigationPorts {
  interactiveTerminalIds: readonly string[];
  agentProcessIds: readonly string[];
  selectInteractiveTerminal(id: string): void;
  selectTerminal(id: string): void;
  openTerminal(): void;
}

/** Radar identities select existing output; they never become shell commands. */
export function focusOriaCoreWorkspaceProcess(
  processId: string,
  ports: ProcessNavigationPorts
): boolean {
  if (ports.interactiveTerminalIds.includes(processId)) {
    ports.selectInteractiveTerminal(processId);
    ports.selectTerminal(processId);
  } else if (processId.startsWith('agent:') && ports.agentProcessIds.includes(processId.slice(6))) {
    ports.selectTerminal(processId.slice(6));
  } else {
    return false;
  }
  ports.openTerminal();
  return true;
}

/** Finished process output stays inspectable; completion receipts stop its running indicator. */
export function completedOriaCoreProcessIds(
  messages: readonly { role: string; content: unknown }[]
): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const text =
      typeof message.content === 'string'
        ? message.content
        : Array.isArray(message.content)
          ? message.content
              .map((part) =>
                typeof part === 'string'
                  ? part
                  : part && typeof part === 'object' && typeof part.text === 'string'
                    ? part.text
                    : ''
              )
              .join('\n')
          : '';
    for (const match of text.matchAll(
      /^\s*\[IMPORTANT:\s*Background process (\S+) (?:completed\b|exited\b|terminated\b|marked lost\b|failed to start\b)/gim
    )) {
      ids.add(match[1]);
    }
  }
  return ids;
}
