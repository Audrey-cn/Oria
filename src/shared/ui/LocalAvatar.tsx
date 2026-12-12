import {
  getAvatarDisplaySrc,
  getAvatarInitials,
  normalizeLocalAvatar,
  resolveMonogramPalette,
} from '../constants/localAvatars';
import { cn } from '../utils';

interface LocalAvatarProps {
  value: unknown;
  className?: string;
  alt?: string;
  displayName?: string;
}

export function LocalAvatar({ value, className, alt, displayName }: LocalAvatarProps) {
  const config = normalizeLocalAvatar(value);
  if (config.source === 'monogram') {
    const palette = resolveMonogramPalette(config.paletteId);
    return (
      <span
        role="img"
        aria-label={alt ?? displayName ?? 'User avatar'}
        data-avatar-palette={palette.id}
        className={cn(
          'relative grid shrink-0 select-none place-items-center overflow-hidden rounded-full font-semibold antialiased',
          className ?? 'h-10 w-10'
        )}
        style={{
          backgroundImage: palette.gradient,
          color: palette.color,
          containerType: 'inline-size',
          boxShadow: 'inset 0 1px 1px rgb(255 255 255 / 22%), inset 0 -1px 2px rgb(0 0 0 / 12%)',
        }}
      >
        <span className="leading-none tracking-[-0.04em]" style={{ fontSize: '40cqw' }}>
          {getAvatarInitials(displayName, config.initials)}
        </span>
      </span>
    );
  }

  return (
    <img
      src={getAvatarDisplaySrc(config) ?? undefined}
      alt={alt ?? displayName ?? 'User avatar'}
      className={cn('shrink-0 rounded-full object-cover', className ?? 'h-10 w-10')}
      draggable={false}
    />
  );
}
