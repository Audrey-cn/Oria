import type { MouseEvent, PointerEvent } from 'react';
import { createContext, useContext } from 'react';
import { FolderOpen, FileText, Globe, MessagesSquare, type LucideIcon } from 'lucide-react';
import type { DirectiveAction } from './DirectiveChipActions';
import { useLinkTitle } from '../lib/linkTitle';

export interface DirectiveChipHoverContextValue {
  actions: Record<string, DirectiveAction>;
  locale: 'zh' | 'en';
  onChipHover: (kind: string, value: string, hovered: boolean, rect?: DOMRect) => void;
}

export const DirectiveChipHoverContext = createContext<DirectiveChipHoverContextValue | null>(null);

export function useDirectiveChipHover(): DirectiveChipHoverContextValue | null {
  return useContext(DirectiveChipHoverContext);
}

const KIND_ICONS: Record<string, LucideIcon> = {
  file: FileText,
  folder: FolderOpen,
  url: Globe,
  session: MessagesSquare,
};

interface DirectiveChipProps {
  kind: string;
  value: string;
  /** The raw directive text to display (quotes and all). */
  display: string;
  action?: DirectiveAction;
  onHoverChange?: (hovered: boolean, rect?: DOMRect) => void;
}

/** Inline chip for a `@kind:value` directive. Kinds with an action are
 *  clickable; the hover pill is rendered by the parent actions host. */
export function DirectiveChip({ kind, value, display, action, onHoverChange }: DirectiveChipProps) {
  const Icon = KIND_ICONS[kind] ?? FileText;
  const fetchedTitle = useLinkTitle(kind === 'url' ? value : null);
  const label = fetchedTitle || display;
  const activate = action?.run ? () => action.run(value) : undefined;
  const handleClick = (event: MouseEvent) => {
    event.stopPropagation();
    activate?.();
  };

  const body = (
    <>
      <Icon className="shrink-0 opacity-70" size={12} />
      <span className="[overflow-wrap:anywhere]">{label}</span>
    </>
  );

  const shared = {
    'data-ref-kind': kind,
    'data-ref-id': value,
    title: display,
    onPointerEnter: (event: PointerEvent) => {
      onHoverChange?.(true, (event.currentTarget as HTMLElement).getBoundingClientRect());
    },
    onPointerLeave: () => onHoverChange?.(false),
  };

  const className = `inline-flex max-w-full items-center gap-1 rounded bg-primary-secondary/70 px-1.5 py-0.5 text-[13px] text-accent-secondary transition-colors hover:bg-primary-secondary ${
    activate ? 'cursor-pointer hover:brightness-110' : ''
  }`;

  if (activate) {
    return (
      <button type="button" onClick={handleClick} className={className} {...shared}>
        {body}
      </button>
    );
  }
  return (
    <span className={className} {...shared}>
      {body}
    </span>
  );
}
