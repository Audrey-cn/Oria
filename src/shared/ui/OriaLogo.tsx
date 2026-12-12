import { useId, useSyncExternalStore, type SVGProps } from 'react';
import { getActiveResolvedTheme, subscribeThemeChange } from '../lib/appTheme';

/** The resolved theme also changes when system appearance changes in auto mode. */
export function usePaperEmblem() {
  return (
    useSyncExternalStore(subscribeThemeChange, getActiveResolvedTheme, () => 'dark') === 'light'
  );
}

/** Sculpted Light-Island mark, designed to remain legible at small sizes. */
export function OriaLogo(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" {...props}>
      <path d="M16 3v16H9.5L7 11.5 16 3Z" fill="currentColor" />
      <path d="M16 3v16h6.5l2.5-7.5L16 3Z" fill="currentColor" opacity="0.65" />
      <path d="M4 21h24v2H4z" fill="#d9a94e" />
      <path d="M10 25h12l-6 4-6-4Z" fill="currentColor" opacity="0.5" />
    </svg>
  );
}

/** The faceted island and horizon, drawn without the app icon's tile. */
export function OriaEmblem(props: SVGProps<SVGSVGElement>) {
  const id = useId();
  const paper = usePaperEmblem();
  return (
    <svg
      viewBox="108 121 296 272"
      data-oria-emblem={paper ? 'light' : 'dark'}
      aria-hidden="true"
      {...props}
    >
      <defs>
        <linearGradient id={`${id}-face`} x2="1" y2="1">
          <stop stopColor={paper ? '#66686b' : '#fffaf1'} />
          <stop offset="1" stopColor={paper ? '#303339' : '#d9d2c4'} />
        </linearGradient>
        <linearGradient id={`${id}-edge`} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={paper ? '#505052' : '#e6dcc8'} />
          <stop offset="1" stopColor={paper ? '#201b1b' : '#958670'} />
        </linearGradient>
        <linearGradient id={`${id}-horizon`} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={paper ? '#ffd48c' : '#fff6dc'} />
          <stop offset="1" stopColor={paper ? '#d39a52' : '#e2c18b'} />
        </linearGradient>
      </defs>
      <path
        d="M201 184Q203 178 212 173L253 150Q260 147 268 151L298 166Q306 170 309 180L340 269Q344 277 340 284L321 317Q315 327 307 331L252 358Q245 362 238 357L196 321Q190 315 186 307L172 282Q169 275 172 268Z"
        fill={`url(#${id}-edge)`}
      />
      <path
        d="M201 184Q203 178 212 173L253 150Q257 148 261 149L208 260L172 282Q169 275 172 268Z"
        fill={paper ? '#53555a' : '#f1ece3'}
      />
      <path d="M261 149L309 262L244 294L208 260Z" fill={`url(#${id}-face)`} />
      <path
        d="M261 149Q265 149 268 151L298 166Q306 170 309 180L340 269L309 262Z"
        fill={paper ? '#292b31' : '#c3b9a7'}
      />
      <path
        d="M172 282L208 260L244 294L241 358Q239 358 238 357L196 321Q190 315 186 307Z"
        fill={paper ? '#3b3837' : '#ded0b8'}
      />
      <path
        d="M309 262L340 269Q344 277 340 284L321 317Q315 327 307 331L252 358Q246 361 241 358L244 294Z"
        fill={`url(#${id}-edge)`}
      />
      <path
        d="M202 184Q204 179 212 174L253 151Q257 149 261 150L210 258"
        fill="none"
        stroke={paper ? '#b5afb0' : '#fffdf7'}
        strokeOpacity={paper ? 0.39 : 0.85}
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path d="M132 310H380L389 314V322L382 325H130L123 322V314Z" fill={`url(#${id}-horizon)`} />
    </svg>
  );
}
