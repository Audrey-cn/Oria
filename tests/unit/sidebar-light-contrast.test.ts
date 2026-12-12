import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { describe, expect, it } from 'vitest';

type Rgba = readonly [number, number, number, number];
type BackgroundToken = 'panel-bg' | 'control-bg' | 'control-bg-hover' | 'control-bg-active';

type Declarations = Record<string, string>;
type Mode = 'light' | 'dark' | 'auto';

function readRules(path: string) {
  const rules = new Map<string, Declarations>();
  parse(readFileSync(new URL(path, import.meta.url), 'utf8')).walkRules((rule) => {
    for (const selector of rule.selectors) {
      const declarations = rules.get(selector) ?? {};
      rule.walkDecls(({ prop, value }) => {
        declarations[prop] = value;
      });
      rules.set(selector, declarations);
    }
  });
  return (selector: string): Declarations => {
    const rule = rules.get(selector);
    if (!rule) throw new Error(`Missing selector ${selector} in ${path}`);
    return rule;
  };
}

const obsidian = readRules('../../src/styles/obsidian-tokens.css');
const index = readRules('../../src/index.css');
const rail = readRules('../../src/modules/bot-shell/components/bot-sidebar-rail.css');
const turnProcess = readRules('../../src/modules/bot-shell/components/bot-turn-process.css');
const accents = ['graphite', 'ocean', 'teal', 'amber', 'violet'] as const;

