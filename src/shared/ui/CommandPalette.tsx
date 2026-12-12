import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Search } from 'lucide-react';
import { useEscapeDismissLayer } from '../hooks/useEscapeDismissLayer';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { EASE_OUT } from '../motion/config';
import { KBD_INLINE_CLASSES } from './kbd-constants';

export interface CommandItem {
  id: string;
  label: string;
  category?: string;
  shortcut?: string;
  secondary?: string;
  keywords?: string[];
  handler: () => void;
}

interface CommandPaletteGroup {
  category: string;
  items: Array<{ command: CommandItem; index: number }>;
}

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  commands: CommandItem[];
  ariaLabel?: string;
  placeholder?: string;
  emptyLabel?: string;
  /** Controlled query mode (batch-2 contract §2.1 group swap). Undefined = internal state. */
  query?: string;
  onQueryChange?: (query: string) => void;
  /** Rendered as aria-describedby on the dialog (Codex `codex.commandMenu.dialogDescription`). */
  description?: string;
  /** Announced through an aria-live region when the active row changes (Codex `recentThreadSelectionAnnouncement`). */
  announcement?: (announce: {
    command: CommandItem;
    position: number;
    count: number;
  }) => string | undefined;
}

function fuzzyMatch(query: string, text: string): boolean {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (t.includes(q)) return true;
  let qi = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) qi++;
  }
  return qi === q.length;
}

export function resolveCommandPaletteSelection(
  commands: CommandItem[],
  query: string,
  selectedIndex: number
): {
  filtered: CommandItem[];
  groups: CommandPaletteGroup[];
  activeIndex: number;
  activeCommand?: CommandItem;
} {
  const matches = query.trim()
    ? commands.filter((command) =>
        fuzzyMatch(
          query,
          [command.label, command.secondary, ...(command.keywords ?? [])].filter(Boolean).join(' ')
        )
      )
    : commands;
  const commandsByCategory = new Map<string, CommandItem[]>();
  for (const command of matches) {
    const category = command.category || 'General';
    const categoryCommands = commandsByCategory.get(category) ?? [];
    categoryCommands.push(command);
    commandsByCategory.set(category, categoryCommands);
  }

  const filtered: CommandItem[] = [];
  const groups = Array.from(commandsByCategory, ([category, categoryCommands]) => ({
    category,
    items: categoryCommands.map((command) => {
      const item = { command, index: filtered.length };
      filtered.push(command);
      return item;
    }),
  }));
  const activeIndex =
    filtered.length > 0 ? Math.min(Math.max(selectedIndex, 0), filtered.length - 1) : -1;
  return { filtered, groups, activeIndex, activeCommand: filtered[activeIndex] };
}

