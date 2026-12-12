import { cn } from '../utils';

interface ShimmerLineProps {
  width?: string;
  className?: string;
}

export function ShimmerLine({ width = '100%', className }: ShimmerLineProps) {
  return <div className={cn('h-3 rounded-sm shimmer-line', className)} style={{ width }} />;
}

interface ShimmerBlockProps {
  lines?: number;
  gap?: string;
  className?: string;
}

export function getShimmerLineWidth(index: number, total: number): string {
  if (index === total - 1) return '60%';
  return index % 2 === 0 ? '88%' : '94%';
}

export function ShimmerBlock({ lines = 3, gap = '8px', className }: ShimmerBlockProps) {
  return (
    <div className={cn('space-y-0', className)} style={{ gap }}>
      {Array.from({ length: lines }, (_, i) => {
        const width = getShimmerLineWidth(i, lines);
        return <ShimmerLine key={i} width={width} />;
      })}
    </div>
  );
}

interface ShimmerRunIndicatorProps {
  className?: string;
}

export function ShimmerRunIndicator({ className }: ShimmerRunIndicatorProps) {
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
      </span>
      <div className="flex items-center gap-1.5">
        <ShimmerLine width="48px" className="h-2.5" />
        <ShimmerLine width="32px" className="h-2.5" />
      </div>
    </div>
  );
}

interface ShimmerMessageProps {
  className?: string;
}

export function ShimmerMessage({ className }: ShimmerMessageProps) {
  return (
    <div className={cn('space-y-3 py-2', className)}>
      <ShimmerLine width="90%" />
      <ShimmerLine width="100%" />
      <ShimmerLine width="75%" />
    </div>
  );
}
