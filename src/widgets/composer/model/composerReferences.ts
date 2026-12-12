import type { ComposerSlashCommandItem } from '../../../shared/lib/desktopSlashCommands';

export type { ComposerSlashCommandItem } from '../../../shared/lib/desktopSlashCommands';

/**
 * Pre-send trigger detection for composer reference affordances.
 *
 * Ported from the official Desktop composer's recognition rules
 * (`apps/desktop/src/app/chat/composer/slash-refs.ts`, `path-refs.ts` and
 * `url-refs.ts`) onto Oria's plain-textarea composer:
 *
 * - A slash token starts a word and never continues into a path:
 *   `/usr/local` is a path, not a `/usr` command.
 * - A file reference needs a `/` (or an explicit `@file:`/`@folder:` kind
 *   prefix): `@mention` stays a simple mention, `@src/main.ts` is a path.
 * - A bare http/https link chips into `@url:` on paste or on the space that
 *   finishes it; an explicit `@url:`/`@session:` prefix is recognized as a
 *   typed directive token.
 *
 * Both produce the token range the popover replaces on selection, so picking
 * an item is a single caret-safe text substitution before send.
 */

export interface ComposerSlashTrigger {
  active: boolean;
  /** The query without its leading slash. */
  query: string;
  /** Index of the `/` in the input. */
  start: number;
  /** Caret position — the token's exclusive end. */
  end: number;
}

const SLASH_TRIGGER_RE = /(^|[\s\n])\/([a-zA-Z][\w-]*)?$/;

export function detectSlashTrigger(text: string, caretPos: number): ComposerSlashTrigger {
  const inactive: ComposerSlashTrigger = { active: false, query: '', start: -1, end: -1 };
  if (caretPos < 0 || caretPos > text.length) return inactive;
  const before = text.slice(0, caretPos);
  const match = SLASH_TRIGGER_RE.exec(before);
  if (!match || match.index === undefined) return inactive;
  return {
    active: true,
    query: match[2] ?? '',
    start: match.index + match[1].length,
    end: caretPos,
  };
}

export interface ComposerFileRefTrigger {
  active: boolean;
  /** Index of the `@` in the input. */
  start: number;
  /** Caret position — the token's exclusive end. */
  end: number;
  /** Explicit `@file:` / `@folder:` kind, when the user typed one. */
  kind: 'file' | 'folder' | null;
  /** The path portion after any kind prefix — the workspace search prefix. */
  path: string;
}

const FILE_KIND_TRIGGER_RE = /(^|[\s\n])@(file|folder):([^\s@]*)$/;
// A bare path needs a `/` separator. Explicit `@file:`/`@folder:` scopes are
// handled above; other typed kinds (`@url:`, `@session:`, ...) stay their own
// triggers and must not be mistaken for a path.
const BARE_PATH_TOKEN_SOURCE =
  '@((?!(?:file|folder|url|image|tool|line|terminal|session|git):)[^\\s@:]*\\/[^\\s@:]*)';
const BARE_PATH_TRIGGER_RE = new RegExp(`(^|[\\s\\n])${BARE_PATH_TOKEN_SOURCE}$`);
const BARE_PATH_RE = new RegExp(`(^|[\\s\\n])${BARE_PATH_TOKEN_SOURCE}`, 'g');

export function detectFileRefTrigger(text: string, caretPos: number): ComposerFileRefTrigger {
  const inactive: ComposerFileRefTrigger = {
    active: false,
    start: -1,
    end: -1,
    kind: null,
    path: '',
  };
  if (caretPos < 0 || caretPos > text.length) return inactive;
  const before = text.slice(0, caretPos);

  const explicit = FILE_KIND_TRIGGER_RE.exec(before);
  if (explicit && explicit.index !== undefined) {
    return {
      active: true,
      start: explicit.index + explicit[1].length,
      end: caretPos,
      kind: explicit[2] as 'file' | 'folder',
      path: explicit[3] ?? '',
    };
  }

  const bare = BARE_PATH_TRIGGER_RE.exec(before);
  if (bare && bare.index !== undefined) {
    return {
      active: true,
      start: bare.index + bare[1].length,
      end: caretPos,
      kind: null,
      path: bare[2] ?? '',
    };
  }

  return inactive;
}

