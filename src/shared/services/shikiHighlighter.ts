import type {
  HighlighterCore,
  LanguageRegistration,
  ThemeRegistration,
  ThemeRegistrationAny,
} from 'shiki';

const THEME_LIGHT = 'oria-studio-stone';
const THEME_DARK = 'oria-obsidian';
const THEME_WORKBENCH = 'workbench';

// Match the fallback token colors in index.css.
function calmTheme(
  name: string,
  type: 'light' | 'dark',
  palette: {
    foreground: string;
    comment: string;
    keyword: string;
    string: string;
    number: string;
  }
): ThemeRegistrationAny {
  return {
    name,
    type,
    colors: { 'editor.foreground': palette.foreground, 'editor.background': '#00000000' },
    tokenColors: [
      {
        scope: ['comment', 'punctuation.definition.comment'],
        settings: { foreground: palette.comment },
      },
      {
        scope: ['keyword', 'storage', 'entity.name.tag'],
        settings: { foreground: palette.keyword },
      },
      { scope: ['string', 'markup.inserted'], settings: { foreground: palette.string } },
      {
        scope: ['constant.numeric', 'constant.language', 'constant.character', 'markup.deleted'],
        settings: { foreground: palette.number },
      },
      {
        scope: ['entity.name.function', 'entity.name.type', 'support.type', 'support.function'],
        settings: { foreground: palette.keyword },
      },
    ],
  };
}

// The grammar supplies syntax, while the app's semantic tokens supply every color.
// No light/dark theme snapshots are embedded in the Workbench reader.
const workbenchTheme: ThemeRegistration = {
  name: THEME_WORKBENCH,
  colors: {
    'editor.foreground': 'var(--oria-text-primary)',
    'editor.background': 'var(--oria-surface-canvas)',
    ...Object.fromEntries(
      Object.entries({
        Black: 'var(--oria-text-muted)',
        Red: 'var(--oria-text-error-bot)',
        Green: 'var(--oria-accent-emerald)',
        Yellow: 'var(--oria-status-warning)',
        Blue: 'var(--oria-accent-cyan)',
        Magenta: 'var(--oria-accent-teal-soft)',
        Cyan: 'var(--oria-accent-teal)',
        White: 'var(--oria-text-primary)',
      }).flatMap(([name, color]) => [
        [`terminal.ansi${name}`, color],
        [`terminal.ansiBright${name}`, color],
      ])
    ),
  },
  tokenColors: [
    {
      scope: ['comment', 'punctuation.definition.comment'],
      settings: { foreground: 'var(--oria-text-muted)', fontStyle: 'italic' },
    },
    {
      scope: ['keyword', 'storage', 'entity.name.tag'],
      settings: { foreground: 'var(--oria-accent-teal)' },
    },
    {
      scope: ['string', 'markup.inline', 'markup.fenced_code'],
      settings: { foreground: 'var(--oria-accent-emerald)' },
    },
    {
      scope: ['constant.numeric', 'constant.language', 'support.constant'],
      settings: { foreground: 'var(--oria-status-warning)' },
    },
    {
      scope: [
        'entity.name.function',
        'support.function',
        'entity.name.type',
        'markup.heading',
        'meta.object-literal.key',
        'support.type.property-name',
      ],
      settings: { foreground: 'var(--oria-accent-cyan)' },
    },
    {
      scope: ['invalid', 'markup.deleted'],
      settings: { foreground: 'var(--oria-text-error-bot)' },
    },
    { scope: 'markup.inserted', settings: { foreground: 'var(--oria-accent-emerald)' } },
  ],
};

const themes = [
  calmTheme(THEME_LIGHT, 'light', {
    foreground: '#343a42',
    comment: '#65717d',
    keyword: '#455d79',
    string: '#476652',
    number: '#795b3e',
  }),
  calmTheme(THEME_DARK, 'dark', {
    foreground: '#ccd2db',
    comment: '#929eaa',
    keyword: '#b3c5df',
    string: '#a9c4ae',
    number: '#d5bfa4',
  }),
  workbenchTheme,
];

