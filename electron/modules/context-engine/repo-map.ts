/**
 * Repo map — a ranked, dependency-free structural map of the codebase, injected
 * into the context so the agent knows what exists without reading every file.
 *
 * Technique adapted (NOT copied) from Aider's `repomap.py`: extract symbol
 * definitions per file, rank files by how widely their symbols are referenced
 * across the repo (Aider uses tree-sitter + PageRank; this v1 uses heuristic
 * extractors + a reference-degree score), then render the top of that ranking
 * within a token budget. Upgradeable to tree-sitter later without changing the
 * public shape here.
 */

export type RepoSymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'const'
  | 'method';

export interface RepoSymbol {
  name: string;
  kind: RepoSymbolKind;
  line: number;
  signature: string;
}

export interface RepoMapFileInput {
  relPath: string;
  content: string;
  /** Pre-extracted symbols (e.g. from tree-sitter); when absent the heuristic runs. */
  symbols?: RepoSymbol[];
}

export interface RepoMapFileEntry {
  relPath: string;
  symbols: RepoSymbol[];
  /** Higher = more central (its symbols are referenced by more other files). */
  score: number;
}

export interface RepoMapResult {
  text: string;
  files: RepoMapFileEntry[];
  totalSymbols: number;
  renderedFileCount: number;
  truncated: boolean;
  estimatedTokens: number;
}

export interface BuildRepoMapOptions {
  /** Render budget. Blocks are added in rank order until this is reached. */
  tokenBudget?: number;
  /** Files to boost (e.g. git-dirty or user-mentioned) so the map centers on them. */
  focusPaths?: string[];
  /** Cap signatures shown per file in the rendered map. */
  maxSignaturesPerFile?: number;
}

const DEFAULT_TOKEN_BUDGET = 1024;
const DEFAULT_MAX_SIGNATURES_PER_FILE = 12;
const MAX_FILES = 400;
const MAX_FILE_BYTES = 200_000;
const MAX_SIGNATURE_CHARS = 160;
const FOCUS_MULTIPLIER = 4;
/** Identifiers shorter than this, or in the stop set, are too noisy to rank on. */
const MIN_RANK_NAME_LENGTH = 3;
const RANK_STOPWORDS = new Set([
  'get',
  'set',
  'run',
  'add',
  'map',
  'data',
  'item',
  'name',
  'type',
  'value',
  'index',
  'state',
  'props',
  'result',
  'config',
  'options',
  'context',
  'default',
]);

const IDENTIFIER_RE = /[A-Za-z_$][A-Za-z0-9_$]*/g;

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function extOf(relPath: string): string {
  const dot = relPath.lastIndexOf('.');
  return dot >= 0 ? relPath.slice(dot).toLowerCase() : '';
}

