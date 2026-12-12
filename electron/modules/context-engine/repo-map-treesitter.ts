/**
 * Tree-sitter symbol extraction (upgrade over repo-map's regex heuristic). Real AST
 * parsing → accurate symbols (methods, nested defs, arrow-fn consts) across more
 * languages (TS/TSX/JS/Py/Go/Rust/Java). Async + wasm; every failure path returns
 * `null` so the caller transparently falls back to the heuristic `extractSymbols`.
 *
 * Uses `web-tree-sitter` (lazy-initialised once) + prebuilt grammars from
 * `@repomix/tree-sitter-wasms`. If the wasm assets aren't present (e.g. an unbundled build),
 * init fails once and we stay on the heuristic — never throwing into the run.
 */

import path from 'path';
import { existsSync } from 'fs';
import type { RepoSymbol, RepoSymbolKind, RepoMapFileInput } from './repo-map';
import { trimSignature } from './repo-map';

const GRAMMAR_BY_EXT: Record<string, string> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
};

// Captures are named by the RepoSymbolKind they represent.
const TS_QUERY = `
(function_declaration name: (identifier) @function)
(generator_function_declaration name: (identifier) @function)
(class_declaration name: (type_identifier) @class)
(abstract_class_declaration name: (type_identifier) @class)
(interface_declaration name: (type_identifier) @interface)
(type_alias_declaration name: (type_identifier) @type)
(enum_declaration name: (identifier) @enum)
(method_definition name: (property_identifier) @method)
(variable_declarator name: (identifier) @function value: (arrow_function))
(variable_declarator name: (identifier) @function value: (function_expression))
`;
const JS_QUERY = `
(function_declaration name: (identifier) @function)
(generator_function_declaration name: (identifier) @function)
(class_declaration name: (identifier) @class)
(method_definition name: (property_identifier) @method)
(variable_declarator name: (identifier) @function value: (arrow_function))
(variable_declarator name: (identifier) @function value: (function_expression))
`;
const PY_QUERY = `
(function_definition name: (identifier) @function)
(class_definition name: (identifier) @class)
`;
const GO_QUERY = `
(function_declaration name: (identifier) @function)
(method_declaration name: (field_identifier) @method)
(type_declaration (type_spec name: (type_identifier) @type))
`;
const RUST_QUERY = `
(function_item name: (identifier) @function)
(struct_item name: (type_identifier) @class)
(enum_item name: (type_identifier) @enum)
(trait_item name: (type_identifier) @interface)
`;
const JAVA_QUERY = `
(class_declaration name: (identifier) @class)
(interface_declaration name: (identifier) @interface)
(enum_declaration name: (identifier) @enum)
(method_declaration name: (identifier) @method)
`;
const QUERY_BY_GRAMMAR: Record<string, string> = {
  typescript: TS_QUERY,
  tsx: TS_QUERY,
  javascript: JS_QUERY,
  python: PY_QUERY,
  go: GO_QUERY,
  rust: RUST_QUERY,
  java: JAVA_QUERY,
};

const VALID_KINDS = new Set<RepoSymbolKind>([
  'function',
  'class',
  'interface',
  'type',
  'enum',
  'const',
  'method',
]);
const MAX_CONTENT_BYTES = 200_000;

// ── Tree-sitter types ─────────────────────────────────────────────────────
interface TSNode {
  text: string;
  startPosition: { row: number; column: number };
  delete(): void;
}
interface TSTree {
  rootNode: TSNode;
  delete(): void;
}
interface TSQueryMatch {
  captures: Array<{ name: string; node: TSNode }>;
}
interface TSQuery {
  matches(node: TSNode): TSQueryMatch[];
  delete?(): void;
}
interface TSLanguage {
  query?(source: string): TSQuery;
}
interface TSParserInstance {
  parse(content: string): TSTree;
  setLanguage(lang: TSLanguage): void;
}
interface TSParserStatic {
  init(opts: { locateFile: (file: string) => string }): Promise<void>;
  Language?: TSLanguageStatic;
  new (): TSParserInstance;
}
interface TSLanguageStatic {
  load(wasmPath: string): Promise<TSLanguage>;
}
interface TSQueryStatic {
  new (language: TSLanguage, source: string): TSQuery;
}

let LanguageCtor: TSLanguageStatic | null = null;
let QueryCtor: TSQueryStatic | null = null;
let initState: 'unknown' | 'ok' | 'failed' = 'unknown';
let initPromise: Promise<boolean> | null = null;
const langCache = new Map<string, TSLanguage | null>();
let sharedParser: TSParserInstance | null = null;

export interface TreeSitterWasmPathOptions {
  cwd?: string;
  resourcesPath?: string;
}

export interface TreeSitterWasmPaths {
  runtime: string;
  grammar: string;
}

function electronResourcesPath(): string | undefined {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: unknown }).resourcesPath;
  return typeof resourcesPath === 'string' && resourcesPath.length > 0 ? resourcesPath : undefined;
}

/**
 * Resolve WASM assets in both development and packaged Electron layouts.
 * `asarUnpack` materializes WASM under app.asar.unpacked; app.asar remains a
 * fallback for packages that keep the assets inside Electron's virtual FS.
 */
