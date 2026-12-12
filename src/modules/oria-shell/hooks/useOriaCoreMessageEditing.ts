import { useCallback, useRef } from 'react';
import { userMessageDisplayText } from '../../../shared/utils/userMessageDisplayText';
import type { OriaCoreChatStatePorts } from './oriaCoreChatPorts';
import type { OriaCoreChatProjection } from '../model/types';
import { projectOriaCoreHistory } from '../model/projectOriaCoreProductShell';
import type { useOriaCoreConversationCreation } from './useOriaCoreConversationCreation';
import type { useOriaCorePromptSubmission } from './useOriaCorePromptActions';

interface OriaCoreMessageEditingOptions extends Pick<
  OriaCoreChatStatePorts,
  'activeSessionRef' | 'userIntentGenerationRef' | 'setError'
> {
  projection: OriaCoreChatProjection;
  language: string;
  branchSession: ReturnType<typeof useOriaCoreConversationCreation>['branchSession'];
  createSession: ReturnType<typeof useOriaCoreConversationCreation>['createSession'];
  submitPrompt: ReturnType<typeof useOriaCorePromptSubmission>;
}

/** Native branches include their anchor: edit from the preceding visible row. */
export function useOriaCoreMessageEditing(options: OriaCoreMessageEditingOptions) {
  const latest = useRef(options);
  latest.current = options;
  const pending = useRef(false);

  return useCallback(async (messageId: string, content: string): Promise<boolean> => {
    const {
      projection,
      activeSessionRef,
      userIntentGenerationRef,
      setError,
      branchSession,
      createSession,
      submitPrompt,
      language,
    } = latest.current;
    const text = content.trim();
    const sessionId = projection.activeSessionId;
    if (
      pending.current ||
      !text ||
      !sessionId ||
      activeSessionRef.current !== sessionId ||
      projection.activeTurnStatus === 'running'
    )
      return false;
    const target = projection.messages.find(
      (message) => message.id === messageId && message.role === 'user' && !message.midTurnSteer
    );
    const session = projection.sessions.find((item) => item.sessionId === sessionId);
    if (!target || !session) return false;
    const intent = userIntentGenerationRef.current;
    const isCurrent = () =>
      activeSessionRef.current === sessionId && userIntentGenerationRef.current === intent;
    pending.current = true;
    setError(null);
    try {
      // Read the full durable transcript so a paginated first visible user is
      // never mistaken for the first turn, nor a live optimistic ID for an anchor.
      const history = await window.electronAPI.oriaCore.getHistory(sessionId);
      if (!isCurrent()) return false;
      const saved = projectOriaCoreHistory(history, sessionId).messages;
      let index =
        target.rowId === undefined
          ? -1
          : saved.findIndex((row) => row.rowId === target.rowId && row.role === 'user');
      if (target.rowId === undefined) {
        const users = projection.messages.filter((message) => message.role === 'user');
        const savedUsers = saved.filter((message) => message.role === 'user');
        const offset = savedUsers.length - users.length;
        if (
          offset >= 0 &&
          users.every((message, i) => {
            const savedContent = savedUsers[offset + i].content;
            if (message.content === savedContent) return true;
            const visible = userMessageDisplayText(message.content).trim();
            return !!visible && visible === userMessageDisplayText(savedContent).trim();
          })
        ) {
          index = saved.indexOf(savedUsers[offset + users.indexOf(target)]);
        }
      }
      if (index < 0)
        throw new Error(
          language === 'zh'
            ? '无法定位原消息的历史位置，请重新打开会话后重试。'
            : 'Could not locate the message in saved history. Reopen the conversation and retry.'
        );
      const previous = saved
        .slice(0, index)
        .findLast((row) => (row.role === 'user' || row.role === 'assistant') && row.content.trim());
      let destination: string | null;
      if (previous) {
        if (!Number.isSafeInteger(previous.rowId) || previous.rowId! <= 0)
          throw new Error(
            language === 'zh'
              ? '历史消息缺少分支锚点，请重新打开会话后重试。'
              : 'Saved history has no durable branch anchor. Reopen the conversation and retry.'
          );
        if (!(await branchSession(sessionId, previous.rowId))) return false;
        destination = activeSessionRef.current;
      } else {
        // The native anchor contract requires a positive saved row. An edit of
        // the very first user turn starts a fresh session in the same scope.
        if (session.workspaceKind === 'project' && (!session.projectId || !session.cwd))
          throw new Error(
            language === 'zh'
              ? '无法恢复此会话的工作区。'
              : 'Could not restore the conversation workspace.'
          );
        destination = await createSession(
          session.workspaceKind === 'project'
            ? {
                workspaceKind: 'project',
                projectId: session.projectId!,
                cwd: session.cwd!,
                profile: session.profile,
              }
            : { workspaceKind: 'projectless', profile: session.profile }
        );
      }
      if (!destination || activeSessionRef.current !== destination) return false;
      return await submitPrompt(text, [], destination);
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      pending.current = false;
    }
  }, []);
}
