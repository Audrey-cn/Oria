import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../utils';
import { useAppStore } from '../../stores/useAppStore';
import { useTheme } from '../hooks/useTheme';
import type { Locale } from '../i18n';
import { resolveLocale } from '../i18n';
import { shikiHighlight } from '../services/shikiHighlighter';

export interface FencedCodeBlockProps {
  code: string;
  language?: string;
  uiLanguage: Locale;
  actions?: ReactNode;
}

const copy = {
  zh: {
    // R1：copyButton.copied（zh-CN-BQr_ouOR.js 逐字）
    copied: '已复制',
    copyFailed: '复制失败，请重试。',
    // R1：copyButton.copyCode（zh-CN-BQr_ouOR.js 逐字）
    copyCode: '复制代码',
    wrap: '换行',
    // R1：chatgpt.codeBlocks.language.fallback（zh-CN-BQr_ouOR.js 逐字）
    languageFallback: '代码',
  },
  en: {
    // R1：同上（en defaultMessage 逐字："Copied"）
    copied: 'Copied',
    copyFailed: 'Could not copy code. Try again.',
    // R1：同上（"Copy code"）
    copyCode: 'Copy code',
    wrap: 'Wrap',
    // R1：同键 defaultMessage
    languageFallback: 'Code',
  },
} satisfies Record<Locale, Record<string, string>>;

interface HighlightResult {
  value: string;
  language?: string;
  source: 'shiki' | 'fallback';
  /** Resolved scheme the shiki tokens were rendered for. */
  theme?: 'dark' | 'light';
}

