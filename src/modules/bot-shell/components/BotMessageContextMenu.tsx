import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Forward, Trash2 } from 'lucide-react';
import { copyText } from '@/shared/utils';
import type { BotLanguage } from '../model/types';

export interface BotMessageContextMenuState {
  x: number;
  y: number;
  copyValue: string;
  selectedText?: string;
  onForward?: () => void;
  hasForwardSelection?: boolean;
  onDelete?: () => void;
}

/** Skip custom bubble menus on editable controls so native edit menus stay intact. */
export function shouldOpenMessageContextMenu(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  return !target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

/** Reads highlighted text only when the active selection intersects the right-clicked turn. */
export function captureBubbleSelection(container: HTMLElement | null): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const selection = window.getSelection?.();
  if (!selection || selection.isCollapsed) return undefined;
  const text = selection.toString().trim();
  if (!text) return undefined;
  if (container && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) {
      const anchorIn = !!selection.anchorNode && container.contains(selection.anchorNode);
      const focusIn = !!selection.focusNode && container.contains(selection.focusNode);
      if (!anchorIn && !focusIn) return undefined;
    }
  }
  return text;
}

export function BotMessageContextMenu({
  menu,
  language,
  onClose,
}: {
  menu: BotMessageContextMenuState | null;
  language: BotLanguage;
  onClose: () => void;
}) {
  const zh = language === 'zh';
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu) {
      setCoords(null);
      return;
    }
    const el = menuRef.current;
    const width = el?.offsetWidth || 184;
    const height = el?.offsetHeight || 112;
    const pad = 10;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const left = Math.max(pad, Math.min(menu.x, vw - width - pad));
    const top = Math.max(pad, Math.min(menu.y, vh - height - pad));
    setCoords({ left, top });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const onScrollOrBlur = () => onClose();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScrollOrBlur, true);
    window.addEventListener('blur', onScrollOrBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScrollOrBlur, true);
      window.removeEventListener('blur', onScrollOrBlur);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const hasCopy = !!(menu.selectedText || menu.copyValue);
  const hasForward = !!menu.onForward;
  const hasDelete = !!menu.onDelete;
  if (!hasCopy && !hasForward && !hasDelete) return null;

  const copyLabel = menu.selectedText
    ? zh
      ? '复制选中内容'
      : 'Copy selection'
    : zh
      ? '复制'
      : 'Copy';
  const forwardLabel = menu.hasForwardSelection
    ? zh
      ? '转发选中内容给伙伴'
      : 'Forward selection'
    : zh
      ? '转发给伙伴'
      : 'Forward to Bot';
  const deleteLabel = zh ? '删除消息' : 'Delete message';

  function handleMenuKeys(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)'
      ) ?? []),
    ];
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowDown'
            ? (index + 1) % items.length
            : (index - 1 + items.length) % items.length;
    items[next]?.focus();
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={zh ? '消息操作' : 'Message actions'}
      className="bot-message-context-menu"
      data-bot-message-context-menu
      style={{
        left: coords ? coords.left : menu.x,
        top: coords ? coords.top : menu.y,
      }}
      onKeyDown={handleMenuKeys}
      onContextMenu={(event) => event.preventDefault()}
    >
      {hasCopy && (
        <button
          type="button"
          role="menuitem"
          className="bot-message-context-item"
          onClick={() => {
            const value = menu.selectedText || menu.copyValue;
            onClose();
            void copyText(value);
          }}
        >
          <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>{copyLabel}</span>
        </button>
      )}
      {hasForward && (
        <button
          type="button"
          role="menuitem"
          className="bot-message-context-item"
          onClick={() => {
            const forward = menu.onForward;
            onClose();
            forward?.();
          }}
        >
          <Forward size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>{forwardLabel}</span>
        </button>
      )}
      {hasDelete && (hasCopy || hasForward) && (
        <div className="bot-message-context-divider" role="separator" />
      )}
      {hasDelete && (
        <button
          type="button"
          role="menuitem"
          className="bot-message-context-item bot-message-context-item--danger"
          onClick={() => {
            const remove = menu.onDelete;
            onClose();
            remove?.();
          }}
        >
          <Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>{deleteLabel}</span>
        </button>
      )}
    </div>,
    document.body
  );
}
