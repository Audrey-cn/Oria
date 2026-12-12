import type { ReactNode } from 'react';

export function AutomationFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <span className="shrink-0 text-text-500">{label}</span>
      <span className="min-w-0 truncate text-right text-text-100">{value}</span>
    </div>
  );
}

export function SettingsRailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-1 py-2">
      <span className="shrink-0 text-sm text-text-500">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
