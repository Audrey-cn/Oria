import type { AdmissionProbeResult } from '../bot-task-ledger/admission-recovery';
import type { BotTaskRecord } from '../bot-task-ledger/types';
import type { OriaCoreRuntimeService } from '../oria-engine/service-types';
import { allocateBotOwnerId } from '../rpe-workflow/bot-owner';
import { botTaskProfile } from './adapter-utils';

type AdmissionProbeService = Pick<OriaCoreRuntimeService, 'activateSession' | 'getPromptReceipt'> &
  Partial<Pick<OriaCoreRuntimeService, 'closeSession'>>;

const PROBE_TIMEOUT_MS = 8_000;

/**
 * Ask Oria Core what became of the prompt a Bot task submitted before the app restarted.
 *
 * The prompt outbox journal keeps one durable receipt per submission, so the engine can
 * answer for a session it still knows even though this process lost its live owner.
 * Anything not provable returns `null` ("cannot tell"), which keeps the conservative
 * pause: only an exact admission match with a terminal `completed` outcome settles the
 * task, and only a still-running match is reported as running.
 */
export async function probeOriaCoreAdmission(
  service: AdmissionProbeService,
  task: BotTaskRecord,
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<AdmissionProbeResult> {
  const admissionId =
    task.metadata?.admissionId ?? ('admissionId' in task ? task.admissionId : undefined);
  const sessionId = task.sessionId?.trim();
  const native = task.nativePrompt;
  const submissionId = native && native.state !== 'ready' ? native.submissionId : undefined;
  if (task.backend !== 'oriaCore' || !sessionId) return null;
  if (native && native.state !== 'ready' && (!submissionId || native.sessionId !== sessionId))
    return null;
  if (!submissionId && (typeof admissionId !== 'string' || !admissionId)) return null;
  let profile: string | null;
  try {
    profile = botTaskProfile(task);
  } catch {
    return null;
  }
  const ownerId = allocateBotOwnerId();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Closing the last owner of a session ends its live turn. A prompt that is still running
  // natively must not be cut short by looking at it, so that session stays open.
  let keepOpen = false;
  try {
    const receipt = await Promise.race([
      (async () => {
        await service.activateSession(ownerId, sessionId, { expectedProfile: profile });
        return service.getPromptReceipt(ownerId, {
          sessionId,
          ...(submissionId && { submissionId }),
        });
      })(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (!receipt || (submissionId && receipt.submissionId !== submissionId)) return null;
    if (
      receipt.status === 'absent' &&
      submissionId &&
      !admissionId &&
      !receipt.admissionId &&
      (native?.state === 'pending' || native?.state === 'absent')
    ) {
      return { status: 'absent', submissionId };
    }
    // Only legacy records may use the session head, with an exact admission match.
    if (!receipt.admissionId || (admissionId && receipt.admissionId !== admissionId)) return null;
    const identity = { admissionId: receipt.admissionId, ...(submissionId && { submissionId }) };
    if (receipt.status === 'queued' || receipt.status === 'started') {
      keepOpen = true;
      return { ...identity, status: 'running' };
    }
    if (receipt.status === 'terminal') {
      if (receipt.outcome === 'completed') return { ...identity, status: 'completed' };
      return {
        ...identity,
        status: 'failed',
        error: `Oria Core reports this prompt ended as "${receipt.outcome ?? 'unknown'}".`,
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    if (!keepOpen) void service.closeSession?.(ownerId, sessionId).catch(() => undefined);
  }
}