// Keep grammar imports independent of the core and of each other.
const languageLoaders = {
  typescript: () => import('shiki/dist/langs/typescript.mjs').then((m) => m.default),
  javascript: () => import('shiki/dist/langs/javascript.mjs').then((m) => m.default),
  tsx: () => import('shiki/dist/langs/tsx.mjs').then((m) => m.default),
  jsx: () => import('shiki/dist/langs/jsx.mjs').then((m) => m.default),
  python: () => import('shiki/dist/langs/python.mjs').then((m) => m.default),
  rust: () => import('shiki/dist/langs/rust.mjs').then((m) => m.default),
  go: () => import('shiki/dist/langs/go.mjs').then((m) => m.default),
  bash: () => import('shiki/dist/langs/bash.mjs').then((m) => m.default),
  json: () => import('shiki/dist/langs/json.mjs').then((m) => m.default),
  jsonc: () => import('shiki/dist/langs/jsonc.mjs').then((m) => m.default),
  yaml: () => import('shiki/dist/langs/yaml.mjs').then((m) => m.default),
  markdown: () => import('shiki/dist/langs/markdown.mjs').then((m) => m.default),
  css: () => import('shiki/dist/langs/css.mjs').then((m) => m.default),
  html: () => import('shiki/dist/langs/html.mjs').then((m) => m.default),
  sql: () => import('shiki/dist/langs/sql.mjs').then((m) => m.default),
  diff: () => import('shiki/dist/langs/diff.mjs').then((m) => m.default),
  java: () => import('shiki/dist/langs/java.mjs').then((m) => m.default),
  c: () => import('shiki/dist/langs/c.mjs').then((m) => m.default),
  swift: () => import('shiki/dist/langs/swift.mjs').then((m) => m.default),
  kotlin: () => import('shiki/dist/langs/kotlin.mjs').then((m) => m.default),
  xml: () => import('shiki/dist/langs/xml.mjs').then((m) => m.default),
  toml: () => import('shiki/dist/langs/toml.mjs').then((m) => m.default),
} satisfies Record<string, () => Promise<LanguageRegistration[]>>;

type ShikiLanguage = keyof typeof languageLoaders;

const aliases: Partial<Record<string, ShikiLanguage>> = {
  js: 'javascript',
  ts: 'typescript',
  py: 'python',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  md: 'markdown',
  cpp: 'c',
  cc: 'c',
  cxx: 'c',
  hpp: 'c',
  h: 'c',
};

let highlighterInstance: HighlighterCore | undefined;
let highlighterPromise: Promise<HighlighterCore> | undefined;
const languageLoadPromises = new Map<ShikiLanguage, Promise<HighlighterCore>>();

function getHighlighter(): Promise<HighlighterCore> {
  highlighterPromise ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')])
    .then(([core, engine]) =>
      core.createHighlighterCore({ engine: engine.createJavaScriptRegexEngine(), themes })
    )
    .then((highlighter) => {
      highlighterInstance = highlighter;
      return highlighter;
    })
    .catch((error: unknown) => {
      highlighterPromise = undefined;
      throw error;
    });
  return highlighterPromise;
}

function isSupportedLanguage(language: string): language is ShikiLanguage {
  return Object.hasOwn(languageLoaders, language);
}

function loadLanguage(lang: ShikiLanguage): Promise<HighlighterCore> {
  if (highlighterInstance?.getLoadedLanguages().includes(lang)) {
    return Promise.resolve(highlighterInstance);
  }

  let pending = languageLoadPromises.get(lang);
  if (!pending) {
    pending = Promise.all([getHighlighter(), languageLoaders[lang]()])
      .then(async ([highlighter, grammar]) => {
        await highlighter.loadLanguage(grammar);
        return highlighter;
      })
      .finally(() => languageLoadPromises.delete(lang));
    languageLoadPromises.set(lang, pending);
  }
  return pending;
}

async function tokenize(code: string, language: string, theme: string) {
  if (!code) return null;
  const lang = aliases[language] ?? language;
  try {
    if (lang !== 'ansi' && !isSupportedLanguage(lang)) return null;
    const highlighter = await (lang === 'ansi' ? getHighlighter() : loadLanguage(lang));
    return highlighter.codeToTokensBase(code, { lang, theme });
  } catch {
    return null;
  }
}

export async function shikiHighlight(
  code: string,
  language: string,
  isDark: boolean
): Promise<string | null> {
  try {
    const lang = aliases[language] ?? language;
    if (!isSupportedLanguage(lang)) return null;
    const highlighter = await loadLanguage(lang);
    const theme = isDark ? THEME_DARK : THEME_LIGHT;

    return highlighter.codeToHtml(code, {
      lang,
      theme,
    });
  } catch {
    return null;
  }
}

export interface HighlightToken {
  content: string;
  color?: string;
}

/**
 * Tokenize source text line-by-line for custom renderers (e.g. diff views
 * that need to keep their own gutter/background). Returns one token array per
 * input line, or null when highlighting is unavailable for the language.
 */
export async function shikiTokenizeLines(
  code: string,
  language: string,
  isDark: boolean
): Promise<HighlightToken[][] | null> {
  const lines = await tokenize(code, language, isDark ? THEME_DARK : THEME_LIGHT);
  return lines?.map((line) => line.map(({ content, color }) => ({ content, color }))) ?? null;
}

export function shikiTokenizeWorkbenchLines(code: string, language: string) {
  return tokenize(code, language, THEME_WORKBENCH);
}

export function isShikiReady(): boolean {
  return highlighterInstance !== undefined;
}

export function preloadShiki(): void {
  void getHighlighter().catch(() => undefined);
}
