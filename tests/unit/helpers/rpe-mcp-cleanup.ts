import type { Client } from '@modelcontextprotocol/client';
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

export async function closeRpeClient(client: Client): Promise<void> {
  await client.close();
  // StdioClientTransport can return immediately after its final kill signal.
  // Protocol detaches the transport only when the child emits 'close'.
  const deadline = performance.now() + 2000;
  while (client.transport) {
    if (performance.now() >= deadline) throw new Error('RPE MCP process did not close');
    await delay(25);
  }
}

export async function removeRpeWorkspace(
  directory: string,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  // Even after child exit a Windows file handle can briefly deny deletion.
  // Bound cleanup only. Never retry the operation or ignore a persistent lock.
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (platform !== 'win32' || code !== 'EBUSY' || attempt >= 4) throw error;
      await delay(100 * (attempt + 1));
    }
  }
}
