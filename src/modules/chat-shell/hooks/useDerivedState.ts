import { useCallback, useMemo } from 'react';
import type { AgentRunEvent, ContextControlState } from '../../../entities/run';
import type { ChatSession } from '../../../entities/session';
import {
  countChangedFiles,
  DEFAULT_CONTEXT_CONTROLS,
  suggestAllPreviewUrls,
  suggestPreviewUrlFromWorkspace,
} from '../components/ChatShell.utils';

interface DerivedStateInput {
  currentSessionId: string;
  expandedItemsBySession: Record<string, Record<string, boolean>>;
  contextControlsBySession: Record<string, ContextControlState>;
  messages: ChatSession['messages'];
  input: string;
  events: AgentRunEvent[];
  fallbackUrl?: string;
}

export interface DerivedState {
  currentExpandedItemState: Record<string, boolean>;
  currentContextControls: ContextControlState;
  workspaceChangedFileCount: number;
  workspaceHasContextPack: boolean;
  suggestedPreviewUrl: string;
  suggestedPreviewUrls: string[];
}

/**
 * Compute derived state from session context and agent activity.
 * Extracted from useChatShellOrchestrator to reduce hook size and
 * improve separation of concerns.
 */
export function useDerivedState(input: DerivedStateInput): DerivedState {
  const {
    currentSessionId,
    expandedItemsBySession,
    contextControlsBySession,
    messages,
    input: currentInput,
    events,
    fallbackUrl = typeof window !== 'undefined' ? window.location.href : '',
  } = input;

  const currentExpandedItemState = useMemo(
    () => (currentSessionId ? (expandedItemsBySession[currentSessionId] ?? {}) : {}),
    [currentSessionId, expandedItemsBySession]
  );

  const currentContextControls = useMemo(
    () =>
      currentSessionId
        ? (contextControlsBySession[currentSessionId] ?? DEFAULT_CONTEXT_CONTROLS)
        : DEFAULT_CONTEXT_CONTROLS,
    [contextControlsBySession, currentSessionId]
  );

  const workspaceChangedFileCount = useMemo(() => countChangedFiles(events), [events]);

  const workspaceHasContextPack = useMemo(
    () => events.some((event) => event.contextPack),
    [events]
  );

  const suggestedPreviewUrl = useMemo(
    () =>
      suggestPreviewUrlFromWorkspace({
        currentInput,
        messages,
        runEvents: events,
        fallbackUrl,
      }),
    [events, messages, currentInput, fallbackUrl]
  );

  const suggestedPreviewUrls = useMemo(() => {
    const urls = suggestAllPreviewUrls({
      currentInput,
      messages,
      runEvents: events,
      fallbackUrl,
    });
    if (suggestedPreviewUrl && !urls.includes(suggestedPreviewUrl)) {
      return [suggestedPreviewUrl, ...urls];
    }
    return urls;
  }, [events, messages, currentInput, fallbackUrl, suggestedPreviewUrl]);

  return {
    currentExpandedItemState,
    currentContextControls,
    workspaceChangedFileCount,
    workspaceHasContextPack,
    suggestedPreviewUrl,
    suggestedPreviewUrls,
  };
}

/**
 * Create a stable callback that returns the preferred right workspace view
 * based on whether there are changed files. This is separated so the caller
 * can pass it as a dependency to useWorkspaceController.
 */
export function usePreferredRightWorkspaceView(
  workspaceChangedFileCount: number
): () => 'changes' | 'files' {
  return useCallback(
    () => (workspaceChangedFileCount > 0 ? 'changes' : 'files'),
    [workspaceChangedFileCount]
  );
}
