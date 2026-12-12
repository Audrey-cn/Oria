import { useEffect, useId, useRef, useState } from 'react';
import { Search, Users, X } from 'lucide-react';
import type { BotGroupRoom } from '../model/groupTypes';
import type { BotCardView, BotLanguage } from '../model/types';
import { BotGlassModal } from './BotGlassModal';

interface BotSearchModalProps {
  language: BotLanguage;
  cards: readonly BotCardView[];
  groups: readonly BotGroupRoom[];
  query: string;
  onQueryChange: (query: string) => void;
  onSelectBot: (card: BotCardView) => void;
  onSelectGroup: (id: string) => void;
  onClose: () => void;
}

export function BotSearchModal({
  language,
  cards,
  groups,
  query,
  onQueryChange,
  onSelectBot,
  onSelectGroup,
  onClose,
}: BotSearchModalProps) {
  const zh = language === 'zh';
  const title = zh ? '搜索 Bot 与群组' : 'Search Bots & groups';
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const [activeIndex, setActiveIndex] = useState(0);
  const normalized = query.trim().toLocaleLowerCase();
  const matches = (text: string) => text.toLocaleLowerCase().includes(normalized);
  const results = [
    ...cards
      .filter((card) =>
        matches(`${card.displayName}\n${card.subtitle}\n${card.id}\n${card.profile ?? ''}`)
      )
      .map((card) => ({
        id: `card:${card.id}`,
        label: card.displayName,
        detail: card.subtitle,
        group: card.kind === 'group',
        select: () => onSelectBot(card),
      })),
    ...groups
      .filter((room) =>
        matches(
          `${room.name}\n${room.members
            .map((member) => {
              const card = cards.find((item) => item.profile === member.profile);
              return `${member.display_name ?? ''} @${member.handle ?? ''} ${card?.displayName ?? ''}`;
            })
            .join('\n')}`
        )
      )
      .map((room) => ({
        id: `room:${room.room_id}`,
        label: room.name,
        detail: room.members
          .map((member) => member.display_name || member.handle || member.profile)
          .filter(Boolean)
          .join(' · '),
        group: true,
        select: () => onSelectGroup(room.room_id),
      })),
  ];
  const index = Math.min(activeIndex, Math.max(0, results.length - 1));
  const activeId = results[index] ? `${listId}-${results[index].id}` : undefined;

  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  function select(index: number) {
    const result = results[index];
    if (!result) return;
    result.select();
    onClose();
  }

  return (
    <BotGlassModal title={title} onClose={onClose} className="bot-search-modal">
      <div className="bot-search" role="search">
        <Search size={18} aria-hidden="true" />
        <input
          ref={inputRef}
          data-modal-autofocus
          type="search"
          aria-label={title}
          placeholder={zh ? '搜索 Bot 与群组…' : 'Search Bots & groups…'}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={activeId}
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setActiveIndex(0);
            onQueryChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (results.length)
                setActiveIndex(
                  (index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length
                );
            } else if (event.key === 'Enter') {
              event.preventDefault();
              select(index);
            }
          }}
        />
        {query.length > 0 && (
          <button
            type="button"
            className="bot-search-clear"
            aria-label={zh ? '清除搜索' : 'Clear search'}
            onClick={() => {
              setActiveIndex(0);
              onQueryChange('');
              inputRef.current?.focus();
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      <div id={listId} role="listbox" aria-label={title} className="bot-search-results">
        {results.map((result, position) => (
          <button
            key={result.id}
            id={`${listId}-${result.id}`}
            ref={position === index ? activeRef : undefined}
            type="button"
            role="option"
            aria-selected={position === index}
            tabIndex={-1}
            className="bot-search-result"
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setActiveIndex(position)}
            onClick={() => select(position)}
          >
            {result.group ? (
              <Users size={16} aria-hidden="true" />
            ) : (
              <Search size={16} aria-hidden="true" />
            )}
            <span className="bot-search-result-copy">
              <span>{result.label}</span>
              {result.detail && <span className="bot-search-result-detail">{result.detail}</span>}
            </span>
            <span className="bot-search-result-kind">
              {result.group ? (zh ? '群组' : 'Group') : 'Bot'}
            </span>
          </button>
        ))}
      </div>
      {results.length === 0 && (
        <p role="status" className="bot-search-empty">
          {zh ? '没有匹配的 Bot 或群组' : 'No matching Bots or groups'}
        </p>
      )}
    </BotGlassModal>
  );
}
