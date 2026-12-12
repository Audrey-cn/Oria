import type { ReactNode } from 'react';

interface SidebarDockProps {
  children: ReactNode;
  collapsed?: boolean;
  collapsedModeToggle?: ReactNode;
}

/** Quiet identity row; the compact rail keeps its single return control above it. */
export function SidebarDock({
  children,
  collapsed = false,
  collapsedModeToggle,
}: SidebarDockProps) {
  return (
    <div className={`shell-bottom-dock${collapsed ? ' shell-bottom-dock--collapsed' : ''}`}>
      {collapsed ? collapsedModeToggle : null}
      {children}
    </div>
  );
}
