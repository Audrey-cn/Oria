import { Laptop } from 'lucide-react';

interface DesktopOnlyNoticeProps {
  title: string;
  description?: string;
}

export function DesktopOnlyNotice({ title, description }: DesktopOnlyNoticeProps) {
  return (
    <div
      data-desktop-only-notice
      className="flex items-start gap-3 rounded-md border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning"
    >
      <Laptop size={14} className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        <div className="font-medium">{title}</div>
        {description && <p className="mt-0.5 text-warning/80">{description}</p>}
      </div>
    </div>
  );
}
