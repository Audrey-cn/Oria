import { forwardRef, type CSSProperties, type HTMLAttributes } from 'react';
import { cn } from '../utils';

type SurfaceTone = 'panel' | 'muted' | 'elevated' | 'floating' | 'modal' | 'inputDock';
type FadeEdge = 'top' | 'right' | 'bottom' | 'left';

interface SurfaceProps extends HTMLAttributes<HTMLDivElement> {
  tone?: SurfaceTone;
}

interface ScrollFadeProps extends HTMLAttributes<HTMLDivElement> {
  edge?: FadeEdge;
  visible?: boolean;
  size?: number | string;
  zIndexClassName?: string;
}

const surfaceToneClass: Record<SurfaceTone, string> = {
  panel: 'surface-panel',
  muted: 'surface-panel-muted',
  elevated: 'surface-panel-elevated',
  floating: 'surface-floating',
  modal: 'surface-panel-elevated',
  inputDock: 'surface-input-docked',
};

const fadeEdgeClass: Record<FadeEdge, string> = {
  top: 'inset-x-0 top-0 h-[var(--scroll-fade-size)] edge-fade-top',
  right: 'inset-y-0 right-0 w-[var(--scroll-fade-size)] edge-fade-right',
  bottom: 'inset-x-0 bottom-0 h-[var(--scroll-fade-size)] edge-fade-bottom right-2',
  left: 'inset-y-0 left-0 w-[var(--scroll-fade-size)] edge-fade-left',
};

export function surfaceClassName(tone: SurfaceTone) {
  return surfaceToneClass[tone];
}

export const Surface = forwardRef<HTMLDivElement, SurfaceProps>(function Surface(
  { tone = 'panel', className, ...rest },
  ref
) {
  return <div ref={ref} className={cn(surfaceToneClass[tone], className)} {...rest} />;
});

export function ScrollFade({
  edge = 'bottom',
  visible = true,
  size = 'var(--fade-edge-size)',
  zIndexClassName = 'z-shell-base',
  className,
  style,
  ...rest
}: ScrollFadeProps) {
  if (!visible) return null;

  const fadeStyle = {
    '--scroll-fade-size': typeof size === 'number' ? `${size}px` : size,
    ...style,
  } as CSSProperties;

  return (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none absolute transition-opacity duration-200',
        zIndexClassName,
        fadeEdgeClass[edge],
        className
      )}
      style={fadeStyle}
      {...rest}
    />
  );
}