export function resolveTreeSitterWasmPaths(
  grammar: string,
  options: TreeSitterWasmPathOptions = {}
): TreeSitterWasmPaths {
  const cwd = options.cwd ?? process.cwd();
  const resourcesPath = options.resourcesPath ?? electronResourcesPath();
  const roots = [
    ...(resourcesPath
      ? [
          path.join(resourcesPath, 'app.asar.unpacked', 'node_modules'),
          path.join(resourcesPath, 'app.asar', 'node_modules'),
        ]
      : []),
    path.join(cwd, 'node_modules'),
  ];
  const fallbackRoot = roots[roots.length - 1];
  const runtime =
    roots
      .flatMap((root) => [
        path.join(root, 'web-tree-sitter', 'web-tree-sitter.wasm'),
        path.join(root, 'web-tree-sitter', 'tree-sitter.wasm'),
      ])
      .find((candidate) => existsSync(candidate)) ??
    path.join(fallbackRoot, 'web-tree-sitter', 'web-tree-sitter.wasm');
  const grammarRelativePath = path.join(
    '@repomix',
    'tree-sitter-wasms',
    'out',
    `tree-sitter-${grammar}.wasm`
  );
  const grammarPath =
    roots.map((root) => path.join(root, grammarRelativePath)).find(existsSync) ??
    path.join(fallbackRoot, grammarRelativePath);

  return { runtime, grammar: grammarPath };
}

function runtimeWasm(): string {
  return resolveTreeSitterWasmPaths('typescript').runtime;
}
function grammarWasm(grammar: string): string {
  return resolveTreeSitterWasmPaths(grammar).grammar;
}

function fallbackWarning(message: string, error: unknown): void {
  console.warn(message, error instanceof Error ? error.message : String(error));
}

async function ensureInit(): Promise<boolean> {
  if (initState === 'ok') return true;
  if (initState === 'failed') return false;
  if (!initPromise) {
    initPromise = (async () => {
      try {
        const mod = (await import('web-tree-sitter')) as Record<string, unknown>;
        const Parser = (mod.Parser ?? mod.default ?? mod) as TSParserStatic;
        const Language = (mod.Language ?? Parser.Language) as TSLanguageStatic | undefined;
        const Query = mod.Query as TSQueryStatic | undefined;
        if (!Language) throw new Error('web-tree-sitter Language export is unavailable');
        await Parser.init({ locateFile: () => runtimeWasm() });
        LanguageCtor = Language;
        QueryCtor = Query ?? null;
        sharedParser = new Parser();
        initState = 'ok';
        return true;
      } catch (error) {
        fallbackWarning(
          '[RepoMap] Tree-sitter runtime initialization failed; using heuristic fallback.',
          error
        );
        initState = 'failed';
        return false;
      }
    })();
  }
  return initPromise;
}

async function loadLanguage(grammar: string): Promise<TSLanguage | null> {
  if (langCache.has(grammar)) return langCache.get(grammar) ?? null;
  let lang: TSLanguage | null = null;
  try {
    lang = await LanguageCtor!.load(grammarWasm(grammar));
  } catch (error) {
    fallbackWarning(
      `[RepoMap] Tree-sitter grammar "${grammar}" failed to load; using heuristic fallback.`,
      error
    );
    lang = null;
  }
  langCache.set(grammar, lang);
  return lang;
}

function grammarFor(relPath: string): string | null {
  const base = relPath.slice(relPath.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : '';
  return GRAMMAR_BY_EXT[ext] ?? null;
}

/** Tree-sitter symbol extraction, or `null` when unsupported/unavailable (→ fall back). */
export async function extractSymbolsWithTreeSitter(
  relPath: string,
  content: string
): Promise<RepoSymbol[] | null> {
  const grammar = grammarFor(relPath);
  if (!grammar || content.length > MAX_CONTENT_BYTES) return null;
  if (!(await ensureInit())) return null;
  const lang = await loadLanguage(grammar);
  if (!lang) return null;

  let tree: TSTree | null = null;
  try {
    sharedParser!.setLanguage(lang);
    tree = sharedParser!.parse(content);
    const query = lang.query
      ? lang.query(QUERY_BY_GRAMMAR[grammar])
      : new QueryCtor!(lang, QUERY_BY_GRAMMAR[grammar]);
    const lines = content.split('\n');
    const symbols: RepoSymbol[] = [];
    const seen = new Set<string>();
    for (const match of query.matches(tree.rootNode)) {
      for (const capture of match.captures) {
        const kind = capture.name as RepoSymbolKind;
        if (!VALID_KINDS.has(kind)) continue;
        const name: string = capture.node.text;
        if (!name) continue;
        const line: number = capture.node.startPosition.row + 1;
        const key = `${kind}:${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        symbols.push({ name, kind, line, signature: trimSignature(lines[line - 1] ?? name) });
      }
    }
    symbols.sort((a, b) => a.line - b.line);
    query.delete?.();
    return symbols;
  } catch (error) {
    fallbackWarning(
      `[RepoMap] Tree-sitter parsing failed for "${relPath}"; using heuristic fallback.`,
      error
    );
    return null;
  } finally {
    if (tree && typeof tree.delete === 'function') tree.delete();
  }
}

/**
 * Async pre-pass: attach tree-sitter symbols to each file (concurrency-bounded). A
 * file whose symbols can't be extracted is left untouched, so `buildRepoMap` falls
 * back to the heuristic for it.
 */
export async function attachTreeSitterSymbols(
  files: readonly RepoMapFileInput[],
  concurrency = 12
): Promise<RepoMapFileInput[]> {
  const out: RepoMapFileInput[] = new Array(files.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= files.length) return;
      const file = files[index];
      const symbols = await extractSymbolsWithTreeSitter(file.relPath, file.content);
      out[index] = symbols ? { ...file, symbols } : file;
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  return out;
}

/** Test seam. */
export function __resetTreeSitterForTests(): void {
  initState = 'unknown';
  initPromise = null;
  sharedParser = null;
  langCache.clear();
}