export interface ComposerTypedPathTrigger {
  active: boolean;
  kind: 'file' | 'folder';
  /** Index of the `@` in the input. */
  start: number;
  /** Caret position — the token's exclusive end. */
  end: number;
  /** The path portion without the leading `@`. */
  path: string;
}

/** A bare `@path` at the caret that a space key should promote to a directive. */
export function detectTypedPathTrigger(text: string, caretPos: number): ComposerTypedPathTrigger {
  const inactive: ComposerTypedPathTrigger = {
    active: false,
    kind: 'file',
    start: -1,
    end: -1,
    path: '',
  };
  if (caretPos < 0 || caretPos > text.length) return inactive;

  const match = BARE_PATH_TRIGGER_RE.exec(text.slice(0, caretPos));
  if (!match || match.index === undefined) return inactive;

  const path = match[2] ?? '';
  return {
    active: true,
    kind: path.endsWith('/') ? 'folder' : 'file',
    start: match.index + match[1].length,
    end: caretPos,
    path,
  };
}

export interface ComposerWorkspaceFileItem {
  relativePath: string;
  isDirectory: boolean;
}

/** Slash rows matching a half-typed `/query`, case-insensitively. */
export function filterSlashCommands(
  commands: ComposerSlashCommandItem[],
  query: string
): ComposerSlashCommandItem[] {
  const lower = query.toLowerCase();
  return commands.filter((item) => item.command.toLowerCase().startsWith(`/${lower}`));
}

/** File rows matching the typed path tail, case-insensitively. */
export function filterWorkspaceFiles(
  files: ComposerWorkspaceFileItem[],
  path: string
): ComposerWorkspaceFileItem[] {
  const normalized = path.replace(/\\/g, '/');
  if (normalized.endsWith('/') || normalized === '') return files;
  const parent = normalized.slice(0, normalized.lastIndexOf('/') + 1);
  const tail = normalized.slice(parent.length).toLowerCase();
  return files.filter((file) => file.relativePath.toLowerCase().startsWith(`${parent}${tail}`));
}

/** Always-fence a ref value, preferring backticks like the gateway parser. */
export function quoteRefValue(value: string): string {
  if (!value.includes('`')) return `\`${value}\``;
  if (!value.includes('"')) return `"${value}"`;
  if (!value.includes("'")) return `'${value}'`;
  return value;
}

