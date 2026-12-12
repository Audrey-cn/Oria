// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// Radix DropdownMenuSub flyout 行为镜像：portal 到 body、父项右缘 +4px 定位（右缘不足翻左）、
// hover/click/ArrowRight 打开、ArrowLeft/Esc 关闭。NC 无 Radix → 自绘（R3：逻辑重写，几何/文案值级采用）。
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { ThreadHeaderMenuItem } from '../model/thread-header-registry';
import { KBD_INLINE_CLASSES } from '../../../shared/ui';

const SUBMENU_OFFSET = 4;
const VIEWPORT_PAD = 4;
const MIN_WIDTH = 180;

interface MenuSubmenuFlyoutProps {
  flyoutId: string;
  ariaLabel: string;
  items: ThreadHeaderMenuItem[];
  anchor: DOMRect | null;
  flyoutRef: RefObject<HTMLDivElement | null>;
  onItemSelect: (item: ThreadHeaderMenuItem) => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

export function MenuSubmenuFlyout({
  flyoutId,
  ariaLabel,
  items,
  anchor,
  flyoutRef,
  onItemSelect,
  onPointerEnter,
  onPointerLeave,
}: MenuSubmenuFlyoutProps) {
  const measuredRef = useRef(false);
  const [position, setPosition] = useState(() => ({
    left: anchor ? anchor.right + SUBMENU_OFFSET : 0,
    top: anchor?.top ?? 0,
  }));

  useLayoutEffect(() => {
    const el = flyoutRef.current;
    if (!el || !anchor) return;
    const rect = el.getBoundingClientRect();
    const width = rect.width || MIN_WIDTH;
    const height = rect.height || items.length * 32;
    let left = anchor.right + SUBMENU_OFFSET;
    if (left + width > window.innerWidth - VIEWPORT_PAD) {
      // 右缘不足 → 翻到父项左侧（Radix side=left 行为）
      left = anchor.left - width - SUBMENU_OFFSET;
    }
    left = Math.max(VIEWPORT_PAD, left);
    let top = anchor.top;
    if (top + height > window.innerHeight - VIEWPORT_PAD) {
      top = Math.max(VIEWPORT_PAD, window.innerHeight - height - VIEWPORT_PAD);
    }
    if (!measuredRef.current || rect.left !== left || rect.top !== top) {
      measuredRef.current = true;
      setPosition({ left, top });
    }
  }, [anchor, flyoutRef, items]);

  const isOpen = Boolean(anchor) && typeof document !== 'undefined';
  const menuKey = isOpen ? 'submenu-open' : undefined;

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key={menuKey}
          ref={flyoutRef}
          id={flyoutId}
          role="menu"
          aria-label={ariaLabel}
          data-thread-header-submenu-flyout
          onMouseEnter={onPointerEnter}
          onMouseLeave={onPointerLeave}
          initial={{ opacity: 0, y: -4, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
          className="fixed rounded-[10px] border border-border-subtle surface-floating shadow-popover"
          style={{ left: position.left, top: position.top, minWidth: MIN_WIDTH, zIndex: 9999 }}
        >
          <div className="px-1 py-1">
            {items.map((item) =>
              item.enabled === false ? null : (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  data-title-menu-item
                  data-thread-header-menu-item={item.id}
                  className={`group flex w-full items-center gap-2 rounded-[10px] px-2 py-[5px] text-sm transition-colors focus-visible:outline-none ${
                    item.danger
                      ? 'text-danger hover:bg-danger/10'
                      : 'text-text-300 hover:bg-control-hover hover:text-text-100 focus-visible:bg-control-hover focus-visible:text-text-100'
                  }`}
                  onClick={() => onItemSelect(item)}
                >
                  <span className="flex h-[15px] w-[15px] shrink-0 items-center justify-center opacity-75 group-hover:opacity-100">
                    {item.icon}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                  {item.accelerator ? (
                    <kbd className={`ml-auto shrink-0 ${KBD_INLINE_CLASSES} text-text-500`}>
                      {item.accelerator}
                    </kbd>
                  ) : null}
                </button>
              )
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
