import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import type { MouseEvent } from 'react';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, FolderOpen, FileText, MessagesSquare, type LucideIcon } from 'lucide-react';
import type { Locale } from '../../../shared/i18n';

export const HIDE_DELAY_MS = 120;

export type DirectiveKind = 'file' | 'folder' | 'url' | 'session';

export interface DirectiveActionCallbacks {
  /** Existing file/folder open route (workspace navigation or preview). */
  onOpenFile?: (path: string) => void;
  /** Existing session navigation; absent sessions stay inert. */
  onOpenSession?: (sessionId: string) => void;
}

export interface DirectiveAction {
  icon: LucideIcon;
  label: (locale: Locale) => string;
  run: (value: string) => void;
}

const actionCopy: Record<DirectiveKind, { zh: string; en: string }> = {
  url: { zh: '在外部打开', en: 'Open externally' },
  file: { zh: '打开文件', en: 'Open file' },
  folder: { zh: '打开文件夹', en: 'Open folder' },
  session: { zh: '打开会话', en: 'Open session' },
};

function isSafeHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function openExternalUrl(value: string) {
  if (typeof window !== 'undefined') {
    if (window.electronAPI?.openExternalUrl) {
      void window.electronAPI.openExternalUrl(value);
    } else {
      window.open(value, '_blank', 'noopener,noreferrer');
    }
  }
}

/** Kind → action table, the single source of truth for actionable refs. */
export function directiveActionsFor(
  callbacks: DirectiveActionCallbacks,
  locale: Locale
): Record<string, DirectiveAction> {
  return {
    url: {
      icon: ExternalLink,
      label: () => actionCopy.url[locale],
      run: (value) => {
        // Fail closed: only http/https ever reach the external-open channel.
        if (isSafeHttpUrl(value)) {
          openExternalUrl(value);
        }
      },
    },
    file: {
      icon: FileText,
      label: () => actionCopy.file[locale],
      run: (value) => callbacks.onOpenFile?.(value),
    },
    folder: {
      icon: FolderOpen,
      label: () => actionCopy.folder[locale],
      run: (value) => callbacks.onOpenFile?.(value),
    },
    session: {
      icon: MessagesSquare,
      label: () => actionCopy.session[locale],
      run: (value) => callbacks.onOpenSession?.(value),
    },
  };
}

export interface DirectivePillAnchor {
  action: DirectiveAction;
  kind: string;
  value: string;
  /** Viewport coordinates from the hovered chip, when the DOM is available. */
  left?: number;
  top?: number;
}

/**
 * Shared hover-pill host: one chip shows its action pill at a time, with a
 * short hide delay so the pointer can travel from chip to pill.
 */
export function useDirectivePillHost(
  callbacks: DirectiveActionCallbacks,
  locale: Locale
): {
  anchor: DirectivePillAnchor | null;
  actions: Record<string, DirectiveAction>;
  handleChipHover: (kind: string, value: string, hovered: boolean, rect?: DOMRect) => void;
  hidePill: () => void;
  hideSoon: () => void;
  cancelHide: () => void;
} {
  const [anchor, setAnchor] = useState<DirectivePillAnchor | null>(null);
  const hideTimerRef = useRef<number | undefined>(undefined);
  // 定时器走全局 setTimeout/clearTimeout（浏览器与 node 测试环境均存在；渲染器 tsconfig 下返回 number）。
  const hideSoon = useCallback(() => {
    clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => setAnchor(null), HIDE_DELAY_MS);
  }, []);
  const cancelHide = useCallback(() => {
    clearTimeout(hideTimerRef.current);
  }, []);
  const hidePill = useCallback(() => {
    clearTimeout(hideTimerRef.current);
    setAnchor(null);
  }, []);

  useEffect(() => {
    return () => {
      clearTimeout(hideTimerRef.current);
    };
  }, []);

  const actions = directiveActionsFor(callbacks, locale);
  const handleChipHover = useCallback(
    (kind: string, value: string, hovered: boolean, rect?: DOMRect) => {
      cancelHide();
      if (hovered) {
        const action = actions[kind];
        if (!action) return;
        setAnchor({
          action,
          kind,
          value,
          left: rect?.left,
          top: rect?.top,
        });
      } else {
        hideSoon();
      }
    },
    [actions, cancelHide, hideSoon]
  );

  return { anchor, actions, handleChipHover, hidePill, hideSoon, cancelHide };
}

interface DirectiveChipActionsProps {
  anchor: DirectivePillAnchor | null;
  locale: Locale;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onRun: (anchor: DirectivePillAnchor) => void;
}

/** The floating action pill for a hovered directive chip. */
export function DirectiveChipActions({
  anchor,
  locale,
  onMouseEnter,
  onMouseLeave,
  onRun,
}: DirectiveChipActionsProps) {
  useBrowserViewOcclusion(Boolean(anchor));
  if (!anchor) return null;
  const Icon = anchor.action.icon;
  const pill = (
    <div
      data-slot="directive-action-pill"
      data-ref-kind={anchor.kind}
      data-ref-id={anchor.value}
      className="fixed z-50 -translate-y-full pb-1"
      style={{ left: anchor.left, top: anchor.top }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <button
        type="button"
        className="flex items-center gap-1 rounded-md border border-border-subtle bg-panel-elevated px-2 py-1 text-xs text-text-100 shadow-control transition-colors hover:bg-control-hover"
        onClick={(event: MouseEvent<HTMLButtonElement>) => {
          event?.stopPropagation();
          onRun(anchor);
        }}
      >
        <Icon className="shrink-0 opacity-70" size={12} />
        {anchor.action.label(locale)}
      </button>
    </div>
  );
  return typeof document === 'undefined' ? pill : createPortal(pill, document.body);
}
