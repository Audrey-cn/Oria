import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { parseApiRoutingTarget } from '../../../shared/lib/oria-core/routingTarget';

export interface ComposerRewriteContext {
  workspaceName?: string;
  gitBranch?: string;
  recentTurns?: ReadonlyArray<{ role: string; summary: string }>;
  botRole?: string;
  attachments?: readonly string[];
}

/** Explicitly requested rewrites never send drafts while the user is typing. */
export function useComposerRewrite({
  enabled,
  input,
  sessionId,
  profile,
  modelProvider,
  modelName,
  language,
  workspaceName,
  workspaceKey,
  gitBranch,
  recentTurns,
  botRole,
  attachments,
  onApply,
}: {
  enabled: boolean;
  input: string;
  sessionId: string;
  profile?: string | null;
  modelProvider?: string;
  modelName?: string;
  language: string;
  workspaceKey?: string;
  onApply: (suggestion: string) => void;
} & ComposerRewriteContext) {
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<{ suggestion: string; originalInput: string } | null>(
    null
  );
  const [lastRewrite, setLastRewrite] = useState<{
    suggestion: string;
    originalInput: string;
  } | null>(null);
  const operation = useRef<{ cancel: () => void } | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clearNotice = useCallback(() => {
    clearTimeout(noticeTimer.current);
    setNotice(null);
  }, []);
  const showNotice = useCallback((message: string) => {
    clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = setTimeout(() => setNotice(null), 2500);
  }, []);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);
  const applyRef = useRef(onApply);
  applyRef.current = onApply;

  const cancel = useCallback(() => {
    operation.current?.cancel();
    operation.current = undefined;
  }, []);

  useEffect(() => {
    setPending(false);
    return cancel;
  }, [
    cancel,
    enabled,
    input,
    sessionId,
    profile,
    modelProvider,
    modelName,
    language,
    workspaceName,
    workspaceKey,
    botRole,
  ]);

  useEffect(() => {
    setPreview((current) => (current && current.originalInput !== input ? null : current));
    setLastRewrite((current) => (current && current.suggestion !== input ? null : current));
  }, [input]);

  useEffect(() => {
    setPreview(null);
    setLastRewrite(null);
    clearNotice();
  }, [sessionId, profile, workspaceName, workspaceKey, botRole, clearNotice]);

  const acceptPreview = useCallback(() => {
    if (!preview || preview.originalInput !== input) return;
    setLastRewrite(preview);
    setPreview(null);
    applyRef.current(preview.suggestion);
  }, [input, preview]);
  const dismissPreview = useCallback(() => setPreview(null), []);
  const undoLastRewrite = useCallback(() => {
    if (!lastRewrite || input !== lastRewrite.suggestion) return;
    setLastRewrite(null);
    setPreview(null);
    applyRef.current(lastRewrite.originalInput);
  }, [input, lastRewrite]);

  const request = useCallback(() => {
    if (!enabled || operation.current || !input.trim()) return;
    clearNotice();
    setPreview(null);
    const zh = language === 'zh';
    if (
      Array.from(input.replace(/\s/gu, '')).length < 4 &&
      !/[\u4e00-\u9fff].*[\u4e00-\u9fff]/su.test(input)
    ) {
      showNotice(zh ? '草稿太短，暂无法改写' : 'Draft is too short to rewrite');
      return;
    }
    const failed = zh ? '改写暂时不可用，已保留原草稿' : 'Rewrite unavailable; draft preserved';
    const api = window.electronAPI?.oriaCore;
    if (!api?.rewriteComposerPrompt) {
      showNotice(failed);
      return;
    }
    const requestId = crypto.randomUUID();
    const scope = sessionId === 'oria-core-draft' ? { profile: profile ?? null } : { sessionId };
    const mainModel =
      sessionId === 'oria-core-draft' && modelProvider && modelName
        ? { provider: modelProvider, model: modelName }
        : undefined;
    let aborted = false;
    let started = false;
    const current = {
      cancel: () => {
        aborted = true;
        if (started) void api.cancelComposerRewrite?.({ ...scope, requestId }).catch(() => {});
      },
    };
    operation.current = current;
    setPending(true);
    const rewrite = async () => {
      try {
        const routing = window.electronAPI?.cliAgentBot;
        const policy = routing?.getRoutingPolicy
          ? await Promise.resolve()
              .then(() => routing.getRoutingPolicy())
              .catch(() => undefined)
          : undefined;
        if (aborted) return;
        const slot = policy?.routingEnabled ? policy.slots?.fast_utility : undefined;
        const legacyTarget =
          slot && 'target' in slot && typeof slot.target === 'string' ? slot.target : undefined;
        const routedModel = parseApiRoutingTarget(
          slot?.engine === 'oria-core' ? slot.model : legacyTarget
        );
        const selectedModel = routedModel ?? mainModel;
        started = true;
        const { suggestion, error } = await api.rewriteComposerPrompt({
          ...scope,
          ...(selectedModel ? { mainModel: selectedModel } : {}),
          ...(routedModel ? { preferMainModel: true } : {}),
          requestId,
          input,
          language,
          workspaceName: workspaceName?.trim().slice(0, 256) || undefined,
          gitBranch: gitBranch?.trim().slice(0, 256) || undefined,
          recentTurns: recentTurns
            ?.filter(({ summary }) => summary.trim())
            .slice(-2)
            .map(({ role, summary }) => ({ role, summary: summary.trim().slice(0, 200) })),
          botRole: botRole?.trim().slice(0, 128) || undefined,
          attachments: attachments
            ?.map((name) => name.trim().slice(0, 512))
            .filter(Boolean)
            .slice(0, 16),
        });
        if (aborted) return;
        if (error === 'no_model') {
          showNotice(zh ? '请先配置模型后再使用 Tab 改写' : 'Configure a model to use Tab rewrite');
        } else if (error) {
          showNotice(failed);
        } else if (suggestion?.trim()) {
          setPreview({ suggestion: suggestion.trim(), originalInput: input });
        } else {
          showNotice(zh ? '当前表述已很清晰' : 'Draft is already clear');
        }
      } catch {
        if (!aborted) showNotice(failed);
      } finally {
        if (!aborted) {
          operation.current = undefined;
          setPending(false);
        }
      }
    };
    void rewrite();
  }, [
    enabled,
    input,
    sessionId,
    profile,
    modelProvider,
    modelName,
    language,
    workspaceName,
    gitBranch,
    recentTurns,
    botRole,
    attachments,
    clearNotice,
    showNotice,
  ]);

  return {
    request,
    pending,
    notice,
    preview,
    acceptPreview,
    dismissPreview,
    undoLastRewrite,
    canUndo: !!lastRewrite && lastRewrite.suggestion === input,
  };
}

export function handleComposerRewritePreviewKey(
  event: KeyboardEvent<HTMLTextAreaElement>,
  rewrite: ReturnType<typeof useComposerRewrite>
): boolean {
  if (
    rewrite.canUndo &&
    event.key.toLowerCase() === 'z' &&
    (event.metaKey || event.ctrlKey) &&
    !event.shiftKey &&
    !event.altKey
  ) {
    event.preventDefault();
    rewrite.undoLastRewrite();
    return true;
  }

  if (!rewrite.preview) return false;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    rewrite.dismissPreview();
    return true;
  }
  if (
    !event.shiftKey &&
    (event.key === 'Enter' ||
      (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey))
  ) {
    event.preventDefault();
    if (!event.repeat) rewrite.acceptPreview();
    return true;
  }
  return false;
}
