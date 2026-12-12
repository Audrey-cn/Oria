import type { ButtonHTMLAttributes, ReactNode } from 'react';

type IconButtonVariant = 'ghost' | 'subtle' | 'selected' | 'warning' | 'danger';
type IconButtonSize = 'sm' | 'md';

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  children: ReactNode;
}

const variantStyles: Record<IconButtonVariant, string> = {
  ghost:
    'border-transparent bg-transparent text-text-400 hover:bg-control-hover hover:text-text-100',
  subtle:
    'border-border-subtle bg-panel-elevated text-text-400 shadow-control hover:bg-control-hover hover:text-text-100',
  selected: 'border-border bg-control-active text-text-100 shadow-control',
  warning:
    'border-border-subtle bg-control/35 text-text-300 hover:bg-control-hover hover:text-text-100',
  danger: 'border-danger/30 bg-danger/10 text-danger hover:bg-danger/15',
};

const sizeStyles: Record<IconButtonSize, string> = {
  sm: 'h-8 w-8',
  md: 'h-9 w-9',
};

export function IconButton({
  label,
  variant = 'ghost',
  size = 'sm',
  className = '',
  children,
  type = 'button',
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`relative inline-flex shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/15 disabled:cursor-not-allowed disabled:opacity-50 ${variantStyles[variant]} ${sizeStyles[size]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
