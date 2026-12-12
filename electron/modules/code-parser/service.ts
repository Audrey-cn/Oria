import * as fs from 'fs/promises';
import * as path from 'path';
import type { CodeDefinition, ParseResult, SupportedLanguage } from './types';

const EXTENSION_TO_LANGUAGE: Record<string, SupportedLanguage> = {
  '.js': 'js',
  '.jsx': 'jsx',
  '.ts': 'ts',
  '.tsx': 'tsx',
  '.py': 'py',
  '.rs': 'rs',
  '.go': 'go',
  '.c': 'c',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.h': 'c',
  '.cs': 'cs',
  '.rb': 'rb',
  '.java': 'java',
  '.php': 'php',
  '.swift': 'swift',
  '.kt': 'kt',
};

const SUPPORTED_EXTENSIONS = Object.keys(EXTENSION_TO_LANGUAGE);
const MAX_FILE_BYTES = 1024 * 1024;

interface DefinitionPattern {
  regex: RegExp;
  type: string;
  nameGroup: number;
}

const PATTERNS_BY_LANGUAGE: Record<string, DefinitionPattern[]> = {
  js: [
    { regex: /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/m, type: 'function', nameGroup: 1 },
    {
      regex: /^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[^=])\s*=>/m,
      type: 'function',
      nameGroup: 1,
    },
    { regex: /^(?:export\s+)?class\s+(\w+)/m, type: 'class', nameGroup: 1 },
    { regex: /^(?:export\s+)?const\s+(\w+)\s*=/m, type: 'variable', nameGroup: 1 },
  ],
  jsx: [
    { regex: /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/m, type: 'function', nameGroup: 1 },
    {
      regex: /^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[^=])\s*=>/m,
      type: 'function',
      nameGroup: 1,
    },
    { regex: /^(?:export\s+)?class\s+(\w+)/m, type: 'class', nameGroup: 1 },
    { regex: /^(?:export\s+)?const\s+(\w+)\s*=/m, type: 'variable', nameGroup: 1 },
  ],
  ts: [
    { regex: /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/m, type: 'function', nameGroup: 1 },
    {
      regex: /^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[^=])\s*=>/m,
      type: 'function',
      nameGroup: 1,
    },
    { regex: /^(?:export\s+)?class\s+(\w+)/m, type: 'class', nameGroup: 1 },
    { regex: /^(?:export\s+)?interface\s+(\w+)/m, type: 'interface', nameGroup: 1 },
    { regex: /^(?:export\s+)?type\s+(\w+)\s*=/m, type: 'type', nameGroup: 1 },
    { regex: /^(?:export\s+)?enum\s+(\w+)/m, type: 'enum', nameGroup: 1 },
    { regex: /^(?:export\s+)?const\s+(\w+)\s*=/m, type: 'variable', nameGroup: 1 },
  ],
  tsx: [
    { regex: /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/m, type: 'function', nameGroup: 1 },
    {
      regex: /^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[^=])\s*=>/m,
      type: 'function',
      nameGroup: 1,
    },
    { regex: /^(?:export\s+)?class\s+(\w+)/m, type: 'class', nameGroup: 1 },
    { regex: /^(?:export\s+)?interface\s+(\w+)/m, type: 'interface', nameGroup: 1 },
    { regex: /^(?:export\s+)?type\s+(\w+)\s*=/m, type: 'type', nameGroup: 1 },
    { regex: /^(?:export\s+)?enum\s+(\w+)/m, type: 'enum', nameGroup: 1 },
    { regex: /^(?:export\s+)?const\s+(\w+)\s*=/m, type: 'variable', nameGroup: 1 },
  ],
  py: [
    { regex: /^(?:async\s+)?def\s+(\w+)/m, type: 'function', nameGroup: 1 },
    { regex: /^class\s+(\w+)/m, type: 'class', nameGroup: 1 },
  ],
  rs: [
    { regex: /^(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/m, type: 'function', nameGroup: 1 },
    { regex: /^(?:pub\s+)?struct\s+(\w+)/m, type: 'struct', nameGroup: 1 },
    { regex: /^(?:pub\s+)?enum\s+(\w+)/m, type: 'enum', nameGroup: 1 },
    { regex: /^(?:pub\s+)?impl\s+(?:<[^>]*>\s*)?(\w+)/m, type: 'impl', nameGroup: 1 },
    { regex: /^(?:pub\s+)?trait\s+(\w+)/m, type: 'trait', nameGroup: 1 },
  ],
  go: [
    { regex: /^func\s+(?:\([^)]*\)\s*)?(\w+)/m, type: 'function', nameGroup: 1 },
    { regex: /^type\s+(\w+)\s+struct/m, type: 'struct', nameGroup: 1 },
    { regex: /^type\s+(\w+)\s+interface/m, type: 'interface', nameGroup: 1 },
  ],
  c: [
    { regex: /^(?:static\s+)?(?:inline\s+)?[\w*]+\s+(\w+)\s*\(/m, type: 'function', nameGroup: 1 },
    { regex: /^(?:typedef\s+)?struct\s+(\w+)/m, type: 'struct', nameGroup: 1 },
  ],
  cpp: [
    {
      regex: /^(?:static\s+)?(?:inline\s+)?(?:virtual\s+)?[\w*]+\s+(\w+)\s*\(/m,
      type: 'function',
      nameGroup: 1,
    },
    { regex: /^class\s+(\w+)/m, type: 'class', nameGroup: 1 },
    { regex: /^(?:typedef\s+)?struct\s+(\w+)/m, type: 'struct', nameGroup: 1 },
    { regex: /^namespace\s+(\w+)/m, type: 'namespace', nameGroup: 1 },
  ],
  cs: [
    {
      regex:
        /^(?:public|private|protected|internal)?\s*(?:static\s+|async\s+|virtual\s+|override\s+)*[\w<>[\]]+\s+(\w+)\s*\(/m,
      type: 'function',
      nameGroup: 1,
    },
    {
      regex:
        /^(?:public|private|protected|internal)?\s*(?:static\s+|sealed\s+|abstract\s+)*class\s+(\w+)/m,
      type: 'class',
      nameGroup: 1,
    },
    {
      regex: /^(?:public|private|protected|internal)?\s*interface\s+(\w+)/m,
      type: 'interface',
      nameGroup: 1,
    },
    {
      regex: /^(?:public|private|protected|internal)?\s*enum\s+(\w+)/m,
      type: 'enum',
      nameGroup: 1,
    },
    {
      regex: /^(?:public|private|protected|internal)?\s*struct\s+(\w+)/m,
      type: 'struct',
      nameGroup: 1,
    },
  ],
  rb: [
    { regex: /^def\s+(\w+)/m, type: 'function', nameGroup: 1 },
    { regex: /^class\s+(\w+)/m, type: 'class', nameGroup: 1 },
    { regex: /^module\s+(\w+)/m, type: 'module', nameGroup: 1 },
  ],
  java: [
    {
      regex:
        /^(?:public|private|protected)?\s*(?:static\s+|abstract\s+|final\s+|synchronized\s+)*[\w<>[\]]+\s+(\w+)\s*\(/m,
      type: 'function',
      nameGroup: 1,
    },
    {
      regex: /^(?:public|private|protected)?\s*(?:static\s+|abstract\s+|final\s+)*class\s+(\w+)/m,
      type: 'class',
      nameGroup: 1,
    },
    {
      regex: /^(?:public|private|protected)?\s*interface\s+(\w+)/m,
      type: 'interface',
      nameGroup: 1,
    },
    { regex: /^(?:public|private|protected)?\s*enum\s+(\w+)/m, type: 'enum', nameGroup: 1 },
  ],
  php: [
    { regex: /^function\s+(\w+)/m, type: 'function', nameGroup: 1 },
    { regex: /^(?:abstract\s+|final\s+)?class\s+(\w+)/m, type: 'class', nameGroup: 1 },
    { regex: /^interface\s+(\w+)/m, type: 'interface', nameGroup: 1 },
    { regex: /^trait\s+(\w+)/m, type: 'trait', nameGroup: 1 },
  ],
  swift: [
    {
      regex:
        /^(?:public|private|internal|open|fileprivate)?\s*(?:static\s+|class\s+|override\s+)*func\s+(\w+)/m,
      type: 'function',
      nameGroup: 1,
    },
    {
      regex: /^(?:public|private|internal|open|fileprivate)?\s*(?:final\s+)?class\s+(\w+)/m,
      type: 'class',
      nameGroup: 1,
    },
    { regex: /^(?:public|private|internal)?\s*protocol\s+(\w+)/m, type: 'protocol', nameGroup: 1 },
    { regex: /^(?:public|private|internal)?\s*struct\s+(\w+)/m, type: 'struct', nameGroup: 1 },
    { regex: /^(?:public|private|internal)?\s*enum\s+(\w+)/m, type: 'enum', nameGroup: 1 },
  ],
  kt: [
    {
      regex: /^(?:public|private|protected|internal)?\s*(?:suspend\s+)?fun\s+(?:<[^>]*>\s*)?(\w+)/m,
      type: 'function',
      nameGroup: 1,
    },
    {
      regex:
        /^(?:public|private|protected|internal)?\s*(?:data\s+|sealed\s+|abstract\s+|open\s+|inner\s+)*class\s+(\w+)/m,
      type: 'class',
      nameGroup: 1,
    },
    {
      regex: /^(?:public|private|protected|internal)?\s*interface\s+(\w+)/m,
      type: 'interface',
      nameGroup: 1,
    },
    {
      regex: /^(?:public|private|protected|internal)?\s*object\s+(\w+)/m,
      type: 'object',
      nameGroup: 1,
    },
    {
      regex: /^(?:public|private|protected|internal)?\s*enum\s+class\s+(\w+)/m,
      type: 'enum',
      nameGroup: 1,
    },
  ],
};

function getLanguageForFile(filePath: string): SupportedLanguage | undefined {
  const ext = path.extname(filePath).toLowerCase();
  return EXTENSION_TO_LANGUAGE[ext];
}

function extractDefinitions(
  content: string,
  filePath: string,
  language: SupportedLanguage
): CodeDefinition[] {
  const patterns = PATTERNS_BY_LANGUAGE[language];
  if (!patterns) return [];

  const definitions: CodeDefinition[] = [];

  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    const flags = pattern.regex.flags.includes('g')
      ? pattern.regex.flags
      : `${pattern.regex.flags}g`;
    const regex = new RegExp(pattern.regex.source, flags);
    while ((match = regex.exec(content)) !== null) {
      // Even global exec leaves lastIndex unchanged after a zero-length match.
      if (match[0].length === 0) regex.lastIndex++;
      const name = match[pattern.nameGroup];
      if (!name) continue;

      const beforeMatch = content.slice(0, match.index);
      const startLine = (beforeMatch.match(/\n/g) || []).length + 1;

      const afterMatchStart = content.slice(match.index);
      const braceCount = countBraces(afterMatchStart);
      let endLine = startLine;
      if (braceCount.open > 0) {
        let depth = 0;
        let foundFirst = false;
        for (let i = 0; i < afterMatchStart.length; i++) {
          const ch = afterMatchStart[i];
          if (ch === '{') {
            depth++;
            foundFirst = true;
          } else if (ch === '}') {
            depth--;
          }
          if (foundFirst && depth === 0) {
            const segment = afterMatchStart.slice(0, i + 1);
            endLine = startLine + (segment.match(/\n/g) || []).length;
            break;
          }
        }
      } else {
        const matchLineCount = match[0].split('\n').length;
        endLine = startLine + matchLineCount - 1;
      }

      definitions.push({
        name,
        filePath,
        startLine,
        endLine,
        type: pattern.type,
      });
    }
  }

  definitions.sort((a, b) => a.startLine - b.startLine);
  return deduplicateDefinitions(definitions);
}

function countBraces(text: string): { open: number; close: number } {
  let open = 0;
  let close = 0;
  let inString: string | null = null;
  let escaped = false;

  for (const ch of text) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (inString) {
      if (ch === inString) inString = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
      continue;
    }
    if (ch === '{') open++;
    else if (ch === '}') close++;
  }

  return { open, close };
}

function deduplicateDefinitions(definitions: CodeDefinition[]): CodeDefinition[] {
  const seen = new Map<string, CodeDefinition>();
  for (const def of definitions) {
    const key = `${def.name}:${def.type}:${def.startLine}`;
    if (!seen.has(key)) {
      seen.set(key, def);
    }
  }
  return [...seen.values()].sort((a, b) => a.startLine - b.startLine);
}

export class CodeParserService {
  async parseFile(filePath: string): Promise<CodeDefinition[]> {
    const language = getLanguageForFile(filePath);
    if (!language) return [];

    let content: string;
    try {
      if ((await fs.stat(filePath)).size > MAX_FILE_BYTES) return [];
      const buffer = await fs.readFile(filePath);
      // Check again in case the file grew between stat and readFile.
      if (buffer.byteLength > MAX_FILE_BYTES) return [];
      content = buffer.toString('utf8');
    } catch {
      return [];
    }

    return extractDefinitions(content, filePath, language);
  }

  async parseDirectory(dirPath: string, maxFiles = 50): Promise<ParseResult[]> {
    const files = await this.collectCodeFiles(dirPath, maxFiles);
    const results: ParseResult[] = [];

    for (const filePath of files) {
      const definitions = await this.parseFile(filePath);
      if (definitions.length > 0) {
        results.push({ filePath, definitions });
      }
    }

    return results;
  }

  getSupportedExtensions(): string[] {
    return [...SUPPORTED_EXTENSIONS];
  }

  private async collectCodeFiles(dirPath: string, maxFiles: number): Promise<string[]> {
    const files: string[] = [];
    const extensionSet = new Set(SUPPORTED_EXTENSIONS);

    const walk = async (currentDir: string): Promise<void> => {
      if (files.length >= maxFiles) return;

      let entries;
      try {
        entries = await fs.readdir(currentDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (files.length >= maxFiles) return;

        const fullPath = path.join(currentDir, entry.name);

        if (entry.isDirectory()) {
          if (
            entry.name.startsWith('.') ||
            entry.name === 'node_modules' ||
            entry.name === 'dist' ||
            entry.name === 'build' ||
            entry.name === '.git'
          ) {
            continue;
          }
          await walk(fullPath);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (extensionSet.has(ext)) {
            files.push(fullPath);
          }
        }
      }
    };

    await walk(dirPath);
    return files;
  }
}

export const codeParserService = new CodeParserService();
