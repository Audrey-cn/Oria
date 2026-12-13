#!/usr/bin/env node
/** Zero-dependency, read-only audit of product copy. No code is evaluated. */
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MANIFEST_PATH = fileURLToPath(
  new URL('../config/brand.manifest.json', import.meta.url)
);
export const ALLOWED_PROVIDER_TERMS = Object.freeze([
  'OpenAI',
  'Anthropic',
  'Claude',
  'DeepSeek',
  'Qwen',
  'Gemini',
  'GPT-4',
  'GPT-4o',
  'GPT-5',
  'o1',
  'o3',
  'o4',
]);
export const ALLOWED_CATALOG_TERMS = Object.freeze(['Codex', 'Codex CLI', 'ChatGPT']);
export const INTERNAL_SANITIZER_POLICY_PATHS = Object.freeze([
  'src/shared/brand.ts',
  'electron/shared/brand.ts',
]);
// These paths permit external service/catalog labels, never legacy product copy.
export const PROVIDER_CATALOG_PATH_PATTERNS = Object.freeze([
  /(?:^|\/)provider-catalog\//i,
  /(?:^|\/)features\/model-management\//i,
  /(?:^|\/)oriaCoreProfileCatalog\.[cm]?[jt]sx?$/i,
  /(?:^|\/)(?:providerCatalog|modelCatalogIdentity|modelCatalog|providerConfig)\.[cm]?[jt]sx?$/i,
  /(?:^|\/)model-catalog\//i,
]);
// Exact external-tool labels, scoped to the surfaces that select/import them.
// Other copy in these same files is still audited as product branding.
const EXTERNAL_TOOL_COPY = Object.freeze({
  'src/widgets/settings-shell/model/local-connector-sources.ts': /^(?:Codex|Hermes)$/,
  'src/widgets/onboarding/onboardingCopy.ts':
    /^(?:Oria 可自动路由本机已有的 Codex、Claude Code 等 CLI 进行任务分工，适合复杂工程、日常编码和快速文本等场景。|Oria automatically routes tasks across your local Codex, Claude Code, and other CLIs for complex engineering, daily coding, and quick text work\.)$/,
  'src/widgets/onboarding/migrationImporters.ts':
    /^(?:Codex CLI|Import Codex CLI instructions and configuration\.|导入 Codex CLI 指令和配置。)$/,
  'src/features/mcp-config/ui/McpServerManager.tsx': /^(?:Import from Codex|从 Codex 导入)$/,
  'src/widgets/composer/model/advisoryMention.ts': /^Codex$/,
  'src/modules/chat-shell/components/AdvisoryRunCard.tsx': /^Codex$/,
});
export const README_ATTRIBUTION_HEADINGS = Object.freeze([
  'license',
  'licensing',
  'legal',
  'attribution',
  'acknowledgements',
  'acknowledgments',
  'third-party notices',
  'third party notices',
]);
export const SOURCE_ROOTS = Object.freeze([
  'src',
  'electron/app',
  'electron/ipc',
  'electron/services',
]);
// Backend messages reach the renderer too. Expand module coverage explicitly so
// unrelated runtime adapters and compatibility policy data are not treated as UI.
export const ELECTRON_COPY_FILES = Object.freeze([
  'electron/modules/companion-window/oria-core-quick-message.ts',
  'electron/modules/companion-window/ipc.ts',
  'electron/modules/companion-window/window.ts',
  'electron/modules/bot-task-runner/oria-core-adapter.ts',
  'electron/modules/oria-engine/ipc-profile-handlers.ts',
  'electron/modules/oria-engine/ipc-archive-handlers.ts',
  'electron/modules/oria-engine/ops-runner.ts',
  'electron/modules/oria-engine/prompt-attachments.ts',
  'electron/modules/oria-engine/service-models.ts',
  'electron/modules/oria-engine/window-below.ts',
  'electron/modules/worktree/oria-core-ipc.ts',
  'electron/modules/terminal/ipc.ts',
  'electron/modules/cli-agent-bot/oria-core-provider.ts',
  'electron/modules/oria-engine/instance-upgrade.py',
  'electron/modules/oria-engine/service-parsers.ts',
  'electron/modules/oria-engine/service-turn-controls.ts',
  'electron/modules/oria-engine/advanced-config.ts',
  'electron/modules/oria-engine/rest-client.ts',
  'electron/modules/oria-engine/service.ts',
  'electron/modules/oria-engine/agentCompatBridge.ts',
  'electron/modules/agent-bridge/sub-agent/ipc.ts',
]);
export const IGNORED_DIRECTORY_NAMES = Object.freeze([
  'node_modules',
  'runtime',
  'tools',
  'tests',
  '__tests__',
  '__mocks__',
  'fixtures',
  'test',
  'config',
  'coverage',
  'dist',
  'out',
  'dev',
  '.git',
  '.agent-briefs',
]);