function theme(mode: Mode, accent: (typeof accents)[number] = 'graphite'): Declarations {
  const modeSelector = `[data-mode='${mode}']`;
  const preset = accent === 'graphite' ? {} : obsidian(`:root[data-accent-preset='${accent}']`);
  const tokens = {
    ...index(':root'),
    ...index(modeSelector),
    ...obsidian(':root'),
    ...obsidian("html[data-brand-theme='obsidian']"),
    ...obsidian(`:root${modeSelector}`),
    ...preset,
  };
  return Object.fromEntries(
    Object.entries(tokens).map(([key, value]) => {
      const schemes = /^light-dark\((#[\da-f]+), (#[\da-f]+)\)$/i.exec(value);
      return [key, schemes ? schemes[mode === 'light' ? 1 : 2] : value];
    })
  );
}

function resolveValue(
  value: string,
  tokens: Declarations,
  visiting: string[] = [],
  mode: Mode = 'light'
): string {
  // A component fallback must never hide a missing theme token.
  const selected = value.trim().replace(/^light-dark\(([\s\S]+)\)$/u, (_all, choices: string) => {
    let depth = 0;
    const split = [...choices].findIndex((char) => {
      if (char === '(') depth += 1;
      if (char === ')') depth -= 1;
      return char === ',' && depth === 0;
    });
    return (mode === 'light' ? choices.slice(0, split) : choices.slice(split + 1)).trim();
  });
  return selected
    .replace(/^var\((--[\w-]+),.*\)$/u, 'var($1)')
    .replace(/var\((--[\w-]+)\)/gu, (_reference, name: string) => {
      if (visiting.includes(name)) throw new Error(`Cyclic CSS variable ${name}`);
      if (!(name in tokens)) throw new Error(`Missing CSS variable ${name}`);
      return resolveValue(tokens[name], tokens, [...visiting, name], mode);
    });
}

function color(value: string): Rgba {
  const mix =
    /^color-mix\(\s*in srgb,\s*(#[\da-f]+)\s+(\d+)%\s*,\s*(transparent|#[\da-f]+)\s*\)$/u.exec(
      value
    );
  if (mix) {
    const first = color(mix[1]);
    const second: Rgba = mix[3] === 'transparent' ? [0, 0, 0, 0] : color(mix[3]);
    const weight = Number(mix[2]) / 100;
    const alpha = first[3] * weight + second[3] * (1 - weight);
    return [0, 1, 2]
      .map((i) =>
        alpha ? (first[i] * first[3] * weight + second[i] * second[3] * (1 - weight)) / alpha : 0
      )
      .concat(alpha) as unknown as Rgba;
  }
  // CSSOM normalizes absolute hex and functional colors, including comma/space RGB.
  // Keep raw HSL channels at full precision for the layered sidebar controls.
  if (/^(?:#|rgba?\(|hsla?\((?!from ))/u.test(value)) {
    const style = document.createElement('span').style;
    style.color = value;
    const match = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/u.exec(style.color);
    if (!match) throw new Error(`Unsupported CSS color: ${value}`);
    return [
      Number(match[1]) / 255,
      Number(match[2]) / 255,
      Number(match[3]) / 255,
      Number(match[4] ?? 1),
    ];
  }
  const hsl = value.replace(/^hsl\((.*)\)$/u, '$1');
  const [channels, alphaText] = hsl.split('/').map((part) => part.trim());
  const relative = /^from\s+([\s\S]+)\s+h\s+s\s+l$/u.exec(channels);
  if (relative) {
    const [r, g, b, a] = color(relative[1]);
    return [r, g, b, alphaText === undefined ? a : Number(alphaText)];
  }
  const alpha = Number(alphaText ?? 1);
  const match = channels.match(/^([\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/u);
  if (!match) throw new Error(`Unsupported HSL token: ${value}`);
  const hue = Number(match[1]) / 360;
  const saturation = Number(match[2]) / 100;
  const lightness = Number(match[3]) / 100;
  const channel = (offset: number) => {
    const point = (hue + offset + 1) % 1;
    const amplitude = saturation * Math.min(lightness, 1 - lightness);
    return lightness - amplitude * Math.max(-1, Math.min(point * 12 - 3, 9 - point * 12, 1));
  };
  return [channel(0), channel(2 / 3), channel(1 / 3), alpha];
}

function tokenColor(tokens: Declarations, name: string): Rgba {
  return color(resolveValue(`var(--${name})`, tokens));
}

function composite(foreground: Rgba, background: Rgba): Rgba {
  const alpha = foreground[3] + background[3] * (1 - foreground[3]);
  return [
    (foreground[0] * foreground[3] + background[0] * background[3] * (1 - foreground[3])) / alpha,
    (foreground[1] * foreground[3] + background[1] * background[3] * (1 - foreground[3])) / alpha,
    (foreground[2] * foreground[3] + background[2] * background[3] * (1 - foreground[3])) / alpha,
    alpha,
  ];
}

function luminance(color: Rgba): number {
  const linear = color
    .slice(0, 3)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(foreground: Rgba, background: Rgba): number {
  if (background[3] !== 1) throw new Error('Contrast requires an opaque backing');
  const foregroundLuminance = luminance(composite(foreground, background));
  const backgroundLuminance = luminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('light sidebar semantic text contrast', () => {
  const backgrounds: ReadonlyArray<readonly [string, readonly BackgroundToken[]]> = [
    ['panel', ['panel-bg']],
    ['control', ['panel-bg', 'control-bg']],
    ['hovered row', ['panel-bg', 'control-bg-hover']],
    ['active row', ['panel-bg', 'control-bg-active']],
    ['control badge on hovered row', ['panel-bg', 'control-bg-hover', 'control-bg']],
    ['control badge on active row', ['panel-bg', 'control-bg-active', 'control-bg']],
    ['hovered control on hovered row', ['panel-bg', 'control-bg-hover', 'control-bg-hover']],
    ['hovered control on active row', ['panel-bg', 'control-bg-active', 'control-bg-hover']],
  ];

  it.each(
    (['t9', 't8', 'success', 'warning'] as const).flatMap((token) =>
      backgrounds.map(([name, layers]) => [token, name, layers] as const)
    )
  )('--%s meets WCAG AA normal-text contrast on %s', (token, _name, backgroundTokens) => {
    const tokens = theme('light');
    const [panelToken, ...overlayTokens] = backgroundTokens;
    const background = overlayTokens.reduce(
      (painted, overlayToken) => composite(tokenColor(tokens, overlayToken), painted),
      tokenColor(tokens, panelToken)
    );
    const ratio = contrast(tokenColor(tokens, token), background);

    expect(
      ratio,
      `--${token} on ${backgroundTokens.map((name) => `--${name}`).join(' → ')} contrast was ${ratio.toFixed(3)}:1`
    ).toBeGreaterThanOrEqual(4.5);
  });
});

// In the dark media query, data-mode='auto' uses its own copies of the dark tokens.
describe.each(['light', 'dark', 'auto'] as const)('%s theme', (mode) => {
  const tokens = theme(mode);
  const canvas = tokenColor(tokens, 'oria-surface-canvas');
  const sidebar = tokenColor(tokens, 'oria-surface-sidebar');
  const card = tokenColor(tokens, 'oria-surface-card');
  const macSidebar = color(
    resolveValue('var(--oria-surface-sidebar)', { ...tokens, ...obsidian('html.is-mac') }, [], mode)
  );
  // Model the native material over the app canvas. Arbitrary desktop backdrops
  // require a native visual check and cannot be represented by jsdom's CSS tokens.
  const surfaces = {
    sidebar,
    canvas,
    'card on canvas': composite(card, canvas),
    'card on sidebar': composite(card, sidebar),
    'macOS sidebar': composite(macSidebar, canvas),
  };

  function checkPill(rule: Declarations, palette: Declarations) {
    const foreground = color(resolveValue(rule.color, palette, [], mode));
    const tint = color(resolveValue(rule.background, palette, [], mode));
    for (const [name, surface] of Object.entries(surfaces)) {
      const ratio = contrast(foreground, composite(tint, surface));
      expect(ratio, `${rule.color} on ${name}: ${ratio.toFixed(3)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  }

  describe('routine and turn-process pills', () => {
    it.each(['active', 'paused', 'error'])('%s routine state meets AA', (state) => {
      checkPill(rail(`[data-routine-state='${state}']`), tokens);
    });

    it.each(accents)('running routine state meets AA with %s accent', (accent) => {
      checkPill(rail("[data-routine-state='running']"), theme(mode, accent));
    });

    it('turn-process error meets AA on its own tint', () => {
      checkPill(turnProcess('.bot-turn-process-error-pill'), tokens);
    });

    it('turn-process error text meets AA directly on each surface', () => {
      const toggle = turnProcess(
        ".bot-turn-process[data-bot-turn-process-state='error'] .bot-turn-process-toggle"
      );
      const foreground = color(resolveValue(toggle.color, tokens, [], mode));
      for (const [name, surface] of Object.entries(surfaces)) {
        expect(contrast(foreground, surface), name).toBeGreaterThanOrEqual(4.5);
      }
    });
  });

  describe('accent buttons', () => {
    it.each(accents)('%s meets AA for both token families', (accent) => {
      const palette = theme(mode, accent);
      for (const token of ['oria-accent', 'accent']) {
        const ratio = contrast(tokenColor(palette, `${token}-fg`), tokenColor(palette, token));
        expect(ratio, `--${token}-fg on --${token}: ${ratio.toFixed(3)}:1`).toBeGreaterThanOrEqual(
          4.5
        );
      }
    });
  });
});
