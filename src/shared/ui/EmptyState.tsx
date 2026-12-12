import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
}

export function EmptyState({ icon: Icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-24 text-center">
      <div className="mb-4 rounded-full bg-control/60 p-4">
        <Icon size={32} className="text-text-400" />
      </div>
      <h2 className="mb-2 text-lg font-medium text-text-200">{title}</h2>
      {description && <p className="mb-6 max-w-sm text-sm text-text-400">{description}</p>}
      {action && <div className="flex gap-2">{action}</div>}
    </div>
  );
}
