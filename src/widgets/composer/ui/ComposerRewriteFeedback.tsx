import { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { useAppStore } from '../../../stores/useAppStore';
import type { useComposerRewrite } from '../hooks/useComposerRewrite';
import { Kbd } from './Kbd';
import './composer-rewrite-feedback.css';

const hintKey = 'oria:tab-rewrite-hint-seen:v1';

function readHintSeen() {
  try {
    return localStorage.getItem(hintKey) === '1';
  } catch {
    return false;
  }
}

export function useComposerRewriteDiscovery(
  draft: string,
  modelConfigured: boolean | undefined,
  modelScope?: { profile: string | null; sessionId: string | null }
) {
  const [seen, setSeen] = useState(readHintSeen);
  const eligible = !seen && !readHintSeen() && Array.from(draft.trim()).length >= 18;
  const profile = modelScope?.profile;
  const sessionId = modelScope?.sessionId;
  const [catalogStatus, setCatalogStatus] = useState<{
    profile: string | null;
    sessionId?: string | null;
    configured: boolean;
  }>();
  useEffect(() => {
    if (!eligible || modelConfigured !== undefined || profile === undefined) return;
    const api = window.electronAPI?.oriaCore;
    if (!api?.listModelOptions) return;
    let active = true;
    void api
      .listModelOptions({ profile, ...(sessionId ? { sessionId } : {}), explicitOnly: true })
      .then(
        (catalog) => {
          if (!active || catalog.profile !== profile) return;
          const model = catalog.sessionCurrent ?? catalog.current;
          const configured = catalog.providers.some(
            (provider) =>
              provider.configured &&
              provider.slug === model?.provider &&
              provider.models.some((option) => option.model === model.model)
          );
          setCatalogStatus({ profile, sessionId, configured });
        },
        () => {}
      );
    return () => {
      active = false;
    };
  }, [eligible, modelConfigured, profile, sessionId]);
  const visible =
    eligible &&
    (modelConfigured ??
      Boolean(
        catalogStatus &&
        catalogStatus.profile === profile &&
        catalogStatus.sessionId === sessionId &&
        catalogStatus.configured
      ));
  return {
    visible,
    dismiss: () => {
      if (!visible) return;
      setSeen(true);
      try {
        localStorage.setItem(hintKey, '1');
      } catch {
        // The hint can still be dismissed for the current composer.
      }
    },
  };
}

export function ComposerRewriteFeedback({
  rewrite,
  discovery,
  language,
  enabled,
  showPending = false,
}: {
  rewrite: ReturnType<typeof useComposerRewrite>;
  discovery: ReturnType<typeof useComposerRewriteDiscovery>;
  language: string;
  enabled: boolean;
  showPending?: boolean;
}) {
  const updateSettings = useAppStore((state) => state.updateSettings);
  const zh = language === 'zh';
  return (
    <>
      {rewrite.preview && (
        <div
          data-composer-rewrite-preview
          className="mx-3.5 mb-2 rounded-xl border border-border-subtle bg-[var(--oria-surface-card)] px-3 py-2 text-xs"
          aria-live="polite"
        >
          <p className="whitespace-pre-wrap break-words text-text-100">
            {rewrite.preview.suggestion}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-text-400">
            <button
              type="button"
              onClick={rewrite.acceptPreview}
              className="rounded-md px-1 hover:bg-control-hover"
            >
              <Kbd>Tab</Kbd> {zh ? '采纳' : 'Accept'}
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={rewrite.dismissPreview}
              className="rounded-md px-1 hover:bg-control-hover"
            >
              <Kbd>Esc</Kbd> {zh ? '放弃' : 'Dismiss'}
            </button>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">
              <Kbd>⌘Z</Kbd> {zh ? '撤销' : 'Undo'}
            </span>
          </div>
        </div>
      )}
      {rewrite.notice && (
        <p
          key={rewrite.notice}
          role="status"
          className="mx-3.5 mb-1 border-t border-border-subtle pt-1 text-xs text-text-400 composer-rewrite-notice"
        >
          {rewrite.notice}
        </p>
      )}
      {showPending && rewrite.pending && (
        <p role="status" className="mx-3.5 mb-1 text-xs text-text-400">
          {zh ? '正在改写…' : 'Rewriting…'}
        </p>
      )}
      {discovery.visible && !rewrite.preview && (
        <div
          data-composer-rewrite-discovery
          className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-full border border-border-subtle/70 bg-bg-100/80 px-2.5 py-1 text-xs text-text-300 backdrop-blur-sm"
        >
          {enabled ? (
            <span className="flex items-center gap-1.5">
              <Sparkles size={12} className="shrink-0 text-accent" aria-hidden="true" />
              <span>{zh ? '按 Tab 智能润色当前草稿' : 'Press Tab to polish draft'}</span>
            </span>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles size={12} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate text-text-300">
                {zh ? '输入草稿后按 Tab 可智能润色' : 'Polish drafts inline with Tab'}
              </span>
              <button
                type="button"
                className="shrink-0 rounded-full border border-border-subtle bg-bg-200/80 px-2 py-0.5 text-[11px] font-medium text-text-100 transition-colors hover:border-border-default hover:bg-control-hover"
                onClick={() => {
                  updateSettings({ composerTabRewriteEnabled: true });
                  discovery.dismiss();
                }}
              >
                {zh ? '开启 Tab 智能改写' : 'Enable Tab Rewrite'}
              </button>
            </div>
          )}
          <button
            type="button"
            aria-label={zh ? '关闭改写提示' : 'Dismiss rewrite hint'}
            onClick={discovery.dismiss}
            className="shrink-0 rounded-full p-1 text-text-400 transition-colors hover:bg-control-hover hover:text-text-100"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
}
