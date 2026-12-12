import type { LucideIcon } from 'lucide-react';

export interface InlineActionItem {
  id: string;
  icon: LucideIcon;
  label: string;
  onClick: (event: React.MouseEvent) => void;
  visible?: boolean;
  disabled?: boolean;
  busy?: boolean;
  iconClassName?: string;
}

interface InlineActionsProps {
  actions: InlineActionItem[];
  absolutePositioned?: boolean;
}

export function InlineActions({ actions, absolutePositioned = false }: InlineActionsProps) {
  const visibleActions = actions.filter((a) => a.visible !== false);

  if (visibleActions.length === 0) return null;

  const baseClass = absolutePositioned
    ? 'absolute right-0 flex items-center gap-0.5 opacity-0 transition-opacity pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto'
    : 'flex items-center gap-0.5 opacity-0 transition-opacity pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto';

  return (
    <div className={baseClass}>
      {visibleActions.map((action) => {
        const Icon = action.icon;
        return (
          <button
            key={action.id}
            type="button"
            onClick={action.onClick}
            disabled={action.disabled}
            aria-busy={action.busy || undefined}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-500 transition-colors hover:text-text-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default disabled:opacity-50"
            aria-label={action.label}
            title={action.label}
          >
            <Icon size={12} className={action.iconClassName} />
          </button>
        );
      })}
    </div>
  );
}