function normalizeLanguage(lang: string): string {
  const map: Record<string, string> = {
    js: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    jsx: 'javascript',
    py: 'python',
    sh: 'bash',
    shell: 'bash',
    zsh: 'bash',
    yml: 'yaml',
    markdown: 'markdown',
    md: 'markdown',
    html: 'xml',
    css: 'css',
    json: 'json',
    sql: 'sql',
    go: 'go',
    rust: 'rust',
    java: 'java',
    c: 'c',
    cpp: 'cpp',
    rb: 'ruby',
    php: 'php',
    swift: 'swift',
    kotlin: 'kotlin',
    scala: 'scala',
    toml: 'ini',
    ini: 'ini',
    diff: 'diff',
    plaintext: 'plaintext',
    text: 'plaintext',
  };
  return map[lang] ?? lang;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function simpleHighlight(code: string, language: string): string {
  const lang = normalizeLanguage(language);
  const patterns: string[] = [];

  if (
    [
      'javascript',
      'typescript',
      'go',
      'rust',
      'java',
      'c',
      'cpp',
      'swift',
      'kotlin',
      'scala',
    ].includes(lang)
  ) {
    patterns.push(String.raw`(?<comment>//[^\n]*|/\*[\s\S]*?\*/)`);
  } else if (['python', 'ruby', 'bash', 'yaml', 'ini'].includes(lang)) {
    patterns.push(String.raw`(?<comment>#[^\n]*)`);
  } else if (['html', 'xml', 'css'].includes(lang)) {
    patterns.push(String.raw`(?<comment><!--[\s\S]*?-->)`);
  }
  patterns.push(/(?<string>(?<quote>["'`])(?:\\.|(?!\k<quote>)[^\\\r\n])*\k<quote>)/.source);

  const jsKeywords = [
    'import',
    'export',
    'from',
    'const',
    'let',
    'var',
    'function',
    'return',
    'if',
    'else',
    'for',
    'while',
    'do',
    'switch',
    'case',
    'break',
    'continue',
    'new',
    'this',
    'class',
    'extends',
    'async',
    'await',
    'try',
    'catch',
    'throw',
    'typeof',
    'instanceof',
    'void',
    'delete',
    'in',
    'of',
    'default',
    'yield',
    'true',
    'false',
    'null',
    'undefined',
    'interface',
    'type',
    'enum',
    'implements',
  ];
  const pyKeywords = [
    'def',
    'class',
    'import',
    'from',
    'return',
    'if',
    'elif',
    'else',
    'for',
    'while',
    'try',
    'except',
    'finally',
    'with',
    'as',
    'pass',
    'break',
    'continue',
    'True',
    'False',
    'None',
    'and',
    'or',
    'not',
    'in',
    'is',
    'lambda',
    'yield',
    'raise',
    'async',
    'await',
    'self',
  ];

  let keywords: string[] = [];
  if (['javascript', 'typescript', 'go', 'rust', 'java', 'swift'].includes(lang))
    keywords = jsKeywords;
  if (['python'].includes(lang)) keywords = pyKeywords;

  if (keywords.length > 0) {
    patterns.push('(?<keyword>\\b(?:' + keywords.join('|') + ')\\b)');
  }
  patterns.push(/(?<number>\b\d+(?:\.\d+)?\b)/.source);

  let result = '';
  let offset = 0;
  for (const match of code.matchAll(new RegExp(patterns.join('|'), 'g'))) {
    const { comment, string, keyword } = match.groups!;
    const token = comment ? 'comment' : string ? 'string' : keyword ? 'keyword' : 'number';
    result += escapeHtml(code.slice(offset, match.index));
    result += match[0]
      .split('\n')
      .map((line) => '<span class="hljs-' + token + '">' + escapeHtml(line) + '</span>')
      .join('\n');
    offset = match.index + match[0].length;
  }
  return result + escapeHtml(code.slice(offset));
}

function useHighlight(
  code: string,
  language: string | undefined,
  isDark: boolean
): HighlightResult {
  const [shikiResult, setShikiResult] = useState<
    (HighlightResult & { code: string; inputLanguage: string }) | null
  >(null);

  const fallback = useMemo<HighlightResult>(() => {
    if (!language) return { value: escapeHtml(code), language: undefined, source: 'fallback' };
    const langName = normalizeLanguage(language);
    try {
      return { value: simpleHighlight(code, langName), language: langName, source: 'fallback' };
    } catch {
      return { value: escapeHtml(code), language, source: 'fallback' };
    }
  }, [code, language]);

  // Re-highlight whenever the resolved scheme changes (AppSettings light/dark,
  // or an auto media flip — useTheme subscribes to both). Until the fresh
  // tokens land, the theme-agnostic fallback beats stale tokens from the
  // previous scheme.
  useEffect(() => {
    if (!language) return;
    let cancelled = false;
    void shikiHighlight(code, language, isDark).then((html) => {
      if (cancelled || !html) return;
      setShikiResult({
        code,
        inputLanguage: language,
        value: html,
        language: normalizeLanguage(language),
        source: 'shiki',
        theme: isDark ? 'dark' : 'light',
      });
    });
    return () => {
      cancelled = true;
    };
  }, [code, language, isDark]);

  const resolved: 'dark' | 'light' = isDark ? 'dark' : 'light';
  return shikiResult?.theme === resolved &&
    shikiResult.code === code &&
    shikiResult.inputLanguage === language
    ? shikiResult
    : fallback;
}

export function FencedCodeBlock({ code, language, uiLanguage, actions }: FencedCodeBlockProps) {
  const [copyState, setCopyState] = useState<'copied' | 'failed'>();
  const copied = copyState === 'copied';
  const [wrap, setWrap] = useState(false);
  const t = copy[resolveLocale(uiLanguage)];
  const showLineNumbers = useAppStore((s) => s.settings.showLineNumbers);
  // Read-only unified theme view: resolved follows AppSettings and (for auto)
  // live prefers-color-scheme flips, so tokens and data-theme always match.
  const { resolved } = useTheme();
  const isDark = resolved === 'dark';
  const highlighted = useHighlight(code, language, isDark);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopyState(undefined), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    setCopyState(undefined);
    setCopyState((await copyText(code)) ? 'copied' : 'failed');
  };

  const lines = code.split('\n');
  const lineNumWidth = String(lines.length).length;
  const lineNumberWidthClass =
    ['min-w-[1ch]', 'min-w-[2ch]', 'min-w-[3ch]', 'min-w-[4ch]', 'min-w-[5ch]', 'min-w-[6ch]'][
      Math.min(lineNumWidth, 6) - 1
    ] ?? 'min-w-[6ch]';

  const isShikiHtml = highlighted.source === 'shiki';
  const displayLang = language || t.languageFallback;

  const copyButton = (
    <button
      className={
        'flex h-6 w-6 items-center justify-center rounded-md transition-colors ' +
        'hover:bg-control-hover hover:text-text-100' +
        (copied ? ' text-text-100' : '')
      }
      onClick={handleCopy}
      title={copied ? t.copied : t.copyCode}
      aria-label={copied ? t.copied : t.copyCode}
      type="button"
    >
      {copied ? <Check size={16} /> : <Copy size={16} />}
    </button>
  );
  const actionBar = (
    <div
      data-markdown-copy="exclude"
      className="flex h-8 items-center border-b border-border-subtle px-3.5 font-sans text-xs text-text-400 select-none"
    >
      <span className="min-w-0 flex-1 truncate">{displayLang}</span>
      <div className="ms-auto flex shrink-0 items-center gap-px">
        <button
          type="button"
          className="h-6 rounded-md px-2 transition-colors hover:bg-control-hover hover:text-text-100 aria-pressed:bg-control-hover aria-pressed:text-text-100"
          aria-pressed={wrap}
          onClick={() => setWrap((value) => !value)}
        >
          {t.wrap}
        </button>
        {copyButton}
        {actions}
      </div>
    </div>
  );

  const highlightedLines = highlighted.language ? highlighted.value.split('\n') : null;

  return (
    <div
      data-markdown-copy="code-block"
      data-markdown-copy-text={code}
      data-theme={isDark ? 'dark' : 'light'}
      className="my-3 w-full min-w-0 overflow-hidden rounded-xl border border-border-subtle bg-panel contain-inline-size"
    >
      {actionBar}
      {copyState === 'failed' && (
        <p role="alert" data-markdown-copy="exclude" className="px-4 pt-2 text-xs text-danger">
          {t.copyFailed}
        </p>
      )}
      <div
        data-fenced-code-body
        data-code-wrap={wrap}
        tabIndex={0}
        aria-label={displayLang}
        className="overflow-x-auto px-4 py-3.5 text-left font-mono text-[13.5px] leading-[1.6] text-[hsl(var(--code-fg))]"
        dir="ltr"
      >
        {isShikiHtml ? (
          <div dangerouslySetInnerHTML={{ __html: highlighted.value }} />
        ) : showLineNumbers ? (
          <table className="border-collapse">
            <tbody>
              {lines.map((line, i) => {
                const hlLine = highlightedLines ? (highlightedLines[i] ?? ' ') : null;
                return (
                  <tr key={i} className="align-top">
                    <td
                      className={
                        'select-none pr-4 text-right text-[hsl(var(--code-muted))] opacity-[0.65] ' +
                        lineNumberWidthClass
                      }
                    >
                      {i + 1}
                    </td>
                    <td className="pl-3">
                      {hlLine ? (
                        <span
                          className="font-mono text-[hsl(var(--code-fg))]"
                          dangerouslySetInnerHTML={{ __html: hlLine || ' ' }}
                        />
                      ) : (
                        <span className="font-mono text-[hsl(var(--code-fg))]">{line || ' '}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <pre>
            {highlighted.language ? (
              <code
                className={'language-' + highlighted.language}
                dangerouslySetInnerHTML={{ __html: highlighted.value }}
              />
            ) : (
              <code>{code}</code>
            )}
          </pre>
        )}
      </div>
    </div>
  );
}
