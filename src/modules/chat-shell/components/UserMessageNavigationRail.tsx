import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { tLang } from '../../../shared/i18n';
import { userMessageDisplayText } from '../../../shared/utils';
import type { ChatMessage } from '../../../entities/session';
import type { AppSettings } from '../../../types';

// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// UserMessageNavigationRail 镜像（Thread B7）：i18n 4 键 R1 逐字；几何值 / CSS module
// 规则 R2 值级采用；组件逻辑重写（minified bundle 无源码形态 → R3）。书签点与输出
// 类型清单 NC 无对应域，不假绑定（铁律）——详见 docs/codex-alignment/2026-08-24-thread-b7-rail-contract.md。

export interface UserMessageNavigationRailProps {
  /** User messages in display order; position labels are 1-based (index + 1). */
  messages: ChatMessage[];
  language: AppSettings['language'];
  /** The message-list scroll element — the rail's positioning context and aria-current tracking root. */
  scrollRef: { readonly current: HTMLElement | null };
  /** Click / scrub navigation. `behavior` is 'smooth' for clicks (Codex) and 'auto' for scrub drags. */
  onNavigate: (messageId: string, behavior?: ScrollBehavior) => void;
}

/** Content column must start ≥ 48px right of the scroll container for the rail to fit (Codex Re()). */
const CONTENT_INSET_MIN_PX = 48;
/** IntersectionObserver rootMargin top inset for the visible-set (Codex Dt = 16). */
const VISIBLE_INSET_TOP_PX = 16;
/** Minimum user messages before the rail renders.
 *  Codex 原版 n.length < 4 → null；产品要求每个对话都显示，故降至 1。 */
const MIN_ITEMS = 1;

interface RailItem {
  id: string;
  content: string;
}

function escapeCssAttributeValue(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/"/g, '\\"');
}

function findItemButton(root: HTMLElement, target: Element | null): HTMLButtonElement | null {
  if (!target) return null;
  const button = target.closest<HTMLButtonElement>('[data-thread-user-message-navigation-item-id]');
  if (!button || !root.contains(button)) return null;
  return button;
}