export function CommandPalette({
  isOpen,
  onClose,
  commands,
  ariaLabel = 'Command palette',
  placeholder = 'Type a command...',
  emptyLabel = 'No matching commands',
  query: queryProp,
  onQueryChange,
  description,
  announcement,
}: CommandPaletteProps) {
  useBrowserViewOcclusion(isOpen);
  // Dismiss the modal before background layers such as the docked overview.
  useEscapeDismissLayer({ enabled: isOpen, onDismiss: onClose, priority: 300 });
  const [internalQuery, setInternalQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const query = queryProp ?? internalQuery;
  const setQuery = onQueryChange ?? setInternalQuery;
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const focusTrapRef = useFocusTrap<HTMLDivElement>(isOpen);
  const listboxId = useId();
  const descriptionId = useId();
  const activeOptionId = (idx: number) => `${listboxId}-option-${idx}`;

  const { filtered, groups, activeIndex, activeCommand } = useMemo(
    () => resolveCommandPaletteSelection(commands, query, selectedIndex),
    [commands, query, selectedIndex]
  );

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      // Codex chat-search form opens focused AND selected (contract §2.1).
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const executeSelected = useCallback(() => {
    if (activeCommand) {
      onClose();
      activeCommand.handler();
    }
  }, [activeCommand, onClose]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          setSelectedIndex((i) => Math.min(i + 1, filtered.length - 1));
          break;
        case 'ArrowUp':
          e.preventDefault();
          setSelectedIndex((i) => Math.max(i - 1, 0));
          break;
        case 'Enter':
          e.preventDefault();
          executeSelected();
          break;
        case 'Escape':
          e.preventDefault();
          onClose();
          break;
      }
    },
    [filtered.length, executeSelected, onClose]
  );

  useEffect(() => {
    if (!isOpen) return;
    const selected = listRef.current?.querySelector<HTMLElement>(
      '[role="option"][aria-selected="true"]'
    );
    selected?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, isOpen, filtered.length]);

  const liveAnnouncement = useMemo(() => {
    if (!announcement || activeIndex < 0 || !activeCommand) return '';
    return (
      announcement({
        command: activeCommand,
        position: activeIndex + 1,
        count: filtered.length,
      }) ?? ''
    );
  }, [announcement, activeIndex, activeCommand, filtered.length]);

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="command-palette-scrim"
          ref={focusTrapRef}
          className="fixed inset-0 z-command flex items-start justify-center px-4 pb-4 pt-[clamp(16px,25dvh,240px)] scrim-modal backdrop-blur-sm"
          onClick={onClose}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25, ease: EASE_OUT }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            aria-describedby={description ? descriptionId : undefined}
            className="flex max-h-[min(640px,100%)] origin-top w-full max-w-xl flex-col overflow-hidden rounded-[var(--oria-radius-lg)] border border-[var(--oria-border-subtle)] bg-[var(--oria-surface-floating)] shadow-modal"
            style={{
              backdropFilter: 'var(--oria-crystalline-blur, var(--oria-blur-glass))',
              WebkitBackdropFilter: 'var(--oria-crystalline-blur, var(--oria-blur-glass))',
            }}
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
          >
            {description && (
              <p id={descriptionId} className="sr-only">
                {description}
              </p>
            )}
            <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-3 py-2.5">
              <Search size={16} className="shrink-0 text-text-400" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedIndex(0);
                }}
                onKeyDown={handleKeyDown}
                placeholder={placeholder}
                className="flex-1 bg-transparent text-sm text-text-100 outline-none placeholder:text-text-400"
                role="combobox"
                aria-expanded="true"
                aria-controls={listboxId}
                aria-activedescendant={activeIndex >= 0 ? activeOptionId(activeIndex) : undefined}
                aria-label={ariaLabel}
              />
              <kbd className={`hidden shrink-0 ${KBD_INLINE_CLASSES} text-text-300 sm:inline`}>
                Esc
              </kbd>
            </div>
            <div
              ref={listRef}
              id={listboxId}
              className="min-h-0 overflow-y-auto py-2"
              role="listbox"
            >
              {filtered.length === 0 && (
                <div className="px-4 py-6 text-center text-xs text-text-500">{emptyLabel}</div>
              )}
              {groups.map(({ category, items }) => (
                <div key={category}>
                  <div className="px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-text-300">
                    {category}
                  </div>
                  {items.map(({ command: cmd, index: idx }) => {
                    const isSelected = idx === activeIndex;
                    return (
                      <div
                        key={cmd.id}
                        id={activeOptionId(idx)}
                        role="option"
                        aria-selected={isSelected}
                        data-command-item={cmd.id}
                        className={`flex cursor-pointer items-center justify-between px-3 py-2 text-sm ${
                          isSelected
                            ? 'bg-accent/10 text-text-100'
                            : 'text-text-300 hover:bg-control-hover'
                        }`}
                        onClick={() => {
                          onClose();
                          cmd.handler();
                        }}
                        onMouseEnter={() => setSelectedIndex(idx)}
                      >
                        <span className="min-w-0 truncate">
                          <span>{cmd.label}</span>
                          {cmd.secondary && (
                            <span className="ml-2 text-xs text-text-300">{cmd.secondary}</span>
                          )}
                        </span>
                        {cmd.shortcut && (
                          <kbd className={`${KBD_INLINE_CLASSES} text-text-500`}>
                            {cmd.shortcut}
                          </kbd>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            <span role="status" aria-live="polite" className="sr-only">
              {liveAnnouncement}
            </span>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
