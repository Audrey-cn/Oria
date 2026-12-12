import { CheckCircle2, Circle, Loader2, XCircle } from 'lucide-react';

export type StatusBadgeStatus = 'pending' | 'running' | 'complete' | 'error';

interface StatusBadgeProps {
  status: StatusBadgeStatus;
  label: string;
  className?: string;
}

const statusStyles: Record<StatusBadgeStatus, string> = {
  pending: 'border-border-subtle bg-control text-text-500',
  running: 'border-border-subtle bg-control/35 text-text-300',
  complete: 'border-success/30 bg-success/10 text-success',
  error: 'border-danger/30 bg-danger/10 text-danger',
};

const statusIcons = {
  pending: Circle,
  running: Loader2,
  complete: CheckCircle2,
  error: XCircle,
} satisfies Record<StatusBadgeStatus, typeof Circle>;

export function StatusBadge({ status, label, className = '' }: StatusBadgeProps) {
  const Icon = statusIcons[status];

  return (
    <span
      className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium ${statusStyles[status]} ${className}`}
    >
      <Icon size={12} className={status === 'running' ? 'animate-spin' : undefined} />
      {label}
    </span>
  );
}
