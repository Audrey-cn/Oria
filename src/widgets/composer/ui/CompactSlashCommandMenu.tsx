import { useEffect, useRef } from 'react';
import type { ComposerSlashCommandItem } from '../model/composerReferences';

interface CompactSlashCommandMenuProps {
  id: string;
  items: ComposerSlashCommandItem[];
  selectedIndex: number;
  select: (item: ComposerSlashCommandItem) => void;
  language: 'zh' | 'en';
  companion?: boolean;
}

export function CompactSlashCommandMenu({
  id,
  items,
  selectedIndex,
  select,
  language,
  companion = false,
}: CompactSlashCommandMenuProps) {
  const selectedRef = useRef<HTMLButtonElement>(null);
  const selectedCommand = items[selectedIndex]?.command;

  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedIndex, selectedCommand]);

  if (items.length === 0) return null;

  return (
    <div
      id={id}
      role="listbox"
      aria-label={language === 'zh' ? '斜杠命令菜单' : 'Slash command menu'}
      className={
        companion
          ? 'companion-target-menu'
          : 'absolute inset-x-0 z-popover overflow-y-auto rounded-xl border border-border-subtle surface-floating p-1 shadow-popover'
      }
      style={{ top: 'auto', bottom: 'calc(100% + 4px)', maxHeight: companion ? 168 : 240 }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.map((item, index) => {
        const selected = selectedIndex === index;
        return (
          <button
            id={`${id}-${index}`}
            key={item.command}
            ref={selected ? selectedRef : undefined}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={selected}
            className={
              companion
                ? 'companion-target-option'
                : `flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                    selected ? 'bg-accent/10 text-accent' : 'text-text-300 hover:bg-control-hover'
                  }`
            }
            onClick={() => select(item)}
          >
            <span className="shrink-0 font-mono font-medium">{item.command}</span>
            <span title={item.description} className="min-w-0 truncate opacity-70">
              {item.description}
            </span>
          </button>
        );
      })}
    </div>
  );
}
