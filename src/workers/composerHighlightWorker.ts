interface HighlightMessage {
  type: 'highlight';
  payload: {
    code: string;
    language?: string;
  };
}

interface HighlightToken {
  type:
    | 'keyword'
    | 'string'
    | 'comment'
    | 'number'
    | 'function'
    | 'operator'
    | 'punctuation'
    | 'type'
    | 'plain';
  value: string;
  start: number;
  end: number;
}

interface HighlightResponse {
  type: 'highlight-result';
  payload: {
    tokens: HighlightToken[];
    language: string;
  };
}

const KEYWORDS: Record<string, Set<string>> = {
  typescript: new Set([
    'const',
    'let',
    'var',
    'function',
    'return',
    'if',
    'else',
    'for',
    'while',
    'class',
    'interface',
    'type',
    'enum',
    'import',
    'export',
    'from',
    'default',
    'async',
    'await',
    'try',
    'catch',
    'throw',
    'new',
    'this',
    'super',
    'extends',
    'implements',
    'typeof',
    'instanceof',
    'void',
    'null',
    'undefined',
    'true',
    'false',
    'switch',
    'case',
    'break',
    'continue',
    'do',
    'in',
    'of',
    'yield',
    'readonly',
    'abstract',
    'private',
    'protected',
    'public',
    'static',
    'as',
    'is',
    'keyof',
    'never',
    'unknown',
    'any',
  ]),
  python: new Set([
    'def',
    'class',
    'return',
    'if',
    'elif',
    'else',
    'for',
    'while',
    'import',
    'from',
    'as',
    'try',
    'except',
    'finally',
    'raise',
    'with',
    'yield',
    'lambda',
    'pass',
    'break',
    'continue',
    'and',
    'or',
    'not',
    'is',
    'in',
    'True',
    'False',
    'None',
    'self',
    'global',
    'nonlocal',
    'assert',
    'del',
    'async',
    'await',
  ]),
  rust: new Set([
    'fn',
    'let',
    'mut',
    'const',
    'struct',
    'enum',
    'impl',
    'trait',
    'pub',
    'use',
    'mod',
    'crate',
    'self',
    'super',
    'return',
    'if',
    'else',
    'for',
    'while',
    'loop',
    'match',
    'where',
    'type',
    'as',
    'in',
    'ref',
    'move',
    'async',
    'await',
    'unsafe',
    'extern',
    'static',
    'dyn',
    'true',
    'false',
  ]),
  go: new Set([
    'func',
    'var',
    'const',
    'type',
    'struct',
    'interface',
    'map',
    'chan',
    'go',
    'select',
    'case',
    'default',
    'if',
    'else',
    'for',
    'range',
    'switch',
    'return',
    'defer',
    'panic',
    'recover',
    'import',
    'package',
    'nil',
    'true',
    'false',
    'make',
    'new',
    'len',
    'cap',
    'append',
  ]),
};

function detectLanguage(code: string, hint?: string): string {
  if (hint && KEYWORDS[hint]) return hint;
  if (code.includes('func ') && code.includes(':=')) return 'go';
  if (code.includes('fn ') && code.includes('let mut')) return 'rust';
  if (code.includes('def ') && (code.includes('self') || code.includes(': '))) return 'python';
  return 'typescript';
}

function tokenize(code: string, language: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const keywords = KEYWORDS[language] ?? KEYWORDS.typescript;
  let i = 0;

  while (i < code.length) {
    if (code[i] === '/' && code[i + 1] === '/') {
      const start = i;
      while (i < code.length && code[i] !== '\n') i++;
      tokens.push({ type: 'comment', value: code.slice(start, i), start, end: i });
      continue;
    }

    if (code[i] === '/' && code[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < code.length - 1 && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i += 2;
      tokens.push({ type: 'comment', value: code.slice(start, i), start, end: i });
      continue;
    }

    if (code[i] === '"' || code[i] === "'" || code[i] === '`') {
      const quote = code[i];
      const start = i;
      i++;
      while (i < code.length && code[i] !== quote) {
        if (code[i] === '\\') i++;
        i++;
      }
      i++;
      tokens.push({ type: 'string', value: code.slice(start, i), start, end: i });
      continue;
    }

    if (/\d/.test(code[i]) && (i === 0 || !/\w/.test(code[i - 1]))) {
      const start = i;
      while (i < code.length && /[\d.eExXa-fA-F_]/.test(code[i])) i++;
      tokens.push({ type: 'number', value: code.slice(start, i), start, end: i });
      continue;
    }

    if (/[a-zA-Z_$]/.test(code[i])) {
      const start = i;
      while (i < code.length && /[\w$]/.test(code[i])) i++;
      const word = code.slice(start, i);
      if (keywords.has(word)) {
        tokens.push({ type: 'keyword', value: word, start, end: i });
      } else if (code[i] === '(') {
        tokens.push({ type: 'function', value: word, start, end: i });
      } else if (word[0] === word[0].toUpperCase() && word[0] !== word[0].toLowerCase()) {
        tokens.push({ type: 'type', value: word, start, end: i });
      } else {
        tokens.push({ type: 'plain', value: word, start, end: i });
      }
      continue;
    }

    if (/[+\-*/%=<>!&|^~?:]/.test(code[i])) {
      const start = i;
      while (i < code.length && /[+\-*/%=<>!&|^~?:]/.test(code[i])) i++;
      tokens.push({ type: 'operator', value: code.slice(start, i), start, end: i });
      continue;
    }

    if (/[{}()\\[\\];,.]/.test(code[i])) {
      tokens.push({ type: 'punctuation', value: code[i], start: i, end: i + 1 });
      i++;
      continue;
    }

    tokens.push({ type: 'plain', value: code[i], start: i, end: i + 1 });
    i++;
  }

  return tokens;
}

self.onmessage = (event: MessageEvent<HighlightMessage>) => {
  if (event.data.type === 'highlight') {
    const { code, language: hint } = event.data.payload;
    const language = detectLanguage(code, hint);
    const tokens = tokenize(code, language);

    const response: HighlightResponse = {
      type: 'highlight-result',
      payload: { tokens, language },
    };
    self.postMessage(response);
  }
};