const normalize = (file) => file.replaceAll('\\', '/');
const sourceExtension = /\.[cm]?[jt]sx?$|\.json$|\.html?$/i;
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let manifestCache;
let manifestPatterns = [];

function canonicalTerms() {
  if (manifestCache) return manifestCache;
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  // Accept the manifest's two common spellings, while keeping its source canonical.
  const values =
    manifest.forbiddenUserFacingTerms ??
    manifest.forbiddenTerms ??
    manifest.forbidden_terms ??
    manifest.forbiddenBrands ??
    manifest.forbidden;
  const terms = Array.isArray(values)
    ? values.map((entry) => (typeof entry === 'string' ? entry : entry.term))
    : [];
  if (!terms.length || terms.some((term) => typeof term !== 'string' || !term.trim())) {
    throw new Error('Brand manifest must contain a nonempty forbiddenUserFacingTerms array.');
  }
  const patterns = (manifest.forbiddenUserFacingPatterns ?? []).map((entry) => {
    if (!entry || typeof entry.pattern !== 'string')
      throw new Error('Invalid forbiddenUserFacingPatterns entry.');
    const flags = [...new Set(`${entry.flags ?? 'i'}g`)].join('');
    return new RegExp(entry.pattern, flags);
  });
  manifestPatterns = patterns;
  manifestCache = [...new Set(terms)].sort((a, b) => b.length - a.length);
  return manifestCache;
}

function location(text, index, file, lineOffset = 0, term = '') {
  const before = text.slice(0, index);
  const lineStart = before.lastIndexOf('\n') + 1;
  const next = text.indexOf('\n', index);
  return {
    file: normalize(file),
    line: before.split('\n').length + lineOffset,
    column: index - lineStart + 1,
    term,
    excerpt: text
      .slice(lineStart, next < 0 ? text.length : next)
      .replace(/\r$/, '')
      .trim()
      .slice(0, 240),
  };
}

/** Pure text scan. lineOffset is zero-based; line/column diagnostics are one-based. */
export function scanBrandTerms(
  text,
  { filePath = '', lineOffset = 0, allowProviderTerms = false } = {}
) {
  text = String(text);
  const terms = canonicalTerms();
  const expression = new RegExp(
    `(?<![A-Za-z0-9_])(?:${[...new Set(terms)]
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp)
      .join('|')})(?![A-Za-z0-9_])`,
    'giu'
  );
  const leaks = [];
  const matches = [expression, ...manifestPatterns].flatMap((pattern) => [
    ...text.matchAll(new RegExp(pattern.source, pattern.flags)),
  ]);
  matches.sort((a, b) => a.index - b.index || b[0].length - a[0].length);
  let previousEnd = -1;
  for (const match of matches) {
    if (match.index < previousEnd || !match[0]) continue;
    previousEnd = match.index + match[0].length;
    const term = match[0];
    // Hyphenated model IDs are identifiers, not the standalone Codex brand.
    if (
      /^codex$/i.test(term) &&
      /[\w-]/.test(text[match.index + term.length] ?? '') &&
      text[match.index + term.length] === '-'
    )
      continue;
    if (/^codex$/i.test(term) && text[match.index - 1] === '-') continue;
    if (allowProviderTerms && /^(?:codex(?: cli)?|chatgpt)$/i.test(term)) {
      const context = text.slice(Math.max(0, match.index - 40), match.index + term.length + 40);
      if (
        !/(?:welcome\s+to|about|launch|open|this|our)\s+(?:the\s+)?(?:codex|chatgpt)|(?:codex|chatgpt)\s+(?:desktop|app|shell|workbench)\b/i.test(
          context
        )
      )
        continue;
    }
    leaks.push(location(text, match.index, filePath, lineOffset, term));
  }
  return leaks;
}

