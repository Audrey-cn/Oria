import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { motion } from 'motion/react';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import { KBD_INLINE_CLASSES } from '../../../shared/ui';

export interface SidebarActionMenuItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  moveProjectId?: string;
  submenu?: SidebarActionMenuItem[];
  /** Submenu parents open their submenu instead of dispatching a direct action. */
  onSelect?: () => void;
  /** A command that replaces the menu with its own editor closes on submit. */
  closeOnSelect?: boolean;
}

export type SidebarActionMenuSection =
  { id: string; items: SidebarActionMenuItem[] } | { id: string; type: 'separator' };

interface SidebarActionMenuProps {
  position: { x: number; y: number };
  sections: SidebarActionMenuSection[];
  minWidth?: number;
  onClose: () => void;
}

function isItemSection(
  section: SidebarActionMenuSection
): section is { id: string; items: SidebarActionMenuItem[] } {
  return !('type' in section);
}

function normalizeSections(sections: SidebarActionMenuSection[]) {
  const cleanedSections = sections
    .map((section) =>
      isItemSection(section) ? { ...section, items: section.items.filter(Boolean) } : section
    )
    .filter((section) => !isItemSection(section) || section.items.length > 0);

  const normalizedSections: SidebarActionMenuSection[] = [];

  cleanedSections.forEach((section, index) => {
    if (isItemSection(section)) {
      normalizedSections.push(section);
      return;
    }

    const previousSection = normalizedSections[normalizedSections.length - 1];
    const hasNextItemSection = cleanedSections.slice(index + 1).some(isItemSection);
    if (previousSection && isItemSection(previousSection) && hasNextItemSection) {
      normalizedSections.push(section);
    }
  });

  return normalizedSections;
}

