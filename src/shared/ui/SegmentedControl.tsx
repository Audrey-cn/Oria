interface SegmentedControlOption {
  value: string;
  label: string;
}

type SegmentedControlSize = 'sm' | 'md';

interface SegmentedControlProps {
  id?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  options: SegmentedControlOption[];
  value: string;
  onChange: (value: string) => void;
  size?: SegmentedControlSize;
  className?: string;
}

const sizeStyles: Record<SegmentedControlSize, string> = {
  sm: 'h-8 text-xs',
  md: 'h-9 text-sm',
};

export function SegmentedControl({
  options,
  value,
  onChange,
  size = 'md',
  className = '',
  ...a11y
}: SegmentedControlProps) {
  return (
    <div
      {...a11y}
      role="radiogroup"
      className={`inline-flex items-stretch rounded-full border border-[var(--oria-border-subtle)] bg-control p-0.5 shadow-[inset_0_1px_2px_rgb(0_0_0_/_0.06)] ${sizeStyles[size]} ${className}`}
    >
      {options.map((option) => {
        const isActive = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={isActive}
            onClick={() => onChange(option.value)}
            className={`relative inline-flex items-center justify-center rounded-full px-3 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/15 ${
              isActive
                ? 'bg-[light-dark(#fff,rgb(255_255_255_/_0.11))] font-medium text-text-100 shadow-[var(--oria-card-top-sheen),0_1px_2px_rgb(0_0_0_/_0.12)]'
                : 'bg-transparent text-text-400 hover:text-text-200'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