/** A small JS/TS/JSX lexer. Offsets always address original, unmodified source. */
function lex(text) {
  const tokens = [];
  let cursor = 0;
  const add = (type, start, end, extra = {}) =>
    tokens.push({ type, start, end, value: text.slice(start, end), ...extra });
  const quoted = (quote) => {
    const start = cursor++;
    while (cursor < text.length) {
      if (text[cursor] === '\\') {
        cursor += 2;
        continue;
      }
      if (text[cursor++] === quote) break;
    }
    add('string', start, cursor, {
      ranges: [{ start: start + 1, end: text[cursor - 1] === quote ? cursor - 1 : cursor }],
    });
  };
  const template = () => {
    const start = cursor++;
    let segment = cursor;
    const ranges = [];
    while (cursor < text.length) {
      if (text[cursor] === '\\') {
        cursor += 2;
        continue;
      }
      if (text[cursor] === '`') {
        ranges.push({ start: segment, end: cursor });
        cursor++;
        break;
      }
      if (text[cursor] === '$' && text[cursor + 1] === '{') {
        ranges.push({ start: segment, end: cursor });
        cursor += 2;
        code(true);
        segment = cursor;
        continue;
      }
      cursor++;
    }
    if (cursor >= text.length && text[cursor - 1] !== '`')
      ranges.push({ start: segment, end: cursor });
    add('template', start, cursor, { ranges });
  };
  const jsx = () => {
    cursor++; // opening <
    while (cursor < text.length) {
      if (text[cursor] === '"' || text[cursor] === "'") {
        const attribute = /([\w:-]+)\s*=\s*$/.exec(text.slice(Math.max(0, cursor - 150), cursor));
        quoted(text[cursor]);
        if (attribute) tokens.at(-1).jsxAttribute = attribute[1];
        continue;
      }
      if (text[cursor] === '{') {
        const attribute = /([\w:-]+)\s*=\s*$/.exec(text.slice(Math.max(0, cursor - 150), cursor));
        const first = tokens.length;
        cursor++;
        code(true);
        if (attribute)
          for (let index = first; index < tokens.length; index++)
            tokens[index].jsxAttribute = attribute[1];
        continue;
      }
      if (text[cursor] === '/' && text[cursor + 1] === '>') {
        cursor += 2;
        return;
      }
      if (text[cursor++] === '>') break;
    }
    while (cursor < text.length) {
      if (text.startsWith('</', cursor)) {
        const end = text.indexOf('>', cursor + 2);
        cursor = end < 0 ? text.length : end + 1;
        return;
      }
      if (text[cursor] === '<') {
        jsx();
        continue;
      }
      if (text[cursor] === '{') {
        cursor++;
        code(true);
        continue;
      }
      const start = cursor;
      while (cursor < text.length && text[cursor] !== '<' && text[cursor] !== '{') cursor++;
      if (cursor > start) add('jsxText', start, cursor, { ranges: [{ start, end: cursor }] });
    }
  };
  const code = (stopAtBrace = false) => {
    let braces = 0;
    while (cursor < text.length) {
      const start = cursor;
      const char = text[cursor];
      if (/\s/.test(char)) {
        cursor++;
        continue;
      }
      if (char === '}' && stopAtBrace && braces === 0) {
        cursor++;
        return;
      }
      if (text.startsWith('//', cursor)) {
        cursor = text.indexOf('\n', cursor + 2);
        if (cursor < 0) cursor = text.length;
        continue;
      }
      if (text.startsWith('/*', cursor)) {
        const end = text.indexOf('*/', cursor + 2);
        cursor = end < 0 ? text.length : end + 2;
        continue;
      }
      if (char === '"' || char === "'") {
        quoted(char);
        continue;
      }
      if (char === '`') {
        template();
        continue;
      }
      const tag = char === '<' && /^<(?:[A-Za-z][\w.:-]*(?=[\s/>])|>)/.exec(text.slice(cursor));
      // A matching closing tag distinguishes JSX from TypeScript generic arguments.
      if (
        tag &&
        (text.slice(cursor, cursor + 350).includes('/>') ||
          text.slice(cursor).includes(tag[0] === '<>' ? '</>' : `</${tag[0].slice(1)}`))
      ) {
        jsx();
        continue;
      }
      if (/[\p{L}_$]/u.test(char)) {
        cursor++;
        while (cursor < text.length && /[\p{L}\p{N}_$]/u.test(text[cursor])) cursor++;
        add('identifier', start, cursor);
        continue;
      }
      // Skip regular expression literals after expression-opening punctuation.
      if (char === '/' && /^(?:[=(,:;!&|?{}[]|return|=>)$/.test(tokens.at(-1)?.value ?? '=')) {
        cursor++;
        let bracket = false;
        while (cursor < text.length && text[cursor] !== '\n') {
          if (text[cursor] === '\\') {
            cursor += 2;
            continue;
          }
          if (text[cursor] === '[') bracket = true;
          if (text[cursor] === ']') bracket = false;
          if (text[cursor++] === '/' && !bracket) break;
        }
        while (/[a-z]/i.test(text[cursor] ?? '') && cursor < text.length) cursor++;
        add('regex', start, cursor);
        continue;
      }
      if (char === '{') braces++;
      if (char === '}') braces--;
      cursor++;
      add('punct', start, cursor);
    }
  };
  code();
  return tokens.sort((a, b) => a.start - b.start || a.end - b.end);
}

const DISPLAY_KEY =
  /(?:^|[-_.])(?:title|label|name|description|message|text|content|body|soul|placeholder|tooltip|help|copy|caption|summary|prompt|greeting|subtitle|heading|alt|aria-label|defaultMessage|displayName|productName)(?:$|[-_.])|(?:Title|Label|Message|Text|Copy|Soul|SOUL|Description|Placeholder|Tooltip|Prompt|Greeting|Caption|Summary)$/;
const TECHNICAL_KEY =
  /^(?:id|key|type|kind|channel|event|method|command|commandId|authCommand|appId|className|class|testId|data-[\w-]+|aria-describedby|aria-labelledby|role|nameSpace|namespace|storageKey|path|file|filename|url|href|src|icon|modelId|providerId|scope|module|moduleName|import|export|code)$/i;
const LOG_CALL =
  /(?:console|logger|log|debug|logService)\s*\.\s*(?:log|warn|error|info|debug|trace)\s*\([^;{}]*$/i;
const TECHNICAL_CALL =
  /(?:\b(?:invoke|send|emit|on|once|off|removeListener|addEventListener|removeEventListener|getItem|setItem|removeItem|require|import|join|resolve|joinPath|createElement)|\b(?:ipcRenderer|ipcMain)\s*\.\s*\w+)\s*\(\s*$/;

function inPathCall(tokens, index) {
  let depth = 0;
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const token = tokens[cursor];
    if (token.value === ')') depth++;
    else if (token.value === '(') {
      if (depth) {
        depth--;
        continue;
      }
      const method = tokens[cursor - 1]?.value;
      const owner = tokens[cursor - 3]?.value;
      if (method === 'setPath' && owner === 'app') return true;
      if (/^(?:join|resolve|joinPath)$/.test(method ?? '') && tokens[cursor - 2]?.value !== '.')
        return true;
      if (
        /^(?:join|resolve|normalize|dirname|basename)$/.test(method ?? '') &&
        /^(?:path|pathPosix|pathWin32|posix|win32)$/.test(owner ?? '')
      )
        return true;
    } else if (depth === 0 && /^[;{}]$/.test(token.value)) break;
  }
  return false;
}

function sanitizerAliasBounds(text, filePath, tokens) {
  if (!INTERNAL_SANITIZER_POLICY_PATHS.includes(normalize(filePath))) return null;
  const declaration = /\bconst\s+replacements\b[^=;]*=\s*\[/.exec(text);
  if (!declaration) return null;
  const start = declaration.index + declaration[0].lastIndexOf('[');
  let depth = 0;
  for (const token of tokens) {
    if (token.start < start) continue;
    if (token.value === '[') depth++;
    if (token.value === ']' && --depth === 0) return { start, end: token.end };
  }
  return null;
}

function technicalText(value) {
  const trimmed = value.trim();
  if (!trimmed) return true;
  // URLs, paths, translation keys, channels, and snake/camel-case IDs.
  return (
    // Gateway authentication headers are wire protocol outside display fields.
    /^X-Hermes-(?:Gateway-Ticket|Session-Token)$/.test(trimmed) ||
    /^(?:[a-z][a-z0-9+.-]*:\/\/|[.~]?[\\/]|[A-Za-z]:[\\/])/i.test(trimmed) ||
    /^[\w@.~{}$*:-]*(?:[\\/]|\.[a-z])[\w@.~{}$*:\\/-]*$/i.test(trimmed) ||
    /^[a-z][\w-]*(?::[\w.-]+)+$/.test(trimmed) ||
    /^[a-z][\w-]*(?::[\w.-]+)*:$/.test(trimmed) ||
    /^[a-z][a-z\d]*(?:[A-Z][\w]*|_[a-z\d_]+)$/.test(trimmed) ||
    /^[a-z][a-z\d-]*$/.test(trimmed)
  );
}

// Exact incoming messages from tui_gateway/user_messages.py. The formatter
// matches these against saved history, then returns separate localized copy.
const GATEWAY_ERROR_INPUTS = new Map([
  ['Hermes could not start the assistant for this session. Details: ', 'INIT_PREFIX'],
  [
    '. Check the model and provider with /model, or run `hermes setup` in a terminal to reconfigure.',
    'INIT_HINT',
  ],
  [
    '. Wait for the other process to release the lock (or exit it — check for a running dashboard or background hermes process), then retry.',
    'LOCK_HINT',
  ],
  [
    'Hermes could not start the assistant for this session, so your message was not run. Reopen the session (or start a new one with /new) and send it again.',
    'MISSING_AGENT',
  ],
  [
    'Hermes is still starting this session (loading tools), so this command could not run yet. Wait for the status bar to show ready and try again.',
    'STILL_STARTING',
  ],
  ['The disk is full, so Hermes could not save the turn', 'title'],
  ['Hermes hit an internal error while running this turn', 'title'],
  [
    'Start the local model server (Hermes desktop app, or `hermes model` → Local models), or switch with /model.',
    'hint',
  ],
]);

function isGatewayErrorInput(token, before, next) {
  if (token.type !== 'string') return false;
  const name = GATEWAY_ERROR_INPUTS.get(token.value.slice(1, -1));
  if (!name) return false;
  if (name === 'title' || name === 'hint') {
    return (
      (next?.value === ')' || next?.value === '&') &&
      /(?:\bif\s*\(|&&)\s*(title|hint)\s*===\s*$/.exec(before)?.[1] === name
    );
  }
  return next?.value === ';' && /(?:^|\n)const\s+(\w+)\s*=\s*$/.exec(before)?.[1] === name;
}

function sourceRanges(text, filePath) {
  const tokens = lex(text);
  const aliasBounds = sanitizerAliasBounds(text, filePath, tokens);
  const ranges = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token.ranges) continue;
    if (token.type === 'jsxText') {
      ranges.push(...token.ranges);
      continue;
    }
    const before = text.slice(Math.max(0, token.start - 350), token.start);
    const previous = tokens[index - 1];
    const next = tokens[index + 1];
    if (
      filePath === 'src/shared/lib/oria-core/gatewayTurnErrors.ts' &&
      isGatewayErrorInput(token, before, next)
    )
      continue;
    if (/<style\b[^>]*>\s*\{\s*$/.test(before)) continue;
    if (token.jsxAttribute && TECHNICAL_KEY.test(token.jsxAttribute)) continue;
    // Only the search-pattern element of this named sanitizer table is policy data.
    if (
      aliasBounds &&
      token.start > aliasBounds.start &&
      token.end < aliasBounds.end &&
      previous?.value === '[' &&
      next?.value === ','
    )
      continue;
    // Object keys, imports/re-exports, and import attributes are technical syntax.
    if (
      next?.value === ':' &&
      token.type === 'string' &&
      (!previous || /^[{,]$/.test(previous.value))
    )
      continue;
    if (
      /\b(?:from|import|export)\s*$/.test(before) ||
      TECHNICAL_CALL.test(before) ||
      LOG_CALL.test(before)
    )
      continue;
    if (inPathCall(tokens, index)) continue;
    if (/\btype\s+\w+[^;{}]*=[^;{}]*$/.test(before)) continue;
    // A literal union in an interface/property declaration is a type, not copy.
    if (next?.value === '|' && tokens[index + 2]?.value !== '|') continue;
    let key = token.jsxAttribute ?? '';
    const attribute = /([\w:-]+)\s*=\s*(?:\{[^{}]*)?$/.exec(before);
    if (token.jsxAttribute) key = token.jsxAttribute;
    else if (attribute) key = attribute[1];
    else if (previous?.value === ':' || previous?.value === '=') {
      key = tokens[index - 2]?.value.replace(/^['"]|['"]$/g, '') ?? '';
    }
    if (TECHNICAL_KEY.test(key)) continue;
    // Interpolations complete identifiers such as `hermes-project:${profile}`.
    const value = token.ranges.map(({ start, end }) => text.slice(start, end)).join('value');
    if (/^(?:\[data-[\w-]+\]|[.#][a-z][\w-]*)$/.test(value.trim())) continue;
    if (technicalText(value) && !DISPLAY_KEY.test(key)) continue;
    if (/^[a-z][a-z\d]*(?:-[a-z\d]+)+$/.test(value.trim()) && !/^new-cc$/i.test(value.trim()))
      continue;
    // Even display properties may hold a translation key or a runtime path.
    if (
      /^(?:[a-z][\w]*\.)+[\w.-]+$/.test(value.trim()) ||
      /^(?:runtime|resources|src|electron)[\\/]/.test(value.trim())
    )
      continue;
    ranges.push(...token.ranges);
  }
  return ranges
    .filter(({ start, end }) => end > start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

function markdownRanges(text) {
  const excluded = [];
  let fence = null;
  let offset = 0;
  let legalSection = false;
  for (const line of text.split(/(?<=\n)/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line);
    if (marker) {
      excluded.push({ start: offset, end: offset + line.length });
      fence = fence ? null : marker[1][0];
    } else if (fence) excluded.push({ start: offset, end: offset + line.length });
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line.trim());
    if (heading)
      legalSection = README_ATTRIBUTION_HEADINGS.some((name) =>
        heading[1].toLowerCase().includes(name)
      );
    if (
      (legalSection &&
        /\b(?:upstream|bundled|third-party|copyright|attribution|provenance)\b/i.test(line) &&
        /\b(?:MIT|copyright|licens(?:e|ed|ing)|attribution|provenance)\b/i.test(
          text.slice(
            offset,
            text.indexOf('\n\n', offset) < 0 ? offset + 600 : text.indexOf('\n\n', offset)
          )
        )) ||
      /^\s*(?:[>*-]\s*)?copyright\s*(?:\(c\)|©|\d)/i.test(line)
    ) {
      const end = text.indexOf('\n\n', offset);
      excluded.push({ start: offset, end: end < 0 ? text.length : end });
    }
    offset += line.length;
  }
  for (const expression of [
    /`+[^`\n]*`+/g,
    /https?:\/\/[^\s<>\])]+/g,
    /\]\([^\n)]*\)/g,
    /<!--[^]*?-->/g,
  ]) {
    for (const match of text.matchAll(expression))
      excluded.push({ start: match.index, end: match.index + match[0].length });
  }
  // A displayed source path is technical documentation, even when used as a link label.
  for (const match of text.matchAll(/\[([^\]\n]+)\]\([^\n)]*\)/g)) {
    if (technicalText(match[1]) && /[\\/]/.test(match[1]))
      excluded.push({ start: match.index + 1, end: match.index + 1 + match[1].length });
  }
  return complementRanges(text.length, excluded);
}

function complementRanges(length, excluded) {
  const ranges = [];
  let start = 0;
  for (const range of excluded.sort((a, b) => a.start - b.start)) {
    if (range.start > start) ranges.push({ start, end: range.start });
    start = Math.max(start, range.end);
  }
  if (start < length) ranges.push({ start, end: length });
  return ranges;
}

function htmlRanges(text) {
  const excluded = [...text.matchAll(/<!--[^]*?-->|<(script|style)\b[^>]*>[^]*?<\/\1\s*>/gi)].map(
    (match) => ({ start: match.index, end: match.index + match[0].length })
  );
  const ranges = [];
  for (const chunk of complementRanges(text.length, excluded)) {
    const part = text.slice(chunk.start, chunk.end);
    for (const match of part.matchAll(
      />([^<]+)|\b(?:title|alt|aria-label|placeholder|content)\s*=\s*(["'])(.*?)\2/gis
    )) {
      const value = match[1] ?? match[3];
      const start = chunk.start + match.index + match[0].indexOf(value);
      ranges.push({ start, end: start + value.length });
    }
  }
  return ranges;
}

function packageRanges(text) {
  JSON.parse(text); // Fail closed on invalid metadata instead of silently passing.
  const tokens = lex(text);
  let index = 0;
  const ranges = [];
  const metadata = (path) => {
    if (path.length === 1)
      return /^(?:name|description|productName|displayName|title|homepage)$/.test(path[0]);
    if (path[0] !== 'build') return false;
    return (
      /^(?:productName|description|title|synopsis|copyright|menuCategory)$/.test(path.at(-1)) ||
      (path.includes('extendInfo') && /UsageDescription$/.test(path.at(-1)))
    );
  };
  const value = (path) => {
    const token = tokens[index++];
    if (!token) return;
    if (token.value === '{') {
      while (tokens[index]?.value !== '}' && index < tokens.length) {
        const key = JSON.parse(tokens[index++].value);
        index++;
        value([...path, key]);
        if (tokens[index]?.value === ',') index++;
      }
      index++;
    } else if (token.value === '[') {
      let item = 0;
      while (tokens[index]?.value !== ']' && index < tokens.length) {
        value([...path, String(item++)]);
        if (tokens[index]?.value === ',') index++;
      }
      index++;
    } else if (token.type === 'string' && metadata(path)) ranges.push(...token.ranges);
    else if (/^[\d-]/.test(token.value)) {
      // The lexer splits numeric literals; consume through the JSON delimiter.
      while (tokens[index] && !/^[,}\]]$/.test(tokens[index].value)) index++;
    }
  };
  value([]);
  return ranges;
}

/** Display text contents only, preserving comments, keys, imports and interpolation code. */
export function getUserFacingTextRanges(text, filePath = '') {
  filePath = normalize(filePath);
  // This Python bridge reports a stable error code followed by display copy.
  // Do not feed Python comments/docstrings/imports through the JS lexer.
  if (filePath === 'electron/modules/oria-engine/instance-upgrade.py') {
    return [
      ...text.matchAll(
        /\bHistoryImportError\(\s*['"][A-Z_]+['"]\s*,\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/g
      ),
    ].map((match) => {
      const start = match.index + match[0].length - match[2].length - 1;
      return { start, end: start + match[2].length };
    });
  }
  if (basename(filePath) === 'package.json') return packageRanges(text);
  if (/\.md$/i.test(filePath)) return markdownRanges(text);
  if (/\.html?$/i.test(filePath)) return htmlRanges(text);
  return sourceRanges(text, filePath);
}

/** Scan source strings and visible JSX, with locations in the original source. */
export function scanUserFacingBrandLeaks(text, filePath = '', options = {}) {
  const catalog = PROVIDER_CATALOG_PATH_PATTERNS.some((pattern) =>
    pattern.test(normalize(filePath))
  );
  const leaks = [];
  for (const { start, end } of getUserFacingTextRanges(text, filePath)) {
    const content = text.slice(start, end);
    if (EXTERNAL_TOOL_COPY[normalize(filePath)]?.test(content.trim())) continue;
    const technicalSpans = [
      ...content.matchAll(
        /(?:[\w.~@-]+[\\/][\w.@~:{}$\\/-]+|\bhermes[-:][\w.:-]+|@hermes:[\w.-]+|\bhermes\s+(?:photon\s+(?:setup|telemetry(?:\s+on\|off)?)|gateway\s+setup)\b|\bCodex App Server\b)/g
      ),
    ];
    const surrounding = text.slice(Math.max(0, start - 250), Math.min(text.length, end + 250));
    const external =
      options.allowProviderTerms ??
      (catalog &&
        /\b(?:providers?|models?|catalog|oauth|accounts?|openai|subscription|credentials?|auth|cli)\b/i.test(
          surrounding
        ));
    for (const leak of scanBrandTerms(content, { filePath, allowProviderTerms: external })) {
      const lines = content.split('\n');
      let local = 0;
      for (let line = 1; line < leak.line; line++) local += lines[line - 1].length + 1;
      const position = local + leak.column - 1;
      if (
        technicalSpans.some(
          (span) => position >= span.index && position < span.index + span[0].length
        )
      )
        continue;
      leaks.push(
        location(
          text,
          start + local + leak.column - 1,
          filePath,
          options.lineOffset ?? 0,
          leak.term
        )
      );
    }
  }
  const seen = new Set();
  return leaks
    .filter((leak) => {
      const key = `${leak.line}:${leak.column}:${leak.term}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.line - b.line || a.column - b.column);
}

function shouldScanFile(file) {
  const name = basename(file);
  return (
    sourceExtension.test(file) &&
    !/(?:^|[.-])(?:test|spec|config|stories|d)\.[cm]?[jt]sx?$/i.test(name) &&
    !/\.generated\./i.test(name)
  );
}

/** Synchronous and deterministic; missing optional roots are fine, symlinks never followed. */
export function auditBrandHygiene(rootDir) {
  canonicalTerms();
  const root = resolve(rootDir);
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new Error('Audit root must be a real directory.');
  const files = new Set();
  const visit = (file, discoverCopy = false) => {
    const absolute = join(root, file);
    let stat;
    try {
      stat = lstatSync(absolute);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      if (IGNORED_DIRECTORY_NAMES.includes(basename(file))) return;
      for (const entry of readdirSync(absolute).sort()) visit(`${file}/${entry}`, discoverCopy);
    } else if (
      stat.isFile() &&
      (shouldScanFile(file) || ELECTRON_COPY_FILES.includes(normalize(file)))
    ) {
      if (
        !discoverCopy ||
        /(?:^|\/)(?:i18n|locales?|localizations?|copy|strings?)(?:\/|\.)|(?:copy|strings)\.[cm]?[jt]sx?$/i.test(
          file
        )
      )
        files.add(normalize(file));
    }
  };
  for (const file of ['index.html', 'package.json', 'README.md']) {
    const absolute = join(root, file);
    try {
      if (lstatSync(absolute).isFile()) files.add(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  for (const directory of SOURCE_ROOTS) visit(directory);
  for (const file of ELECTRON_COPY_FILES) visit(file);
  visit('electron', true);
  // Localized copy can live beside renderer/electron rather than under them.
  for (const directory of ['locales', 'i18n']) visit(directory);
  visit('resources', true);
  const leaks = [];
  let filesScanned = 0;
  for (const file of [...files].sort()) {
    // Check every ancestor to avoid following a symlinked production root.
    const parts = file.split('/');
    if (
      parts.some((_, index) => lstatSync(join(root, ...parts.slice(0, index + 1))).isSymbolicLink())
    )
      continue;
    const text = readFileSync(join(root, file), 'utf8');
    if (text.includes('\0')) continue;
    filesScanned++;
    leaks.push(...scanUserFacingBrandLeaks(text, file));
  }
  return { filesScanned, leaks };
}

function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(
      'Usage: node tools/verify-brand-hygiene.mjs [--report] [--root DIRECTORY]\n\nAudits user-facing product copy. Strict mode fails on leaks; --report lists leaks and succeeds. Errors always fail.'
    );
    return;
  }
  let report = false;
  let root = fileURLToPath(new URL('../', import.meta.url));
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--report') report = true;
    else if (args[index] === '--root' && args[index + 1]) root = resolve(args[++index]);
    else throw new Error(`Unknown or incomplete argument: ${args[index]}`);
  }
  const { filesScanned, leaks } = auditBrandHygiene(root);
  if (!leaks.length) {
    console.log(`Brand hygiene passed: ${filesScanned} files scanned, 0 leaks`);
    return;
  }
  let file;
  for (const leak of leaks) {
    if (leak.file !== file) {
      file = leak.file;
      console.log(`${file}:`);
    }
    console.log(`  ${leak.line}:${leak.column} ${leak.term} — ${leak.excerpt}`);
  }
  console.log(
    `Brand hygiene ${report ? 'report' : 'failed'}: ${filesScanned} files scanned, ${leaks.length} leaks`
  );
  if (!report) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Brand hygiene error: ${error.message}`);
    process.exitCode = 1;
  }
}
