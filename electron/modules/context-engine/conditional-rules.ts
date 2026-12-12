/**
 * Directory-scoped conditional rules from `<workspace>/.oria/rules/*.md`.
 *
 * A rule may carry YAML frontmatter:
 *
 *   ---
 *   globs: ["src/**\/*.tsx", "*.py"]
 *   alwaysApply: false
 *   ---
 *   Rule body…
 *
 * Files without frontmatter (or with no globs) stay always-on, preserving the
 * pre-existing behavior of loading `.oria/rules` unconditionally. Discovery and
 * matching are pure best-effort: a missing directory, unreadable file, symlink,
 * or oversized file is skipped rather than failing the turn.
 */

import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parseDocument } from 'yaml';
import { workspaceDotfileRelativePath } from '../../shared/workspace-dotfiles';

export const MAX_RULE_FILE_BYTES = 64 * 1024;
const MAX_RULE_FILES = 64;

export interface ConditionalRule {
  /** Workspace-relative path, used as a stable id and for deterministic ordering. */
  source: string;
  absolutePath: string;
  /** Empty globs + `alwaysApply: false` means the rule never matches. */
  globs: string[];
  alwaysApply: boolean;
  /** Rule body with frontmatter removed. */
  content: string;
}

interface RuleFrontmatter {
  globs: string[];
  alwaysApply: boolean;
  content: string;
}

const FRONTMATTER_PATTERN = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m;
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function parseGlobs(value: unknown): string[] {
  const values = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  return [
    ...new Set(
      values
        .filter((glob): glob is string => typeof glob === 'string')
        .map((glob) => glob.trim())
        .filter(Boolean)
    ),
  ];
}

function parseFrontmatter(raw: string): RuleFrontmatter {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const match = FRONTMATTER_PATTERN.exec(text);
  if (!match) return { globs: [], alwaysApply: true, content: text.trim() };

  let fields: Record<string, unknown> | undefined;
  try {
    const document = parseDocument(match[1], { logLevel: 'silent' });
    const value: unknown = document.errors.length ? undefined : document.toJS({ maxAliasCount: 0 });
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      fields = value as Record<string, unknown>;
    }
  } catch {
    fields = undefined;
  }

  // A leading `---` may just be a horizontal rule: fall back to unconditional
  // rather than silently dropping the file.
  if (!fields) return { globs: [], alwaysApply: true, content: text.trim() };

  const globs = parseGlobs(fields.globs);
  return {
    globs,
    alwaysApply: typeof fields.alwaysApply === 'boolean' ? fields.alwaysApply : globs.length === 0,
    content: text.slice(match[0].length).trim(),
  };
}

/** Translate a glob (`*`, `**`, `?`) into a regex. `*`/`?` never cross `/`. */
function globToRegExp(glob: string): RegExp {
  const pattern = normalizePath(glob);
  let regex = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        while (pattern[index + 1] === '*') index += 1;
        // `**/` also matches zero directory segments, so `src/**/*.ts` matches
        // `src/a.ts` as well as `src/nested/a.ts`.
        if (pattern[index + 1] === '/') {
          index += 1;
          regex += '(?:.*/)?';
        } else {
          regex += '.*';
        }
      } else {
        regex += '[^/]*';
      }
    } else if (char === '?') {
      regex += '[^/]';
    } else {
      regex += char.replace(REGEX_SPECIALS, '\\$&');
    }
  }
  return new RegExp(`${regex}$`);
}

function globMatches(glob: string, activePath: string): boolean {
  return globToRegExp(glob).test(activePath);
}

async function isDirectoryInside(root: string, directory: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    const [realRoot, realDirectory] = await Promise.all([
      fs.realpath(root),
      fs.realpath(directory),
    ]);
    const relative = path.relative(realRoot, realDirectory);
    return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

/** Discover `.oria/rules/*.md` (falling back to the legacy `.newcc` directory). */
export async function discoverConditionalRules(workspaceRoot: string): Promise<ConditionalRule[]> {
  const root = path.resolve(workspaceRoot);
  const relativeDir = workspaceDotfileRelativePath(root, 'rules');
  const rulesDir = path.resolve(root, relativeDir);
  if (!(await isDirectoryInside(root, rulesDir))) return [];

  let entries: Dirent[];
  try {
    entries = await fs.readdir(rulesDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const markdownFiles = entries
    .filter(
      (entry) =>
        entry.isFile() && !entry.isSymbolicLink() && entry.name.toLowerCase().endsWith('.md')
    )
    .map((entry) => entry.name)
    .sort(comparePaths)
    .slice(0, MAX_RULE_FILES);

  const rules = await Promise.all(
    markdownFiles.map(async (name): Promise<ConditionalRule | undefined> => {
      const relativePath = path.join(relativeDir, name);
      const fullPath = path.resolve(root, relativePath);
      try {
        const stat = await fs.lstat(fullPath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_RULE_FILE_BYTES) {
          return undefined;
        }
        const raw = (await fs.readFile(fullPath, 'utf8')).slice(0, MAX_RULE_FILE_BYTES);
        const parsed = parseFrontmatter(raw);
        return {
          source: path.relative(root, fullPath),
          absolutePath: fullPath,
          globs: parsed.globs,
          alwaysApply: parsed.alwaysApply,
          content: parsed.content,
        };
      } catch {
        return undefined;
      }
    })
  );

  return rules
    .filter((rule): rule is ConditionalRule => rule !== undefined)
    .sort((a, b) => comparePaths(a.source, b.source));
}

/**
 * Select rules that always apply or whose globs match any active file path.
 * Paths are workspace-relative; results are sorted by source for determinism.
 */
export function matchConditionalRulesForPaths(
  rules: readonly ConditionalRule[],
  activeFilePaths: readonly string[]
): ConditionalRule[] {
  const paths = activeFilePaths.map(normalizePath).filter(Boolean);

  return rules
    .filter((rule) => {
      if (rule.alwaysApply) return true;
      if (rule.globs.length === 0) return false;
      return rule.globs.some((glob) => paths.some((activePath) => globMatches(glob, activePath)));
    })
    .sort((a, b) => comparePaths(a.source, b.source));
}
