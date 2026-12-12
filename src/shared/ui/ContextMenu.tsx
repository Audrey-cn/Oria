import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import { useCallback, useEffect, useRef } from 'react';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { motion } from 'motion/react';
import type { LucideIcon } from 'lucide-react';
import { useEscapeDismissLayer } from '../hooks/useEscapeDismissLayer';
import { KBD_INLINE_CLASSES } from './kbd-constants';

interface ContextMenuItem {
  label: string;
  onClick: () => void;
  icon?: LucideIcon;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
}

interface ContextMenuProps {
  items: ContextMenuItem[];
  position: { x: number; y: number };
  onClose: () => void;
}

export function ContextMenu({ items, position, onClose }: ContextMenuProps) {
  useBrowserViewOcclusion(true);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close immediately — no AnimatePresence exit gating. Exit presence is
  // unreliable in this environment (the exit clone lingered with
  // pointer-events:auto and blocked mouse input after close).
  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  const focusMenuItem = useCallback((target: 'first' | 'last' | 'next' | 'previous') => {
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]:not(:disabled)'
      ) ?? []
    );
    if (buttons.length === 0) return;

    const currentIndex = buttons.findIndex((button) => button === document.activeElement);
    const lastIndex = buttons.length - 1;
    const nextIndex =
      target === 'first'
        ? 0
        : target === 'last'
          ? lastIndex
          : target === 'next'
            ? (currentIndex + 1 + buttons.length) % buttons.length
            : (currentIndex - 1 + buttons.length) % buttons.length;

    buttons[nextIndex]?.focus();
  }, []);

  useEscapeDismissLayer({
    enabled: true,
    onDismiss: handleClose,
    priority: 100,
  });

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        handleClose();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [handleClose]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusMenuItem('next');
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusMenuItem('previous');
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusMenuItem('first');
    } else if (event.key === 'End') {
      event.preventDefault();
      focusMenuItem('last');
    }
  };

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => focusMenuItem('first'));
    return () => window.cancelAnimationFrame(frame);
  }, [focusMenuItem]);

  const menuWidth = 220;
  const menuHeight = items.length * 34;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const left = Math.max(8, Math.min(position.x, viewportWidth - menuWidth - 8));
  const top = Math.max(8, Math.min(position.y, viewportHeight - menuHeight - 8));

  const menu = (
    <motion.div
      key="context-menu"
      ref={menuRef}
      className="fixed z-top-layer flex flex-col rounded-[10px] border border-border-subtle surface-floating p-1 shadow-menu"
      style={{ left, top, minWidth: menuWidth }}
      role="menu"
      aria-orientation="vertical"
      onKeyDown={handleKeyDown}
      initial="hidden"
      animate="visible"
      variants={{
        hidden: { opacity: 0, y: -4, transition: { duration: 0.1, ease: [0.23, 1, 0.32, 1] } },
        visible: { opacity: 1, y: 0, transition: { duration: 0.15, ease: [0.23, 1, 0.32, 1] } },
      }}
    >
      {items.map((item, index) => {
        const Icon = item.icon;
        return (
          <button
            key={index}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors disabled:cursor-default disabled:opacity-50 ${
              item.danger
                ? 'text-danger hover:bg-danger/10'
                : 'text-text-300 hover:bg-control-hover hover:text-text-100'
            }`}
            onClick={() => {
              if (item.disabled) return;
              item.onClick();
              handleClose();
            }}
          >
            {Icon ? (
              <Icon size={15} className="shrink-0" />
            ) : (
              <span className="h-[15px] w-[15px] shrink-0" />
            )}
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.shortcut && (
              <kbd className={`ml-auto shrink-0 ${KBD_INLINE_CLASSES} text-text-500`}>
                {item.shortcut}
              </kbd>
            )}
          </button>
        );
      })}
    </motion.div>
  );

  return createPortal(menu, document.body);
}
