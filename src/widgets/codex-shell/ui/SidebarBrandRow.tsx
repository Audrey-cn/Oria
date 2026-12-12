import { Command } from 'lucide-react';
import { BRAND } from '@/shared/brand';

import { sidebarRail } from './sidebarRail';

export function SidebarBrandRow() {
  return (
    <div
      data-sidebar-brand-row
      aria-label={BRAND.brandName}
      className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm font-semibold leading-5 text-text-200"
    >
      <span className={sidebarRail.iconSlot} aria-hidden="true">
        <Command size={14} strokeWidth={1.75} />
      </span>
      <span className="truncate">{BRAND.brandName}</span>
    </div>
  );
}
