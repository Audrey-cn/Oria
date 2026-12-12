import type { RunOrchestratorCallbacks } from './run-orchestrator';

export async function createPreRunCheckpoint(
  callbacks: RunOrchestratorCallbacks,
  params: {
    projectRoot: string;
    trimmedMessage: string;
    sessionId: string;
    runId: string;
    getNamedStepId: (key: string, prefix: string) => string;
    runOrderRef: { value: number };
  }
): Promise<void> {
  const { projectRoot, trimmedMessage, sessionId, runId, getNamedStepId, runOrderRef } = params;
  try {
    const { createCheckpoint } = await import('../change-tracker');
    const label = `Run: ${trimmedMessage.slice(0, 48)}${trimmedMessage.length > 48 ? '...' : ''}`;
    const checkpoint = await createCheckpoint(projectRoot, label);
    callbacks.sendToRenderer('agent:run-event', {
      schemaVersion: 1,
      sessionId,
      id: `cp-${checkpoint.id}`,
      timestamp: new Date().toISOString(),
      runId,
      order: runOrderRef.value,
      eventType: 'run:step:complete',
      stepId: getNamedStepId('checkpoint', 'checkpoint'),
      kind: 'thinking',
      title: 'Checkpoint created',
      detail: `${checkpoint.fileCount} files - roll back via "${checkpoint.name}"`,
      summary: checkpoint.id,
      status: 'complete',
    });
  } catch {
    // best-effort: a checkpoint failure must not break the run
  }
}
