import type { ComponentProps } from 'react';
import { CodexSidebar } from '../../../widgets/codex-shell';

type CodexSidebarProps = ComponentProps<typeof CodexSidebar>;

interface ChatShellSidebarPaneProps extends CodexSidebarProps {
  isMounted: boolean;
  isExpanded: boolean;
  isAnimating: boolean;
}

export function ChatShellSidebarPane({
  isMounted,
  isExpanded,
  isAnimating,
  ...sidebarProps
}: ChatShellSidebarPaneProps) {
  return (
    <div
      data-shell-sidebar-slot
      className={`min-h-0 min-w-0 ${
        isExpanded && !isAnimating ? 'overflow-visible' : 'overflow-hidden'
      }`}
    >
      {isMounted && <CodexSidebar {...sidebarProps} />}
    </div>
  );
}
