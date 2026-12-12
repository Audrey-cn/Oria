import { mkdir, readFile, rename, writeFile } from 'fs/promises';
import { dirname, isAbsolute } from 'path';
import type { AdvisoryAgentId, AdvisoryBindingState } from './types';

const EMPTY_STATE: AdvisoryBindingState = { bindings: {}, acknowledgements: {} };

function sanitizeState(value: unknown): AdvisoryBindingState {
  if (!value || typeof value !== 'object') return structuredClone(EMPTY_STATE);
  const raw = value as Record<string, unknown>;
  const bindings: AdvisoryBindingState['bindings'] = {};
  const acknowledgements: AdvisoryBindingState['acknowledgements'] = {};

  for (const agentId of ['codex', 'claude-code'] as const) {
    const binding = (raw.bindings as Record<string, unknown> | undefined)?.[agentId];
    const executablePath =
      binding && typeof binding === 'object'
        ? (binding as Record<string, unknown>).executablePath
        : undefined;
    if (typeof executablePath === 'string' && isAbsolute(executablePath)) {
      bindings[agentId] = { executablePath };
    }
    if ((raw.acknowledgements as Record<string, unknown> | undefined)?.[agentId] === true) {
      acknowledgements[agentId] = true;
    }
  }

  return { bindings, acknowledgements };
}

export class AdvisoryBindingStore {
  constructor(private readonly filePath: string) {}

  async read(): Promise<AdvisoryBindingState> {
    try {
      return sanitizeState(JSON.parse(await readFile(this.filePath, 'utf8')));
      // Unreadable/corrupt binding file degrades to empty state.
    } catch {
      return structuredClone(EMPTY_STATE);
    }
  }

  async setBinding(agentId: AdvisoryAgentId, executablePath: string): Promise<void> {
    if (!isAbsolute(executablePath)) throw new Error('Adviser executable path must be absolute.');
    const state = await this.read();
    state.bindings[agentId] = { executablePath };
    await this.write(state);
  }

  async acknowledge(agentId: AdvisoryAgentId): Promise<void> {
    const state = await this.read();
    state.acknowledgements[agentId] = true;
    await this.write(state);
  }

  private async write(state: AdvisoryBindingState): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(sanitizeState(state), null, 2)}\n`, 'utf8');
    await rename(tempPath, this.filePath);
  }
}