export function trimSignature(line: string): string {
  const cut = line
    .replace(/\s*\{\s*$/, '')
    .replace(/\s+$/, '')
    .trim();
  return cut.length > MAX_SIGNATURE_CHARS ? `${cut.slice(0, MAX_SIGNATURE_CHARS - 1)}…` : cut;
}

interface DefinitionPattern {
  re: RegExp;
  kind: RepoSymbolKind;
}

const TS_PATTERNS: DefinitionPattern[] = [
  {
    re: /^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
    kind: 'function',
  },
  { re: /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, kind: 'function' },
  { re: /^\s*export\s+(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { re: /^class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { re: /^\s*export\s+interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface' },
  { re: /^\s*export\s+type\s+([A-Za-z_$][\w$]*)/, kind: 'type' },
  { re: /^\s*export\s+enum\s+([A-Za-z_$][\w$]*)/, kind: 'enum' },
  { re: /^\s*export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)/, kind: 'const' },
];

const PY_PATTERNS: DefinitionPattern[] = [
  { re: /^(\s*)def\s+([A-Za-z_]\w*)/, kind: 'function' },
  { re: /^(\s*)class\s+([A-Za-z_]\w*)/, kind: 'class' },
];

function languageFor(relPath: string): 'ts' | 'py' | null {
  const ext = extOf(relPath);
  if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(ext)) return 'ts';
  if (ext === '.py') return 'py';
  return null;
}

/** Extract top-level / exported definitions from a single file (heuristic). */
export function extractSymbols(relPath: string, content: string): RepoSymbol[] {
  const lang = languageFor(relPath);
  if (!lang) return [];
  const lines = content.split('\n');
  const symbols: RepoSymbol[] = [];
  const seen = new Set<string>();

  lines.forEach((rawLine, index) => {
    if (rawLine.length > 400) return; // skip minified / data lines
    if (lang === 'ts') {
      for (const { re, kind } of TS_PATTERNS) {
        const match = re.exec(rawLine);
        if (match) {
          pushSymbol(symbols, seen, match[1], kind, index + 1, rawLine);
          break;
        }
      }
    } else {
      for (const { re, kind } of PY_PATTERNS) {
        const match = re.exec(rawLine);
        if (match) {
          const indent = match[1] ?? '';
          const resolvedKind: RepoSymbolKind =
            kind === 'function' && indent.length > 0 ? 'method' : kind;
          pushSymbol(symbols, seen, match[2], resolvedKind, index + 1, rawLine);
          break;
        }
      }
    }
  });

  return symbols;
}

function pushSymbol(
  out: RepoSymbol[],
  seen: Set<string>,
  name: string,
  kind: RepoSymbolKind,
  line: number,
  rawLine: string
): void {
  const key = `${kind}:${name}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({ name, kind, line, signature: trimSignature(rawLine) });
}

function rankableName(name: string): boolean {
  return name.length >= MIN_RANK_NAME_LENGTH && !RANK_STOPWORDS.has(name);
}

/**
 * Build a ranked, token-budgeted repo map from a bounded set of files.
 * Ranking: a file's score is the count of OTHER files that reference any symbol
 * it defines (focus files are multiplied), approximating Aider's PageRank intent.
 */
export function buildRepoMap(
  inputs: RepoMapFileInput[],
  options: BuildRepoMapOptions = {}
): RepoMapResult {
  const tokenBudget = options.tokenBudget ?? DEFAULT_TOKEN_BUDGET;
  const maxSignatures = options.maxSignaturesPerFile ?? DEFAULT_MAX_SIGNATURES_PER_FILE;
  const focus = new Set(options.focusPaths ?? []);

  const files = inputs
    .filter((file) => file.content.length <= MAX_FILE_BYTES && languageFor(file.relPath))
    .slice(0, MAX_FILES)
    .map((file) => ({ relPath: file.relPath, content: file.content, symbols: file.symbols }));

  // 1. Extract definitions and map each rankable name to the file that defines it.
  // Prefer pre-attached (tree-sitter) symbols; fall back to the regex heuristic.
  const perFileSymbols = new Map<string, RepoSymbol[]>();
  const definerOf = new Map<string, string>();
  for (const file of files) {
    const symbols = file.symbols ?? extractSymbols(file.relPath, file.content);
    perFileSymbols.set(file.relPath, symbols);
    for (const symbol of symbols) {
      if (rankableName(symbol.name) && !definerOf.has(symbol.name)) {
        definerOf.set(symbol.name, file.relPath);
      }
    }
  }

  // 2. Reference pass: which other files mention each defined name (word-level).
  const referencingFiles = new Map<string, Set<string>>();
  for (const file of files) {
    const identifiers = new Set(file.content.match(IDENTIFIER_RE) ?? []);
    for (const ident of identifiers) {
      const definer = definerOf.get(ident);
      if (!definer || definer === file.relPath) continue;
      let set = referencingFiles.get(ident);
      if (!set) {
        set = new Set();
        referencingFiles.set(ident, set);
      }
      set.add(file.relPath);
    }
  }

  // 3. Score each file by the referenced-ness of its symbols (+ focus boost).
  const entries: RepoMapFileEntry[] = [];
  let totalSymbols = 0;
  for (const file of files) {
    const symbols = perFileSymbols.get(file.relPath) ?? [];
    if (symbols.length === 0) continue;
    totalSymbols += symbols.length;
    const ranked = symbols
      .map((symbol) => ({
        symbol,
        refs: referencingFiles.get(symbol.name)?.size ?? 0,
      }))
      .sort((a, b) => b.refs - a.refs || a.symbol.line - b.symbol.line);
    const baseScore = ranked.reduce((sum, item) => sum + item.refs, 0);
    const score =
      (baseScore + symbols.length * 0.01) * (focus.has(file.relPath) ? FOCUS_MULTIPLIER : 1);
    entries.push({ relPath: file.relPath, symbols: ranked.map((item) => item.symbol), score });
  }

  entries.sort(
    (a, b) =>
      b.score - a.score || b.symbols.length - a.symbols.length || a.relPath.localeCompare(b.relPath)
  );

  // 4. Render top entries within the token budget.
  const blocks: string[] = [];
  let usedTokens = 0;
  let renderedFileCount = 0;
  let truncated = false;
  for (const entry of entries) {
    const signatures = entry.symbols
      .slice(0, maxSignatures)
      .map((symbol) => `  ${symbol.signature}`);
    const block = `${entry.relPath}\n${signatures.join('\n')}`;
    const blockTokens = estimateTokens(block) + 1;
    if (usedTokens + blockTokens > tokenBudget && renderedFileCount > 0) {
      truncated = true;
      break;
    }
    blocks.push(block);
    usedTokens += blockTokens;
    renderedFileCount += 1;
  }
  if (renderedFileCount < entries.length) truncated = true;

  const text = blocks.join('\n\n');
  return {
    text,
    files: entries,
    totalSymbols,
    renderedFileCount,
    truncated,
    estimatedTokens: estimateTokens(text),
  };
}
