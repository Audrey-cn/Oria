type IconProps = { className?: string; size?: number };

const svgProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
};

export function OriaWorkbenchIcon({ className, size = 24 }: IconProps) {
  return (
    <svg {...svgProps} className={className} width={size} height={size} data-oria-icon="workbench">
      <rect x="3" y="4" width="18" height="16" rx="3.5" strokeWidth="1.65" />
      <rect
        x="5.5"
        y="6.5"
        width="4.5"
        height="11"
        rx="1.4"
        fill="currentColor"
        fillOpacity="0.28"
        stroke="none"
      />
      <path d="M10.5 4v16M13.5 9h4.5M13.5 13h4.5" strokeWidth="1.65" />
    </svg>
  );
}

export function OriaBotStudioIcon({ className, size = 24 }: IconProps) {
  return (
    <svg {...svgProps} className={className} width={size} height={size} data-oria-icon="bot-studio">
      <path
        d="M12 6.5c.55 2.8 1.7 4.45 4.5 5.5-2.8 1.05-3.95 2.7-4.5 5.5-.55-2.8-1.7-4.45-4.5-5.5 2.8-1.05 3.95-2.7 4.5-5.5Z"
        fill="currentColor"
        fillOpacity="0.88"
        stroke="none"
      />
      <path d="M19.1 9.1a8.1 8.1 0 1 1-3.2-4.2" strokeWidth="1.65" />
      <circle cx="18.7" cy="5.5" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function OriaModelsLatticeIcon({ className, size = 24 }: IconProps) {
  return (
    <svg
      {...svgProps}
      className={className}
      width={size}
      height={size}
      data-oria-icon="models-lattice"
    >
      <path d="M12 3.5 20.5 12 12 20.5 3.5 12 12 3.5Z" />
      <path d="m12 3.5 3.25 8.5L12 20.5 8.75 12 12 3.5ZM3.5 12h17" />
    </svg>
  );
}

export function OriaMemoryStarmapIcon({ className, size = 24 }: IconProps) {
  return (
    <svg
      {...svgProps}
      className={className}
      width={size}
      height={size}
      data-oria-icon="memory-starmap"
    >
      <path d="m7.4 16.6 3.3-7.2m2.9-.9 3.2 3.4" />
      <circle cx="6.5" cy="18.5" r="2" />
      <circle cx="11.5" cy="7.5" r="2" />
      <circle cx="18.2" cy="13.3" r="2" />
    </svg>
  );
}
