const railRowFrame = 'h-[34px] rounded-[10px]';
const railRowGeometry = `${railRowFrame} gap-0.5`;

export const sidebarRail = {
  // The sidebar frame supplies 8px; every primary row adds 4px = a 12px optical edge.
  sectionHeading: `group relative mb-0.5 flex w-full items-center ${railRowGeometry} border border-transparent px-2.5 text-xs leading-4 font-medium text-text-300 transition-colors`,
  sectionContainer: `mb-0.5 flex w-full items-center ${railRowGeometry} border border-transparent px-2.5 text-sm leading-5 font-medium text-text-300 transition-colors hover:bg-control-hover hover:text-text-200 focus:outline-none focus-visible:bg-control-hover focus-visible:text-text-100`,
  sectionRow: `flex w-full items-center ${railRowGeometry} border border-transparent px-2.5 text-sm leading-5 font-medium text-text-300 transition-colors hover:bg-control-hover hover:text-text-200 focus:outline-none focus-visible:bg-control-hover focus-visible:text-text-100`,
  sectionTrigger: 'flex min-w-0 flex-1 items-center gap-0.5 text-left',
  row: `group mb-0.5 flex w-full items-center ${railRowGeometry} border border-transparent px-2.5 text-sm leading-5 transition-colors`,
  rowActive: 'bg-list-active text-text-100 shadow-control border-border-subtle',
  rowIdle: 'text-text-400 hover:bg-control-hover hover:text-text-200',
  threadActive: 'text-text-100',
  threadIdle: 'text-text-300 hover:text-text-200',
  iconSlot: 'flex h-4 w-4 shrink-0 items-center justify-center text-text-500',
  sectionActionGroup: 'ml-auto flex h-7 shrink-0 items-center gap-0.5',
  sectionActionButton:
    'flex size-7 shrink-0 items-center justify-center rounded-[8px] text-text-500 transition-colors hover:text-text-100',
  iconButton:
    'flex h-6 w-6 shrink-0 items-center justify-center rounded-[10px] text-text-500 transition-colors hover:text-text-100',
  // R2 values from Codex v26.818.41509 (contract §3.1/§3.2/§3.3): header icon
  // buttons are 24x24 (h-6 w-6), radius 10px (rounded-[10px]), grouped with a
  // 4px gap (gap-1); ghost = text-tertiary + hover bg-primary-ghost-hover
  // mapped onto NC tokens (text-text-500 / bg-control-hover).
  headerIconButton:
    'no-drag flex h-6 w-6 shrink-0 items-center justify-center rounded-[10px] text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent',
  headerIconButtonActive: 'bg-accent/10 text-accent hover:bg-accent/15',
  headerIconGroup: 'ml-auto flex shrink-0 items-center gap-1',
  navRow: `no-drag relative flex w-full shrink-0 items-center overflow-hidden ${railRowFrame} gap-2 px-2.5 text-start text-sm leading-5 transition-colors focus:outline-none focus-visible:bg-control-hover`,
  navRowIdle: 'text-text-300 hover:bg-control-hover hover:text-text-200',
  navRowActive: 'bg-accent/10 text-accent hover:bg-accent/15',
  navIconSlot: 'flex h-4 w-4 shrink-0 items-center justify-center text-text-500',
  title: 'text-sm leading-5',
  count: 'min-w-4 text-right text-[10px] leading-none text-text-500',
  trailing: 'relative flex h-6 w-12 shrink-0 items-center justify-end',
};
