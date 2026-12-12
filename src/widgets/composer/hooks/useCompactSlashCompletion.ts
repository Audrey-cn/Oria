import { useId, useState, type KeyboardEvent } from 'react';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import { filterSlashCommands, type ComposerSlashCommandItem } from '../model/composerReferences';
import { useDesktopSlashCommandCatalog } from './useDesktopSlashCommandCatalog';

export function useCompactSlashCompletion(
  input: string,
  focused: boolean,
  language: 'zh' | 'en',
  onInsert: (text: string) => void
) {
  const id = useId();
  const [dismissed, setDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const query = focused && !dismissed ? /^\/([^\s]*)$/.exec(input)?.[1] : undefined;
  const catalog = useDesktopSlashCommandCatalog(language, query !== undefined);
  const items = query === undefined ? [] : filterSlashCommands(catalog, query);
  const selectedIndex = Math.min(activeIndex, items.length - 1);
  const visible = items.length > 0;

  useEscapeDismissLayer({
    enabled: visible,
    onDismiss: () => setDismissed(true),
    shouldDismiss: (event) => !event.isComposing && event.keyCode !== 229,
    priority: 82,
  });

  const select = (item: ComposerSlashCommandItem) => onInsert(`${item.command} `);

  return {
    id,
    items,
    selectedIndex,
    select,
    inputProps: {
      'aria-autocomplete': 'list' as const,
      'aria-controls': visible ? id : undefined,
      'aria-activedescendant': visible ? `${id}-${selectedIndex}` : undefined,
    },
    reset: () => {
      setDismissed(false);
      setActiveIndex(0);
    },
    handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
      if (
        !visible ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return false;
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        const direction = event.key === 'ArrowUp' ? -1 : 1;
        setActiveIndex((selectedIndex + direction + items.length) % items.length);
      } else if (event.key === 'Tab' || event.key === 'Enter') {
        select(items[selectedIndex]);
      } else {
        return false;
      }
      event.preventDefault();
      return true;
    },
  };
}