export function UserMessageNavigationRail({
  messages,
  language,
  scrollRef,
  onNavigate,
}: UserMessageNavigationRailProps) {
  const tooltipId = useId();
  const items = useMemo<RailItem[]>(
    () =>
      messages.map((message) => ({
        id: message.id,
        content: userMessageDisplayText(message.content, '', language),
      })),
    [messages, language]
  );

  // aria-current = set of user messages intersecting the viewport (Codex p); seeded with the
  // last user message until the IntersectionObserver reports (jsdom / no-IO → stays seeded).
  const [visibleIds, setVisibleIds] = useState<Set<string>>(
    () => new Set(messages.length > 0 ? [messages[messages.length - 1].id] : [])
  );
  const [scrubItemId, setScrubItemId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<{ button: HTMLButtonElement; itemId: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [cardPos, setCardPos] = useState<{ left: number; top: number } | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const scrubRef = useRef<{ itemId: string; button: HTMLButtonElement; pointerId: number } | null>(
    null
  );
  const suppressClickRef = useRef(false);
  const pointerInsideRef = useRef(false);

  // Layout gate (Codex ie/Re): hide the rail when the content column overlaps the 48px rail lane.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const measure = () => {
      const content = root.querySelector<HTMLElement>('[data-message-list-content]');
      if (!content) {
        setReady(false);
        return;
      }
      const rootRect = root.getBoundingClientRect();
      const contentRect = content.getBoundingClientRect();
      const scale = root.offsetWidth > 0 ? rootRect.width / root.offsetWidth : 1;
      setReady(
        (contentRect.left - rootRect.left) / (scale > 0 ? scale : 1) >= CONTENT_INSET_MIN_PX
      );
    };
    measure();
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : undefined;
    observer?.observe(root);
    const content = root.querySelector<HTMLElement>('[data-message-list-content]');
    if (content) observer?.observe(content);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [scrollRef, items]);

  // Visible-set tracking (Codex Ce): IntersectionObserver over rendered user-message rows,
  // clamped to the contiguous [first, last] visible range; re-scanned when rows mount/unmount.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;

    const positionById = new Map<string, number>();
    items.forEach((item, index) => positionById.set(item.id, index));
    const intersecting = new Set<string>();
    const observed = new Map<Element, string>();
    const observedIds = new Set<string>();

    const sync = () => {
      let first = -1;
      let last = -1;
      for (const id of intersecting) {
        const position = positionById.get(id);
        if (position === undefined) continue;
        if (first === -1 || position < first) first = position;
        if (position > last) last = position;
      }
      if (first === -1) return;
      const next = new Set<string>();
      for (let position = first; position <= last; position += 1) {
        const item = items[position];
        if (item) next.add(item.id);
      }
      setVisibleIds((current) => {
        if (current.size === next.size && [...current].every((id) => next.has(id))) return current;
        return next;
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = observed.get(entry.target);
          if (!id) continue;
          if (entry.isIntersecting) intersecting.add(id);
          else intersecting.delete(id);
        }
        sync();
      },
      { root, rootMargin: `-${VISIBLE_INSET_TOP_PX}px 0px 0px 0px` }
    );

    const scan = () => {
      let changed = false;
      for (const [node, id] of [...observed]) {
        if (!positionById.has(id) || !root.contains(node)) {
          observer.unobserve(node);
          observed.delete(node);
          observedIds.delete(id);
          intersecting.delete(id);
          changed = true;
        }
      }
      for (const item of items) {
        if (observedIds.has(item.id)) continue;
        const node = root.querySelector<HTMLElement>(
          `[data-message-id="${escapeCssAttributeValue(item.id)}"]`
        );
        if (node) {
          observed.set(node, item.id);
          observedIds.add(item.id);
          observer.observe(node);
          changed = true;
        }
      }
      if (changed) sync();
    };

    scan();
    const mutation = new MutationObserver((records) => {
      if (
        records.some((record) =>
          [...record.addedNodes, ...record.removedNodes].some(
            (node) =>
              node instanceof HTMLElement &&
              (node.matches('[data-message-id]') || node.querySelector('[data-message-id]') != null)
          )
        )
      ) {
        scan();
      }
    });
    mutation.observe(root, { childList: true, subtree: true });

    return () => {
      mutation.disconnect();
      observer.disconnect();
    };
  }, [scrollRef, items]);

  // Codex D: "current" = first visible item, falling back to the last item (used by the
  // rail-list auto-scroll and the visible-set seed).
  const currentId =
    items.find((item) => visibleIds.has(item.id))?.id ?? items[items.length - 1]?.id;

  // Rail-list scroll-into-view for the current button (Codex ze: nearest edge, +1px inset).
  useEffect(() => {
    const list = listRef.current;
    if (!list || !currentId || scrubItemId) return;
    const button = list.querySelector<HTMLElement>(
      `[data-thread-user-message-navigation-item-id="${escapeCssAttributeValue(currentId)}"]`
    );
    if (!button) return;
    if (button.offsetTop < list.scrollTop) {
      list.scrollTop = button.offsetTop;
    } else if (button.offsetTop + button.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = button.offsetTop + button.offsetHeight - list.clientHeight + 1;
    }
  }, [currentId, scrubItemId]);

  // Tooltip anchor → fixed-position preview card (side: right, sideOffset: 0, align: center).
  useEffect(() => {
    if (!open || !anchor) {
      setCardPos(null);
      return;
    }
    const update = () => {
      const rect = anchor.button.getBoundingClientRect();
      setCardPos({ left: rect.right, top: rect.top + rect.height / 2 });
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [open, anchor]);

  const endScrub = useCallback((event: { pointerId: number }) => {
    const scrub = scrubRef.current;
    if (!scrub || scrub.pointerId !== event.pointerId) return;
    scrubRef.current = null;
    setScrubItemId(null);
    const button = scrub.button;
    if (
      typeof button.hasPointerCapture === 'function' &&
      button.hasPointerCapture(event.pointerId) &&
      typeof button.releasePointerCapture === 'function'
    ) {
      button.releasePointerCapture(event.pointerId);
    }
    if (!pointerInsideRef.current) {
      setAnchor(null);
      setOpen(false);
    }
    // The click that follows pointerup must be suppressed when this gesture was a scrub.
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  }, []);

  const handleListPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const list = listRef.current;
    if (!list) return;
    const button = findItemButton(list, event.target instanceof Element ? event.target : null);
    if (!button) return;
    const itemId = button.dataset.threadUserMessageNavigationItemId;
    if (!itemId) return;
    suppressClickRef.current = false;
    scrubRef.current = { itemId, button, pointerId: event.pointerId };
    setScrubItemId(itemId);
    setAnchor({ button, itemId });
    setOpen(true);
    if (typeof button.setPointerCapture === 'function') {
      button.setPointerCapture(event.pointerId);
    }
  }, []);

  const handleListPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const scrub = scrubRef.current;
      if (!scrub) {
        // Hover anchor (Codex H, non-scrub branch): follow the item under the pointer.
        const list = listRef.current;
        if (!list) return;
        const rect = list.getBoundingClientRect();
        const elementAt =
          typeof document.elementFromPoint === 'function'
            ? document.elementFromPoint(
                rect.left + rect.width / 2,
                Math.max(rect.top, Math.min(event.clientY, rect.bottom - 1))
              )
            : null;
        const button = findItemButton(list, elementAt);
        if (!button) return;
        const itemId = button.dataset.threadUserMessageNavigationItemId;
        if (!itemId) return;
        pointerInsideRef.current = true;
        setAnchor((current) => (current?.itemId === itemId ? current : { button, itemId }));
        setOpen(true);
        return;
      }
      if (scrub.pointerId !== event.pointerId) return;
      if (event.buttons % 2 === 0) {
        endScrub(event);
        return;
      }
      const list = listRef.current;
      if (!list) return;
      const rect = list.getBoundingClientRect();
      const elementAt =
        typeof document.elementFromPoint === 'function'
          ? document.elementFromPoint(
              rect.left + rect.width / 2,
              Math.max(rect.top, Math.min(event.clientY, rect.bottom - 1))
            )
          : null;
      const button = findItemButton(list, elementAt);
      if (!button) return;
      const itemId = button.dataset.threadUserMessageNavigationItemId;
      if (!itemId || itemId === scrub.itemId) return;
      scrubRef.current = { ...scrub, itemId };
      setScrubItemId(itemId);
      setAnchor({ button, itemId });
      suppressClickRef.current = true;
      onNavigate(itemId, 'auto');
    },
    [endScrub, onNavigate]
  );

  const handleListPointerLeave = useCallback(() => {
    pointerInsideRef.current = false;
    if (!scrubRef.current) {
      setAnchor(null);
      setOpen(false);
    }
  }, []);

  const handleListBlur = useCallback((event: React.FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (next && listRef.current?.contains(next)) return;
    if (!scrubRef.current) {
      setAnchor(null);
      setOpen(false);
    }
  }, []);

  const handleItemClick = useCallback(
    (item: RailItem, event: React.MouseEvent<HTMLButtonElement>) => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      setAnchor({ button: event.currentTarget, itemId: item.id });
      setOpen(true);
      onNavigate(item.id, 'smooth');
    },
    [onNavigate]
  );

  const handleItemPointerEnter = useCallback(
    (item: RailItem, event: React.PointerEvent<HTMLButtonElement>) => {
      pointerInsideRef.current = true;
      setAnchor({ button: event.currentTarget, itemId: item.id });
      setOpen(true);
    },
    []
  );

  const handleItemFocus = useCallback(
    (item: RailItem, event: React.FocusEvent<HTMLButtonElement>) => {
      setAnchor({ button: event.currentTarget, itemId: item.id });
      setOpen(true);
    },
    []
  );

  const anchorItem = anchor ? items.find((item) => item.id === anchor.itemId) : undefined;
  const anchorContent = anchorItem?.content.trim() ?? '';

  if (!ready || items.length < MIN_ITEMS) return null;

  return (
    <nav
      aria-label={tLang(language, 'thread.userMessageNavigation.ariaLabel')}
      data-user-message-navigation-rail
      className="absolute top-1/2 left-4 z-overlay -translate-y-1/2"
    >
      <div
        ref={listRef}
        data-floating-navigation-rail-list
        data-thread-user-message-navigation-rail-list
        data-scrubbing={scrubItemId != null || undefined}
        className="usrnm-list flex max-h-[min(70vh,40rem)] flex-col overflow-y-auto overscroll-contain [--edge-fade-distance:2.5rem]"
        onPointerDownCapture={handleListPointerDown}
        onPointerUpCapture={endScrub}
        onPointerCancelCapture={endScrub}
        onLostPointerCapture={endScrub}
        onPointerEnter={() => {
          pointerInsideRef.current = true;
        }}
        onPointerMove={handleListPointerMove}
        onPointerLeave={handleListPointerLeave}
        onBlur={handleListBlur}
      >
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            data-thread-user-message-navigation-item-id={item.id}
            data-scrub-target={scrubItemId === item.id || undefined}
            aria-current={visibleIds.has(item.id) ? 'true' : undefined}
            aria-describedby={open && anchor?.itemId === item.id ? tooltipId : undefined}
            aria-label={tLang(language, 'thread.userMessageNavigation.jumpAriaLabel', {
              position: String(index + 1),
            })}
            className="flex h-2.5 w-9 shrink-0 cursor-pointer items-center outline-none"
            onClick={(event) => handleItemClick(item, event)}
            onFocus={(event) => handleItemFocus(item, event)}
            onPointerEnter={(event) => handleItemPointerEnter(item, event)}
          >
            <span className="flex h-0.5 w-[30px] items-center">
              <span className="usrnm-marker">
                <span className="usrnm-marker-line" />
              </span>
            </span>
          </button>
        ))}
      </div>
      {open &&
        anchor &&
        cardPos &&
        createPortal(
          <div
            id={tooltipId}
            role="tooltip"
            data-thread-user-message-navigation-tooltip-preview
            className="w-80 max-w-[calc(100vw-1rem)] overflow-hidden rounded-[12px] surface-floating p-2 text-[14px] leading-5 text-text-100 shadow-popover ring-[0.5px] ring-border backdrop-blur-sm"
            style={{
              position: 'fixed',
              left: cardPos.left,
              top: cardPos.top,
              transform: 'translateY(-50%)',
              maxWidth: 'min(20rem, calc(100vw - 16px))',
              // 同样 portal 到 body 的置顶摘要弹窗（shared Popover）以内联
              // zIndex 9999 绘制；tooltip 必须高于它，否则悬浮预览被整面遮挡。
              zIndex: 10000,
            }}
          >
            <div className="line-clamp-3 whitespace-pre-wrap break-words">
              {anchorContent || tLang(language, 'thread.userMessageNavigation.noContent')}
            </div>
          </div>,
          document.body
        )}
    </nav>
  );
}
