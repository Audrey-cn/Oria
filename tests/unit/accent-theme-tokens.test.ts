import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';

const REPO_ROOT = resolveRepoRoot(import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

function block(css: string, selector: string): string {
  return css.slice(css.indexOf(selector)).split('}')[0];
}

describe('monochrome default palette', () => {
  const tokens = readSource('src/styles/obsidian-tokens.css');

  it.each([
    [
      "[data-mode='dark']",
      '--oria-accent: #d6dce6;',
      '--oria-accent-fg: #0b0d10;',
      '--oria-accent-hover: #e4e4e7;',
      '--oria-accent-secondary: #7fb3ff;',
    ],
    [
      "[data-mode='auto']",
      '--oria-accent: #d6dce6;',
      '--oria-accent-fg: #0b0d10;',
      '--oria-accent-hover: #e4e4e7;',
      '--oria-accent-secondary: #7fb3ff;',
    ],
    [
      "[data-mode='light']",
      '--oria-accent: #242b35;',
      '--oria-accent-fg: #f2f5f7;',
      '--oria-accent-hover: #343c47;',
      '--oria-accent-secondary: #2563eb;',
    ],
  ])('%s defines the monochrome accent trio + link secondary', (selector, ...literals) => {
    const scoped = block(tokens, `:root${selector}`);
    for (const literal of literals) expect(scoped, literal).toContain(literal);
  });

  it('active-item highlights are neutral silver, not teal', () => {
    expect(tokens).not.toContain('rgba(48, 136, 125');
    expect(tokens).not.toContain('rgba(13, 148, 136, 0.12)');
    expect(block(tokens, ":root[data-mode='dark']")).toContain(
      '--oria-active-item-border: rgba(244, 244, 245, 0.22);'
    );
  });

  it('semantic status colors use the shared light and dark palettes', () => {
    expect(tokens).toContain('--oria-status-warning: #803908;');
    expect(tokens).toContain('--oria-status-warning: #d69e2e;');
    const css = readSource('src/index.css');
    expect(tokens).toContain('--oria-status-success: #065839;');
    expect(css.match(/--success-color: var\(--oria-status-success\);/g)).toHaveLength(3);
    expect(tokens).toContain('--oria-status-success: #34d399;');
    expect(tokens).toContain('--oria-status-danger: #ba2623;');
    expect(css.match(/--danger-color: var\(--oria-status-danger\);/g)).toHaveLength(3);
  });
});

describe('HSL accent system derives from the picker token', () => {
  const css = readSource('src/index.css');

  it('all three mode blocks derive --accent/--accent-hover/--accent-fg', () => {
    expect(css.split('--accent: from var(--oria-accent) h s l;').length - 1).toBe(3);
    expect(css.split('--accent-hover: from var(--oria-accent-hover) h s l;').length - 1).toBe(3);
    expect(css.split('--accent-fg: from var(--oria-accent-fg) h s l;').length - 1).toBe(3);
  });

  it('shares a neutral focus outline while form controls use the accent', () => {
    expect(css).toContain('--tw-ring-color: var(--oria-focus-outline);');
    expect(css).toContain('accent-color: var(--oria-accent);');
    expect(css).toContain('outline: 1.5px solid var(--oria-focus-outline);');
  });
});

describe('Appearance presets', () => {
  const tokens = readSource('src/styles/obsidian-tokens.css');

  it('disables both aurora surfaces in every theme', () => {
    for (const surface of ['workbench', 'bot']) {
      const values = [...tokens.matchAll(new RegExp(`--oria-aurora-${surface}: ([^;]+);`, 'g'))];
      expect(values.map(([, value]) => value)).toEqual(['none', 'none', 'none']);
    }
  });

  it.each([
    ['graphite', '#525966', '#9ea4b0'],
    ['ocean', '#456180', '#7b9ec9'],
    ['teal', '#45665c', '#7aa397'],
    ['amber', '#7e525f', '#c8919f'],
    ['violet', '#635678', '#9f93bd'],
  ])('applies the same light and dark %s palette to the root and swatch', (preset, light, dark) => {
    const scoped = block(tokens, `:root[data-accent-preset='${preset}']`);
    expect(scoped).toContain(`[data-accent-option='${preset}']`);
    expect(scoped).toContain(`--oria-accent: light-dark(${light}, ${dark});`);
    expect(scoped).toContain('--oria-accent-hover: light-dark(');
  });

  it('applies soft contrast to both direct and mapped prose tokens', () => {
    const soft = block(tokens, ":root[data-text-contrast='soft']");
    const css = readSource('src/index.css');
    const toneNames = ['faint', 'muted', 'secondary', 'body-tone', 'primary'];
    for (const [i, tone] of toneNames.entries()) {
      expect(soft).toContain(`--oria-text-${tone}: color-mix(`);
      expect(css).toContain(`--t${i + 5}: from var(--oria-text-${tone}) h s l;`);
    }
  });
});

describe('signature brand palettes', () => {
  const tokens = readSource('src/styles/obsidian-tokens.css');

  it.each([
    {
      theme: 'obsidian',
      colors: {
        canvas: '#f5f6f7, #0e1013',
        sidebar: '#eceef1, #13161a',
        card: '#fafbfb, #181b20',
        elevated: '#ffffff, #1f232a',
        'text-primary': '#1a1d24, #e1e5ec',
        'text-secondary': '#4a515e, #aeb5c2',
        accent: '#525c6c, #a4b0c2',
      },
    },
    {
      theme: 'lunar',
      colors: {
        canvas: '#f6f4f0, #131211',
        sidebar: '#eeeae3, #191816',
        card: '#fbfaf7, #1f1e1b',
        elevated: '#ffffff, #272522',
        'text-primary': '#24201b, #e5dfd7',
        'text-secondary': '#514a41, #bdb5aa',
        accent: '#9c6b43, #ddb089',
      },
    },
    {
      theme: 'atelier',
      colors: {
        canvas: '#f3f6fa, #0d1117',
        sidebar: '#e9eef5, #111722',
        card: '#f9fbfd, #151c28',
        elevated: '#ffffff, #1b2434',
        'text-primary': '#162032, #dce6f4',
        'text-secondary': '#415168, #aebcd0',
        accent: '#3569b8, #82aef5',
      },
    },
  ])(
    'shares the $theme light and dark colors between the app and its preview',
    ({ theme, colors }) => {
      const palette = block(tokens, `html[data-brand-theme='${theme}']`);
      expect(palette).toContain(`[data-brand-theme-preview='${theme}']`);
      for (const [role, pair] of Object.entries(colors)) {
        expect(palette).toContain(`--oria-brand-${role}: light-dark(${pair});`);
      }
    }
  );
});

describe('Wave 2 shell styling', () => {
  const tokens = readSource('src/styles/obsidian-tokens.css');
  const css = readSource('src/index.css');

  it('maps active palette surfaces and prose to the shared shell tokens', () => {
    const light = block(tokens, ":root[data-mode='light']");
    expect(light).toContain('--oria-border-hairline: rgba(15, 23, 42, 0.08);');
    expect(tokens).toContain('--oria-surface-canvas: var(--oria-brand-canvas);');
    expect(tokens).toContain('--oria-surface-sidebar: var(--oria-brand-sidebar);');
    expect(tokens).toContain('--oria-surface-card: var(--oria-brand-card);');
    expect(tokens).toContain('--oria-surface-composer: var(--oria-surface-elevated);');
    expect(tokens).toContain('--oria-text-primary: var(--oria-brand-text-primary);');
    expect(tokens).toContain('--oria-text-secondary: var(--oria-brand-text-secondary);');
    expect(tokens).toMatch(
      /--oria-composer-halo:\s*var\(--oria-card-top-sheen\), 0 2px 8px light-dark/
    );
    expect(css).toContain('box-shadow: var(--oria-composer-halo);');
    expect(css).toContain('border-color: var(--oria-composer-border-focus);');
  });

  it('zeros transitions across the whole resizing shell, including pseudo-elements', () => {
    const rule = block(css, "[data-shell-resizing='true'] *");
    expect(rule).toContain("[data-shell-resizing='true'] *,");
    expect(rule).toContain("[data-shell-resizing='true'] *::before,");
    expect(rule).toContain("[data-shell-resizing='true'] *::after {");
    expect(rule).toContain('transition-duration: 0ms !important;');
  });
});
