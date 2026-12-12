import { useTurnDisclosure } from './TurnDisclosure';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import type { CollapsedRunBlockGroup } from './runActivityPresentation';

export function CompletedRunBlockGroup({
  group,
  children,
}: {
  group: CollapsedRunBlockGroup;
  children: ReactNode;
}) {
  const [open, setOpen] = useTurnDisclosure(
    'tool-group:' + group.blocks[0]?.id,
    false,
    group.blocks.map((block) => 'tool:' + block.id)
  );
  return (
    <details
      className="group/tool-row min-w-0 max-w-full text-[12px] text-text-400"
      open={open}
      data-collapsed-tool-group
      data-tool-count={group.blocks.length}
    >
      <summary
        onClick={(event) => {
          event.preventDefault();
          setOpen(!open);
        }}
        className="flex cursor-pointer list-none items-center gap-1 truncate rounded-md px-1.5 py-1.5 transition-colors hover:bg-control/30"
      >
        <ChevronRight
          size={12}
          aria-hidden="true"
          className="shrink-0 transition-transform group-open/tool-row:rotate-90"
        />
        <span className="min-w-0 flex-1 truncate font-medium">{group.summary}</span>
      </summary>
      <div className="my-1 ml-1.5 min-w-0 space-y-1 overflow-x-auto border-l border-border-subtle pl-3 pb-1">
        {children}
      </div>
    </details>
  );
}
