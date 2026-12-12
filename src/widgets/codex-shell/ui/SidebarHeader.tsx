import { Blocks, CalendarClock, Orbit, SquarePen } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSidebarStore } from '../model/useSidebarStore';
import { shellCopy } from './shell.utils';
import { sidebarRail } from './sidebarRail';
import type { AppSettings } from '../../../types';

interface SidebarHeaderProps {
  settings: AppSettings;
  needsAttention?: boolean;
  /** 自动化导航的未读圆点（cron 需人工关注 = error|needs-review，契约 §2.2 R2）。 */
  automationsUnreadActivity?: boolean;
  onNew: () => void;
  onOpenAutomations?: () => void;
  onOpenPlugins?: () => void;
}

export function SidebarHeader({
  settings,
  automationsUnreadActivity = false,
  onNew,
  onOpenAutomations,
  onOpenPlugins,
}: SidebarHeaderProps) {
  const [starmapOpen, setStarmapOpen] = useState(false);
  useEffect(() => {
    const update = (event: Event) =>
      setStarmapOpen(Boolean((event as CustomEvent<boolean>).detail));
    window.addEventListener('oria:memory-starmap-state', update);
    return () => window.removeEventListener('oria:memory-starmap-state', update);
  }, []);
  const closeContextMenu = useSidebarStore((s) => s.closeContextMenu);
  const t = shellCopy[settings.language === 'zh' ? 'zh' : 'en'];
  const navRowClassName = `group ${sidebarRail.navRow} ${sidebarRail.navRowIdle}`;
  const isMac = typeof navigator !== 'undefined' && /Mac|iP(ad|hone|od)/.test(navigator.platform);
  const newChatShortcut = isMac ? '⌘N' : 'Ctrl+N';

  return (
    <div className="draggable space-y-1 px-0 pb-1 pt-2">
      <button
        type="button"
        onClick={() => {
          closeContextMenu();
          onNew();
        }}
        className={navRowClassName}
      >
        <span className={sidebarRail.navIconSlot}>
          <SquarePen size={16} />
        </span>
        <span className="truncate">{t.newThread}</span>
        <kbd
          aria-hidden
          className="ml-auto shrink-0 font-sans text-[11px] text-text-500 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
        >
          {newChatShortcut}
        </kbd>
      </button>

      {/* 顶部导航：记忆星图 / 自动化 / 扩展中心（搜索按钮已移至顶栏折叠按钮左侧） */}
      <nav aria-label={t.sidebarNavigation} className="flex shrink-0 flex-col gap-px">
        <button
          type="button"
          data-memory-starmap-trigger
          aria-current={starmapOpen ? 'page' : undefined}
          onClick={() => {
            closeContextMenu();
            window.dispatchEvent(new Event('oria:open-memory-starmap'));
          }}
          className={`group ${sidebarRail.navRow} ${starmapOpen ? sidebarRail.navRowActive : sidebarRail.navRowIdle}`}
        >
          <span className={sidebarRail.navIconSlot}>
            <Orbit size={16} />
          </span>
          <span className="truncate">
            {settings.language === 'zh' ? '记忆星图' : 'Memory Starmap'}
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            closeContextMenu();
            onOpenAutomations?.();
          }}
          className={navRowClassName}
        >
          <span className={sidebarRail.navIconSlot}>
            <CalendarClock size={16} />
          </span>
          <span className="truncate">{t.automationsNav}</span>
          {automationsUnreadActivity ? (
            <span
              data-sidebar-automations-dot
              aria-hidden
              className="ml-1.5 h-2 w-2 shrink-0 rounded-full bg-accent"
            />
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => {
            closeContextMenu();
            onOpenPlugins?.();
          }}
          className={navRowClassName}
        >
          <span className={sidebarRail.navIconSlot}>
            <Blocks size={16} />
          </span>
          <span className="truncate">{t.plugins}</span>
        </button>
      </nav>
    </div>
  );
}
