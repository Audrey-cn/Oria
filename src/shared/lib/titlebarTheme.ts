export type ResolvedThemeMode = 'dark' | 'light' | 'auto';

function rgbToHex(channels: number[]): string {
  return `#${channels.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

function parseChannel(value: string): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Convert an `h s% l%` / `h, s%, l%` triplet (alpha allowed) to #rrggbb. */
export function hslTripletToHex(hsl: string): string | null {
  const normalized = hsl.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  const match = /^([\d.]+)\s+([\d.]+)%\s+([\d.]+)%(?:\s*\/\s*[\d.]+)?$/.exec(normalized);
  if (!match) return null;

  const h = (parseChannel(match[1]) ?? 0) % 360;
  const s = (parseChannel(match[2]) ?? 0) / 100;
  const l = (parseChannel(match[3]) ?? 0) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let rgb: [number, number, number];

  if (h < 60) rgb = [c, x, 0];
  else if (h < 120) rgb = [x, c, 0];
  else if (h < 180) rgb = [0, c, x];
  else if (h < 240) rgb = [0, x, c];
  else if (h < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];

  const hex = rgbToHex(rgb.map((channel) => (channel + m) * 255));
  return hex.length === 7 ? hex : null;
}

/** Resolve a complete CSS color or an HSL token to a color usable outside the DOM. */
export function resolveThemeColor(
  customProperty: string,
  scheme: 'dark' | 'light',
  preserveAlpha = false
): string | null {
  if (typeof document === 'undefined') return null;
  const root = document.documentElement;
  const value = getComputedStyle(root).getPropertyValue(customProperty).trim();
  if (!value) return null;

  const triplet = hslTripletToHex(value);
  if (triplet && (!preserveAlpha || !value.includes('/'))) return triplet;

  const probe = document.createElement('span');
  probe.style.display = 'none';
  probe.style.colorScheme = scheme;
  probe.style.backgroundColor = triplet || /^from\s/i.test(value) ? `hsl(${value})` : value;
  if (!probe.style.backgroundColor) return null;

  root.append(probe);
  let computed: string;
  try {
    computed = getComputedStyle(probe).backgroundColor;
  } finally {
    probe.remove();
  }
  if (!computed) return null;

  const rgb = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(computed);
  if (rgb) {
    return preserveAlpha && rgb[4] !== undefined && Number(rgb[4]) < 1
      ? computed
      : rgbToHex(rgb.slice(1, 4).map(Number));
  }

  // Computed modern colors can still be serialized as oklch() or color().
  // Reading an sRGB canvas pixel converts them to channels xterm and main accept.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = computed;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data;
  return preserveAlpha && alpha < 255
    ? `rgba(${r}, ${g}, ${b}, ${alpha / 255})`
    : rgbToHex([r, g, b]);
}

function resolveMode(mode: ResolvedThemeMode): 'dark' | 'light' {
  if (mode !== 'auto') return mode;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function syncTitleBarTheme(mode: ResolvedThemeMode): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const bridge = window.electronAPI?.setTitleBarTheme;
  if (!bridge) return;

  const resolved = resolveMode(mode);
  const background =
    resolveThemeColor('--app-bg', resolved) ?? (resolved === 'dark' ? '#111111' : '#f7f7f7');
  const foreground =
    resolveThemeColor('--t9', resolved) ?? (resolved === 'dark' ? '#f7f7f7' : '#242424');

  bridge({ background, foreground });
}
