import React from 'react';
import { Loader2 } from 'lucide-react';
import { i18n } from '../i18n';

type ButtonVariant = 'primary' | 'secondary' | 'subtle' | 'ghost' | 'icon' | 'danger';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  children?: React.ReactNode;
}

const variantStyles: Record<ButtonVariant, string> = {
  primary:
    'border-[var(--oria-cta-border)] bg-[var(--oria-cta-bg)] text-[color:var(--oria-cta-fg)] shadow-control hover:bg-[var(--oria-cta-hover)]',
  secondary:
    'border-border bg-panel-elevated text-text-200 shadow-control hover:bg-control-hover hover:text-text-100',
  subtle:
    'border-border-subtle bg-control text-text-300 hover:border-border hover:bg-control-hover hover:text-text-100',
  ghost:
    'border-transparent bg-transparent text-text-400 hover:bg-control-hover hover:text-text-100',
  icon: 'border-transparent bg-transparent text-text-400 hover:bg-control-hover hover:text-text-100',
  danger:
    'border-danger/25 bg-danger/10 text-[color:var(--oria-red)] hover:border-danger/35 hover:bg-danger/15',
};

const sizeStyles = {
  sm: { height: 'h-7', width: 'w-7', text: 'px-2.5 text-xs' },
  md: { height: 'h-8', width: 'w-8', text: 'px-3 text-sm' },
  lg: { height: 'h-9', width: 'w-9', text: 'px-4 text-sm' },
};

export default function Button({
  variant = 'primary',
  size = 'md',
  disabled = false,
  loading = false,
  onClick,
  children,
  className = '',
  type = 'button',
  ...rest
}: ButtonProps) {
  const baseClasses =
    'inline-flex items-center justify-center gap-1.5 rounded-[6px] border font-medium transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
  const { height, width, text } = sizeStyles[size];
  const sizeClass = variant === 'icon' ? `${height} ${width} p-0` : `${height} ${text}`;

  // Not memoized: i18n.t() reads the live locale, which can change between renders.
  const ariaAttrs: Record<string, string | boolean> = {};
  if (loading) {
    ariaAttrs['aria-busy'] = true;
  }
  if (loading && typeof children === 'string') {
    ariaAttrs['aria-label'] = i18n.t('common.loadingLabel', { label: children });
  }

  return (
    <button
      type={type}
      disabled={disabled || loading}
      onClick={onClick}
      className={`${baseClasses} ${variantStyles[variant]} ${sizeClass} ${className}`}
      {...ariaAttrs}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : children}
    </button>
  );
}
