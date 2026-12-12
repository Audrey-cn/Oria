import { memo } from 'react';

interface DiffStatBadgeProps {
  additions?: number;
  deletions?: number;
  className?: string;
  monochrome?: boolean;
  animated?: boolean;
}

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

function normalizeStat(value: number | undefined) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.trunc(value));
}

function AnimatedDigit({ digit }: { digit: string }) {
  return (
    <span className="diff-stat-digit-column" aria-hidden="true">
      <span className={`diff-stat-digit-stack diff-stat-digit-stack-${digit}`}>
        {DIGITS.map((item) => (
          <span key={item}>{item}</span>
        ))}
      </span>
    </span>
  );
}

function DiffStatNumber({ value, animated }: { value: number; animated: boolean }) {
  const text = String(value);
  if (!animated) return <>{text}</>;

  return (
    <span className="inline-flex items-baseline" aria-label={text}>
      {Array.from(text).map((char, index) =>
        /\d/.test(char) ? (
          <AnimatedDigit key={`${index}:${char}`} digit={char} />
        ) : (
          <span key={`${index}:${char}`} aria-hidden="true">
            {char}
          </span>
        )
      )}
    </span>
  );
}

function DiffStatBadgeComponent({
  additions = 0,
  deletions = 0,
  className = '',
  monochrome = false,
  animated = true,
}: DiffStatBadgeProps) {
  const normalizedAdditions = normalizeStat(additions);
  const normalizedDeletions = normalizeStat(deletions);
  const addedClass = monochrome ? 'text-text-500' : 'text-success';
  const deletedClass = monochrome ? 'text-text-500' : 'text-danger';

  return (
    <span
      data-diff-stat-badge
      // 基础类对齐 Codex o$（contract §2.2 逐字）：inline-flex items-center gap-1
      // leading-none tabular-nums tracking-tight
      className={`inline-flex items-center gap-1 leading-none tabular-nums tracking-tight ${className}`}
    >
      <span className={`inline-flex shrink-0 items-baseline ${addedClass}`}>
        <span aria-hidden="true">+</span>
        <DiffStatNumber value={normalizedAdditions} animated={animated} />
      </span>
      <span className={`inline-flex shrink-0 items-baseline ${deletedClass}`}>
        <span aria-hidden="true">-</span>
        <DiffStatNumber value={normalizedDeletions} animated={animated} />
      </span>
    </span>
  );
}

export const DiffStatBadge = memo(DiffStatBadgeComponent);
