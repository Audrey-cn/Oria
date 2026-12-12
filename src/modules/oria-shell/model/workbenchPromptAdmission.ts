import {
  isUnconfirmedPrompt as isUnconfirmedWorkbenchSend,
  submitWithReceipt,
} from '../../../shared/lib/oria-core/prompt-receipt';
export { isUnconfirmedWorkbenchSend };

type Bridge = ElectronAPI['oriaCore'];
type Attempt = { api: Bridge; draft: string; submissionId: string; sending: boolean };

// In-memory only. Creation and subsequent sends share the same chat owner ref.
// An uncertain first send can be retried from the existing, recovered session.
const byOwner = new WeakMap<object, Map<string, Attempt>>();

export async function submitWorkbenchPrompt(
  owner: object,
  api: Bridge,
  sessionId: string,
  identity: { profile: string | null; storedSessionId: string } | undefined,
  text: string,
  attachments: readonly string[]
): Promise<'active' | 'completed'> {
  const key = identity
    ? JSON.stringify([identity.profile ?? 'default', identity.storedSessionId])
    : JSON.stringify([sessionId]);
  const pending = byOwner.get(owner) ?? new Map<string, Attempt>();
  byOwner.set(owner, pending);
  const draft = JSON.stringify([text, attachments]);
  const previous = pending.get(key);
  if (previous?.api === api && previous.sending) throw new Error('ORIA_CORE_ADMISSION_UNKNOWN');
  const attempt = {
    api,
    draft,
    submissionId:
      previous?.api === api && previous.draft === draft
        ? previous.submissionId
        : crypto.randomUUID(),
    sending: true,
  };
  pending.set(key, attempt);
  try {
    return await submitWithReceipt(
      api,
      {
        sessionId,
        submissionId: attempt.submissionId,
        text,
        workbenchContext: true,
        ...(attachments.length ? { attachmentIds: [...attachments] } : {}),
      },
      previous?.submissionId === attempt.submissionId,
      () => pending.get(key) === attempt && window.electronAPI?.oriaCore === api
    );
  } catch (cause) {
    if (isUnconfirmedWorkbenchSend(cause)) attempt.sending = false;
    throw cause;
  } finally {
    if (attempt.sending && pending.get(key) === attempt) pending.delete(key);
  }
}