export function SidebarActionMenu({
  position,
  sections,
  minWidth = 220,
  onClose,
}: SidebarActionMenuProps) {
  useBrowserViewOcclusion(true);
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  const [triggerRect, setTriggerRect] = useState<DOMRect | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleSections = normalizeSections(sections);
  const totalItems = visibleSections
    .filter(isItemSection)
    .reduce((count, section) => count + section.items.length, 0);
  const left = Math.max(8, Math.min(position.x, window.innerWidth - minWidth - 8));
  const estimatedHeight = totalItems * 34 + visibleSections.length * 8 + 10;
  const top = Math.max(8, Math.min(position.y, window.innerHeight - estimatedHeight - 8));

  // Close immediately — no AnimatePresence exit gating. Exit presence is
  // unreliable in this environment (the exit clone lingered with
  // pointer-events:auto and blocked mouse input after close).
  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  useEscapeDismissLayer({ enabled: true, onDismiss: handleClose, priority: 100 });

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

  const submenuRef = useRef<HTMLDivElement>(null);

  // Read trigger rect AFTER React's commit phase (ref callbacks fire in commit,
  // but submenu renders in render phase — reading the ref during render returns
  // the stale previous element). Storing in state triggers a second render with
  // correct coordinates.
  useLayoutEffect(() => {
    if (!openSubmenuId) {
      setTriggerRect(null);
      return;
    }
    const el = submenuTriggerRef.current;
    if (el) setTriggerRect(el.getBoundingClientRect());
  }, [openSubmenuId]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      const inMenu = menuRef.current?.contains(target);
      const inSubmenu = submenuRef.current?.contains(target);
      if (!inMenu && !inSubmenu) handleClose();
      else if (inMenu && openSubmenuId && !inSubmenu) setOpenSubmenuId(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setOpenSubmenuId(null);
        focusMenuItem('next');
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setOpenSubmenuId(null);
        focusMenuItem('previous');
      } else if (event.key === 'Home') {
        event.preventDefault();
        setOpenSubmenuId(null);
        focusMenuItem('first');
      } else if (event.key === 'End') {
        event.preventDefault();
        setOpenSubmenuId(null);
        focusMenuItem('last');
      } else if (event.key === 'ArrowRight') {
        const focused = document.activeElement as HTMLButtonElement | null;
        if (focused?.dataset?.submenuId) {
          event.preventDefault();
          setOpenSubmenuId(focused.dataset.submenuId);
        }
      } else if (event.key === 'ArrowLeft') {
        if (openSubmenuId) {
          event.preventDefault();
          setOpenSubmenuId(null);
          menuRef.current
            ?.querySelector<HTMLButtonElement>(`[data-submenu-id="${openSubmenuId}"]`)
            ?.focus();
        }
      } else if (event.key === 'Escape') {
        if (openSubmenuId) {
          event.preventDefault();
          setOpenSubmenuId(null);
          menuRef.current
            ?.querySelector<HTMLButtonElement>(`[data-submenu-id="${openSubmenuId}"]`)
            ?.focus();
        }
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [focusMenuItem, handleClose, openSubmenuId]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => focusMenuItem('first'));
    return () => window.cancelAnimationFrame(frame);
  }, [focusMenuItem]);

  return createPortal(
    <>
      <motion.div
        key="sidebar-action-menu"
        ref={menuRef}
        className="fixed z-top-layer flex flex-col rounded-[10px] border border-border-subtle surface-floating p-1 text-text-200 shadow-popover"
        style={{ left, top, minWidth, maxHeight: 'calc(100vh - 16px)', overflowY: 'auto' }}
        role="menu"
        aria-orientation="vertical"
        initial={{ opacity: 0, y: -4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
      >
        {visibleSections.map((section, sectionIndex) => {
          if (!isItemSection(section)) {
            return sectionIndex > 0 && sectionIndex < visibleSections.length - 1 ? (
              <div key={section.id} className="mx-1 my-1 h-px bg-border-subtle" />
            ) : null;
          }
          return (
            <div key={section.id} className="flex flex-col">
              {section.items.map((item) => {
                const Icon = item.icon;
                const hasSubmenu = Boolean(item.submenu?.length);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    ref={
                      openSubmenuId === item.id
                        ? (el) => {
                            submenuTriggerRef.current = el;
                          }
                        : undefined
                    }
                    data-sidebar-move-project-id={item.moveProjectId}
                    data-submenu-id={hasSubmenu ? item.id : undefined}
                    disabled={item.disabled}
                    onClick={() => {
                      if (item.disabled) return;
                      if (hasSubmenu) {
                        setOpenSubmenuId(openSubmenuId === item.id ? null : item.id);
                      } else {
                        item.onSelect?.();
                        if (item.closeOnSelect !== false) handleClose();
                      }
                    }}
                    onMouseEnter={() => {
                      if (!hasSubmenu) return;
                      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
                      hoverTimerRef.current = setTimeout(() => setOpenSubmenuId(item.id), 150);
                    }}
                    onMouseLeave={() => {
                      if (!hasSubmenu) return;
                      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
                    }}
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors disabled:cursor-default disabled:opacity-50 ${
                      item.danger
                        ? 'text-danger hover:bg-danger/10'
                        : 'text-text-300 hover:bg-control-hover hover:text-text-100'
                    }`}
                  >
                    {Icon ? (
                      <Icon size={15} className="shrink-0" />
                    ) : (
                      <span className="h-[15px] w-[15px] shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {hasSubmenu ? (
                      <ChevronRight size={14} className="ml-auto shrink-0 text-text-500" />
                    ) : item.shortcut ? (
                      <kbd className={`ml-auto shrink-0 ${KBD_INLINE_CLASSES} text-text-500`}>
                        {item.shortcut}
                      </kbd>
                    ) : null}
                  </button>
                );
              })}
            </div>
          );
        })}
      </motion.div>
      {openSubmenuId &&
        (() => {
          const activeItem = visibleSections
            .filter(isItemSection)
            .flatMap((s) => s.items)
            .find((i) => i.id === openSubmenuId);
          if (!activeItem?.submenu?.length) return null;
          if (!triggerRect) return null;
          const subLeft = triggerRect.right + 4;
          const subTop = triggerRect.top;
          return (
            <motion.div
              key={`submenu-${openSubmenuId}`}
              ref={submenuRef}
              className="fixed z-top-layer flex flex-col rounded-[10px] border border-border-subtle surface-floating p-1 text-text-200 shadow-popover"
              style={{
                left: subLeft,
                top: subTop,
                minWidth: 180,
                maxHeight: 'calc(100vh - 16px)',
                overflowY: 'auto',
              }}
              role="menu"
              aria-orientation="vertical"
              initial={{ opacity: 0, x: -4 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
              onMouseEnter={() => {
                if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
              }}
            >
              {activeItem.submenu!.map((subItem) => {
                const SubIcon = subItem.icon;
                return (
                  <button
                    key={subItem.id}
                    type="button"
                    role="menuitem"
                    disabled={subItem.disabled}
                    data-sidebar-move-project-id={subItem.moveProjectId}
                    onClick={() => {
                      if (subItem.disabled) return;
                      subItem.onSelect?.();
                      if (subItem.closeOnSelect !== false) handleClose();
                    }}
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors disabled:cursor-default disabled:opacity-50 ${
                      subItem.danger
                        ? 'text-danger hover:bg-danger/10'
                        : 'text-text-300 hover:bg-control-hover hover:text-text-100'
                    }`}
                  >
                    {SubIcon ? (
                      <SubIcon size={15} className="shrink-0" />
                    ) : (
                      <span className="h-[15px] w-[15px] shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{subItem.label}</span>
                  </button>
                );
              })}
            </motion.div>
          );
        })()}
    </>,
    document.body
  );
}
