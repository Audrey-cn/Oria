import { useOriaRecoveryTranslation } from '../../../features/oria-engine-recovery';

/**
 * ConversationLoading — Suspense fallback shown while the conversation
 * surface lazy-loads. Extracted from OriaCoreChatShell so the copy can be tested
 * in isolation; the DOM (a centered div) matches the previous inline fallback
 * exactly.
 */
export function ConversationLoading({ language }: { language?: string }) {
  const tk = useOriaRecoveryTranslation(language);
  return (
    <div className="flex h-full items-center justify-center text-sm text-text-400">
      {tk('shell.oriaCoreRuntime.loadingConversation')}
    </div>
  );
}
