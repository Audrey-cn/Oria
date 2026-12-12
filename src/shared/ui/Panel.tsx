import type { HTMLAttributes, ReactNode } from 'react';
import { surfaceClassName } from './Surface';

type PanelTone = 'default' | 'elevated' | 'subtle';

interface PanelProps extends HTMLAttributes<HTMLDivElement> {
  tone?: PanelTone;
  children: ReactNode;
}

const toneStyles: Record<PanelTone, string> = {
  default: `border-border ${surfaceClassName('panel')}`,
  elevated: `border-border ${surfaceClassName('elevated')} shadow-popover`,
  subtle: `border-border-subtle ${surfaceClassName('muted')}`,
};

export function Panel({ tone = 'default', className = '', children, ...rest }: PanelProps) {
  return (
    <div className={`rounded-lg border ${toneStyles[tone]} ${className}`} {...rest}>
      {children}
    </div>
  );
}