function needsRefQuoting(value: string): boolean {
  return /[\s()[\]{}<>"'`]/.test(value);
}

/** Build a typed `@kind:value` directive, quoting when the value needs it. */
export function formatRefDirective(kind: string, value: string, alwaysQuote = false): string {
  return `@${kind}:${alwaysQuote || needsRefQuoting(value) ? quoteRefValue(value) : value}`;
}

/** Quote a `@file:`/`@folder:` value the way the gateway's resolver reads it. */
export function formatFileRefDirective(kind: 'file' | 'folder', relativePath: string): string {
  return formatRefDirective(kind, relativePath);
}

/** Promote a bare `@path` token to the gateway's typed path directive. */
export function barePathRef(path: string): string | null {
  const trimmed = path.replace(/\/+$/, '');
  if (!trimmed) return null;

  return `@${path.endsWith('/') ? 'folder' : 'file'}:${quoteRefValue(trimmed)}`;
}

/**
 * Rewrite every bare `@path` token in whole text, leaving already-typed
 * directives and `@mention` handles alone.
 */
export function pathifyRefs(text: string): string {
  if (!text.includes('@')) return text;

  const fenced = Array.from(text.matchAll(referenceDirectiveRe())).map((match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));

  let out = '';
  let cursor = 0;

  for (const match of text.matchAll(BARE_PATH_RE)) {
    const boundary = match[1]?.length ?? 0;
    const start = (match.index ?? 0) + boundary;
    const path = match[2] ?? '';
    const ref = barePathRef(path);

    if (!ref || fenced.some((span) => start >= span.start && start < span.end)) {
      continue;
    }

    out += `${text.slice(cursor, start)}${ref}`;
    cursor = start + match[0].length - boundary;
  }

  return out + text.slice(cursor);
}

export interface ComposerTypedUrlTrigger {
  active: boolean;
  /** Index of the URL token in the input. */
  start: number;
  /** Caret position — the token's exclusive end. */
  end: number;
  /** The URL with sentence punctuation and unbalanced trailing parens stripped. */
  url: string;
  /** Punctuation stripped from the URL that should stay in the text. */
  trailing: string;
}

// Brackets and quotes fence a URL in prose; parens don't, so they stay in and
// an unbalanced tail is trimmed below.
const URL_RE = /https?:\/\/[^\s<>[\]{}"'`]+/gi;
const TYPED_URL_RE = /(?:^|\s)(https?:\/\/[^\s<>[\]{}"'`]+)$/i;

/** The one pattern that recognises an existing directive in plain text. */
function referenceDirectiveRe(): RegExp {
  return /@(?:file|folder|url|image|tool|line|terminal|session):(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/g;
}

/** A URL at the end of a sentence carries the punctuation that ended it. */
export function splitUrlTail(raw: string): { url: string; trailing: string } {
  let url = raw.replace(/[,.;:!?]+$/, '');

  while (url.endsWith(')') && url.split(')').length > url.split('(').length) {
    url = url.slice(0, -1);
  }

  return { trailing: raw.slice(url.length), url };
}

/** A URL needs a host past the scheme to be worth chipping. */
export function hasHost(url: string): boolean {
  return /^https?:\/\/[^/\s]/i.test(url);
}

/** Rewrite bare http/https links in `text` as `@url:` directives, leaving links
 *  that are already part of a directive alone. */
export function linkifyUrls(text: string): string {
  const fenced = Array.from(text.matchAll(referenceDirectiveRe())).map((match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));

  let out = '';
  let cursor = 0;

  for (const match of text.matchAll(URL_RE)) {
    const start = match.index ?? 0;
    const { url } = splitUrlTail(match[0]);

    if (!hasHost(url) || fenced.some((span) => start >= span.start && start < span.end)) {
      continue;
    }

    out += `${text.slice(cursor, start)}@url:${quoteRefValue(url)}`;
    cursor = start + url.length;
  }

  return out + text.slice(cursor);
}

/** The caret is sitting on a bare URL when a space key would commit it. */
export function detectTypedUrlTrigger(text: string, caretPos: number): ComposerTypedUrlTrigger {
  const inactive: ComposerTypedUrlTrigger = {
    active: false,
    start: -1,
    end: -1,
    url: '',
    trailing: '',
  };
  if (caretPos < 0 || caretPos > text.length) return inactive;
  const before = text.slice(0, caretPos);
  const match = TYPED_URL_RE.exec(before);
  if (!match || match.index === undefined) return inactive;

  const raw = match[1];
  const { url, trailing } = splitUrlTail(raw);
  if (!hasHost(url)) return inactive;

  return {
    active: true,
    start: match.index + match[0].length - raw.length,
    end: caretPos,
    url,
    trailing,
  };
}

export interface ComposerKindedRefTrigger {
  active: boolean;
  kind: 'url' | 'session';
  /** Index of the `@` in the input. */
  start: number;
  /** Caret position — the token's exclusive end. */
  end: number;
  /** The value after the kind prefix typed so far. */
  value: string;
}

function detectKindedRefTrigger(
  text: string,
  caretPos: number,
  kind: ComposerKindedRefTrigger['kind']
): ComposerKindedRefTrigger {
  const inactive: ComposerKindedRefTrigger = { active: false, kind, start: -1, end: -1, value: '' };
  if (caretPos < 0 || caretPos > text.length) return inactive;
  const before = text.slice(0, caretPos);
  const match = new RegExp(`(^|[\\s\\n])@${kind}:([^\\s@]*)$`).exec(before);
  if (!match || match.index === undefined) return inactive;

  return {
    active: true,
    kind,
    start: match.index + match[1].length,
    end: caretPos,
    value: match[2] ?? '',
  };
}

/** Explicit `@url:` token recognition; a URL value commits quoted on space. */
export function detectUrlRefTrigger(text: string, caretPos: number): ComposerKindedRefTrigger {
  return detectKindedRefTrigger(text, caretPos, 'url');
}

/** Explicit `@session:` token recognition; values stay plain text pre-send. */
export function detectSessionRefTrigger(text: string, caretPos: number): ComposerKindedRefTrigger {
  return detectKindedRefTrigger(text, caretPos, 'session');
}
