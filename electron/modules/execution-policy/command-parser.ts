import type {
  CommandAmbiguity,
  CommandParseLimits,
  CommandParseResult,
  ParsedCommand,
  ParsedCommandSegment,
  ParsedExecutable,
  ParsedRedirect,
  ParsedSubstitution,
  StructuredCommandInput,
} from './types';

export const DEFAULT_COMMAND_PARSE_LIMITS = {
  maxLength: 64_000,
  maxTokens: 4_096,
  maxDepth: 16,
  maxSegments: 256,
} as const;

type SegmentOperator = ParsedCommandSegment['operator'];
type RedirectOperator = ParsedRedirect['operator'];

interface EffectiveLimits {
  maxLength: number;
  maxTokens: number;
  maxDepth: number;
  maxSegments: number;
}

interface WordToken {
  kind: 'word';
  value: string;
  raw: string;
  substitutions: ParsedSubstitution[];
  dynamic: boolean;
}

interface OperatorToken {
  kind: 'operator';
  value: SegmentOperator | RedirectOperator | '(' | ')';
}

type ShellToken = WordToken | OperatorToken;

interface ParseState {
  limits: EffectiveLimits;
  segments: ParsedCommandSegment[];
  executables: ParsedExecutable[];
  redirects: ParsedRedirect[];
  substitutions: ParsedSubstitution[];
  ambiguities: Set<CommandAmbiguity>;
  tokenCount: number;
  maxDepth: number;
}

class ParseFailure extends Error {
  constructor(
    readonly ruleId: string,
    message: string
  ) {
    super(message);
  }
}

const SEGMENT_OPERATORS = new Set<SegmentOperator>([';', 'newline', '&&', '||', '|', '&']);
const REDIRECT_OPERATORS = new Set<RedirectOperator>([
  '<',
  '<<',
  '<<<',
  '>',
  '>>',
  '<>',
  '>|',
  '>&',
  '<&',
  '&>',
  '&>>',
]);
const ASSIGNMENT_PATTERN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const SHELL_WRAPPERS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'fish',
  'pwsh',
  'powershell',
  'cmd',
]);
const PREFIX_WRAPPERS = new Set(['command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'timeout']);
const CONTROL_WORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'for',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  'select',
  'coproc',
]);
const INDIRECT_INTERPRETERS = new Map<string, ReadonlySet<string>>([
  ['python', new Set(['-c'])],
  ['python3', new Set(['-c'])],
  ['node', new Set(['-e', '--eval'])],
  ['perl', new Set(['-e'])],
  ['ruby', new Set(['-e'])],
]);
const AMBIGUITY_REASONS: Record<CommandAmbiguity, string> = {
  'unclosed-single-quote': 'Shell input contains an unclosed single quote.',
  'unclosed-double-quote': 'Shell input contains an unclosed double quote.',
  'unclosed-backtick': 'Shell input contains an unclosed backtick substitution.',
  'unclosed-substitution': 'Shell input contains an unclosed command substitution.',
  'unbalanced-grouping': 'Shell input contains unbalanced grouping.',
  'missing-redirect-target': 'Shell redirect has no target.',
  'dynamic-executable': 'Executable position depends on runtime expansion.',
  'dynamic-redirect-target': 'Redirect target depends on runtime expansion.',
  'unsupported-heredoc': 'Heredoc parsing is not supported by the bounded scanner.',
  'unsupported-control-flow': 'Shell control-flow syntax cannot be modeled completely.',
  'unsupported-function': 'Shell function definitions cannot be modeled completely.',
  'unsupported-eval': 'Dynamic eval execution cannot be modeled completely.',
  'unsupported-shell-dialect': 'Shell invocation uses an unsupported command dialect.',
  'unsupported-encoded-command': 'Encoded shell payloads cannot be inspected safely.',
  'unsupported-indirect-execution': 'Indirect interpreter execution cannot be inspected safely.',
  'unsupported-expansion': 'Shell expansion cannot be modeled completely.',
};

function effectiveLimits(limits: CommandParseLimits = {}): EffectiveLimits {
  return {
    maxLength: normalizeLimit(limits.maxLength, DEFAULT_COMMAND_PARSE_LIMITS.maxLength),
    maxTokens: normalizeLimit(limits.maxTokens, DEFAULT_COMMAND_PARSE_LIMITS.maxTokens),
    maxDepth: normalizeLimit(limits.maxDepth, DEFAULT_COMMAND_PARSE_LIMITS.maxDepth),
    maxSegments: normalizeLimit(limits.maxSegments, DEFAULT_COMMAND_PARSE_LIMITS.maxSegments),
  };
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  return value === undefined || !Number.isFinite(value) ? fallback : Math.max(0, Math.floor(value));
}

function pushToken(state: ParseState): void {
  state.tokenCount += 1;
  if (state.tokenCount > state.limits.maxTokens) {
    throw new ParseFailure('parser.limit.tokens', 'Command token count exceeds the parser limit.');
  }
}

function enterDepth(state: ParseState, depth: number): void {
  state.maxDepth = Math.max(state.maxDepth, depth);
  if (depth > state.limits.maxDepth) {
    throw new ParseFailure('parser.limit.depth', 'Command nesting exceeds the parser limit.');
  }
}

function addSegment(state: ParseState, segment: ParsedCommandSegment): void {
  state.segments.push(segment);
  if (state.segments.length > state.limits.maxSegments) {
    throw new ParseFailure(
      'parser.limit.segments',
      'Command segment count exceeds the parser limit.'
    );
  }
}

function executableName(command: string): string {
  const normalized = command.replaceAll('\\', '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  return base.replace(/\.(?:exe|cmd|bat|com)$/i, '').toLowerCase();
}

function redactDisplay(source: string): string {
  return source
    .replace(
      /\b([A-Za-z_][A-Za-z0-9_]*(?:TOKEN|PASSWORD|PASSWD|SECRET|CREDENTIAL|API_KEY)[A-Za-z0-9_]*)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s;|&]+)/gi,
      '$1=<redacted>'
    )
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1<redacted>@')
    .replace(
      /(--?(?:password|passwd|token|secret|api-key)(?:=|\s+))(?:"[^"]*"|'[^']*'|\S+)/gi,
      '$1<redacted>'
    );
}

function shellDisplayArg(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function createState(limits: EffectiveLimits): ParseState {
  return {
    limits,
    segments: [],
    executables: [],
    redirects: [],
    substitutions: [],
    ambiguities: new Set<CommandAmbiguity>(),
    tokenCount: 0,
    maxDepth: 0,
  };
}

function ambiguityFailure(state: ParseState): CommandParseResult | undefined {
  const ambiguity = state.ambiguities.values().next().value as CommandAmbiguity | undefined;
  if (!ambiguity) return undefined;
  return {
    ok: false,
    ruleId: `parser.ambiguity.${ambiguity}`,
    reason: AMBIGUITY_REASONS[ambiguity],
  };
}

function recordUnsupportedSyntax(source: string, state: ParseState): void {
  const compact = source.replace(/\s+/g, '');
  const forkBomb = /(?:^|[;&])([A-Za-z_:][A-Za-z0-9_:]*)\(\)\{\1\|\1&\};\1(?:[;&]|$)/.test(compact);
  if (
    !forkBomb &&
    /(?:^|[;&\n]\s*)(?:function\s+[A-Za-z_][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]*\s*\(\s*\)\s*\{)/.test(
      source
    )
  ) {
    state.ambiguities.add('unsupported-function');
  }
  if (!forkBomb && /(?:^|[;&\n]\s*)\{(?:\s|$)/.test(source)) {
    state.ambiguities.add('unsupported-control-flow');
  }
  if (/\$\(\(|(?:^|[^$])(?:<|>)\(/.test(source)) {
    state.ambiguities.add('unsupported-expansion');
  }
}

function readCommandSubstitution(
  source: string,
  start: number,
  baseDepth: number,
  state: ParseState
): { content: string; end: number; closed: boolean; depth: number } {
  let index = start + 2;
  let nesting = 1;
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let deepest = baseDepth + 1;
  enterDepth(state, deepest);

  while (index < source.length) {
    const character = source[index];
    if (escaped) {
      escaped = false;
      index += 1;
      continue;
    }
    if (character === '\\' && quote !== "'") {
      escaped = true;
      index += 1;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      index += 1;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      index += 1;
      continue;
    }
    if (character === '$' && source[index + 1] === '(') {
      nesting += 1;
      deepest = Math.max(deepest, baseDepth + nesting);
      enterDepth(state, baseDepth + nesting);
      index += 2;
      continue;
    }
    if (character === ')') {
      nesting -= 1;
      if (nesting === 0) {
        return {
          content: source.slice(start + 2, index),
          end: index + 1,
          closed: true,
          depth: deepest,
        };
      }
    }
    index += 1;
  }

  return {
    content: source.slice(start + 2),
    end: source.length,
    closed: false,
    depth: deepest,
  };
}

function readBacktickSubstitution(
  source: string,
  start: number,
  depth: number,
  state: ParseState
): { content: string; end: number; closed: boolean } {
  enterDepth(state, depth + 1);
  let index = start + 1;
  let escaped = false;
  while (index < source.length) {
    const character = source[index];
    if (escaped) {
      escaped = false;
    } else if (character === '\\') {
      escaped = true;
    } else if (character === '`') {
      return { content: source.slice(start + 1, index), end: index + 1, closed: true };
    }
    index += 1;
  }
  return { content: source.slice(start + 1), end: source.length, closed: false };
}

function tokenizeShell(source: string, depth: number, state: ParseState): ShellToken[] {
  const tokens: ShellToken[] = [];
  let raw = '';
  let value = '';
  let quote: "'" | '"' | null = null;
  let wordSubstitutions: ParsedSubstitution[] = [];
  let wordDynamic = false;
  let groupingDepth = depth;

  const flushWord = (): void => {
    if (!raw) return;
    if (
      /^(?:\/|~\/|\.\.?\/)/.test(value) &&
      value !== '/?' &&
      /[*?[]/.test(value) &&
      !/["']/.test(raw) &&
      !/\\[*?[]/.test(raw)
    ) {
      state.ambiguities.add('unsupported-expansion');
    }
    if (
      value.startsWith('/') &&
      /\{[^{}]+,[^{}]+\}\//.test(value) &&
      !/["']/.test(raw) &&
      !/\\\{/.test(raw)
    ) {
      state.ambiguities.add('unsupported-expansion');
    }
    tokens.push({
      kind: 'word',
      value,
      raw,
      substitutions: wordSubstitutions,
      dynamic: wordDynamic,
    });
    pushToken(state);
    raw = '';
    value = '';
    wordSubstitutions = [];
    wordDynamic = false;
  };

  const pushOperator = (operator: OperatorToken['value']): void => {
    flushWord();
    tokens.push({ kind: 'operator', value: operator });
    pushToken(state);
  };

  for (let index = 0; index < source.length;) {
    const character = source[index];

    if (character === '\\' && quote !== "'") {
      raw += character;
      if (index + 1 < source.length) {
        raw += source[index + 1];
        value += source[index + 1];
        index += 2;
      } else {
        state.ambiguities.add('dynamic-executable');
        index += 1;
      }
      continue;
    }

    if (quote === "'") {
      raw += character;
      if (character === "'") quote = null;
      else value += character;
      index += 1;
      continue;
    }

    if (character === '$' && source[index + 1] === '(') {
      const substitution = readCommandSubstitution(source, index, depth, state);
      const parsedSubstitution: ParsedSubstitution = {
        kind: 'command',
        source: substitution.content,
        depth: depth + 1,
      };
      state.substitutions.push(parsedSubstitution);
      wordSubstitutions.push(parsedSubstitution);
      wordDynamic = true;
      raw += source.slice(index, substitution.end);
      value += source.slice(index, substitution.end);
      if (!substitution.closed) state.ambiguities.add('unclosed-substitution');
      index = substitution.end;
      continue;
    }

    if (character === '`') {
      const substitution = readBacktickSubstitution(source, index, depth, state);
      const parsedSubstitution: ParsedSubstitution = {
        kind: 'backtick',
        source: substitution.content,
        depth: depth + 1,
      };
      state.substitutions.push(parsedSubstitution);
      wordSubstitutions.push(parsedSubstitution);
      wordDynamic = true;
      raw += source.slice(index, substitution.end);
      value += source.slice(index, substitution.end);
      if (!substitution.closed) state.ambiguities.add('unclosed-backtick');
      index = substitution.end;
      continue;
    }

    if (character === '"') {
      raw += character;
      quote = quote === '"' ? null : '"';
      index += 1;
      continue;
    }

    if (!quote && character === "'") {
      raw += character;
      quote = "'";
      index += 1;
      continue;
    }

    if (!quote && /\s/.test(character)) {
      flushWord();
      if (character === '\n') pushOperator('newline');
      index += 1;
      continue;
    }

    if (!quote) {
      const three = source.slice(index, index + 3);
      const two = source.slice(index, index + 2);
      if (three === '&>>') {
        pushOperator('&>>');
        index += 3;
        continue;
      }
      if (three === '<<<') {
        pushOperator('<<<');
        index += 3;
        continue;
      }
      if (
        two === '&&' ||
        two === '||' ||
        two === '>>' ||
        two === '<<' ||
        two === '<>' ||
        two === '>|' ||
        two === '>&' ||
        two === '<&' ||
        two === '&>'
      ) {
        pushOperator(two as OperatorToken['value']);
        index += 2;
        continue;
      }
      if (
        character === ';' ||
        character === '|' ||
        character === '&' ||
        character === '<' ||
        character === '>'
      ) {
        pushOperator(character as OperatorToken['value']);
        index += 1;
        continue;
      }
      if (character === '(' || character === ')') {
        pushOperator(character);
        groupingDepth += character === '(' ? 1 : -1;
        if (groupingDepth < depth) {
          state.ambiguities.add('unbalanced-grouping');
          groupingDepth = depth;
        }
        enterDepth(state, groupingDepth);
        index += 1;
        continue;
      }
    }

    if (character === '$') wordDynamic = true;

    raw += character;
    value += character;
    index += 1;
  }

  flushWord();
  if (quote === "'") state.ambiguities.add('unclosed-single-quote');
  if (quote === '"') state.ambiguities.add('unclosed-double-quote');
  if (groupingDepth !== depth) state.ambiguities.add('unbalanced-grouping');
  return tokens;
}

interface ShellInspection {
  payloadIndex?: number;
  ambiguity?: CommandAmbiguity;
}

function inspectShellInvocation(
  words: readonly WordToken[],
  commandIndex: number,
  commandName: string,
  allowStdinPayload: boolean
): ShellInspection {
  if (!SHELL_WRAPPERS.has(commandName)) return {};
  const args = words.slice(commandIndex + 1).map((word) => word.value);
  const lowerArgs = args.map((argument) => argument.toLowerCase());
  if (args.some((argument) => ['--help', '--version', '-version', '/?'].includes(argument))) {
    return {};
  }
  if (commandName === 'pwsh' || commandName === 'powershell') {
    if (
      lowerArgs.some((argument) =>
        ['-encodedcommand', '-enc', '-encodedarguments', '-ea'].includes(argument)
      )
    ) {
      return { ambiguity: 'unsupported-encoded-command' };
    }
    const marker = lowerArgs.findIndex((argument) => argument === '-command' || argument === '-c');
    if (marker >= 0 && args[marker + 1] !== undefined) {
      return { payloadIndex: commandIndex + marker + 2 };
    }
    return { ambiguity: 'unsupported-shell-dialect' };
  }
  if (commandName === 'cmd') {
    if (lowerArgs.includes('/k')) return { ambiguity: 'unsupported-shell-dialect' };
    const marker = lowerArgs.indexOf('/c');
    if (marker >= 0 && args[marker + 1] !== undefined) {
      return { payloadIndex: commandIndex + marker + 2 };
    }
    return { ambiguity: 'unsupported-shell-dialect' };
  }

  const marker = args.findIndex(
    (argument) => argument === '-c' || (/^-[^-]*c[^-]*$/.test(argument) && argument.length > 1)
  );
  if (marker >= 0 && args[marker + 1] !== undefined) {
    return { payloadIndex: commandIndex + marker + 2 };
  }
  if (allowStdinPayload && args.length === 0) return {};
  return { ambiguity: 'unsupported-shell-dialect' };
}

function commandIndexAfterEnv(words: readonly WordToken[], start: number): number | undefined {
  let index = start;
  while (index < words.length) {
    const value = words[index].value;
    if (ASSIGNMENT_PATTERN.test(value)) {
      index += 1;
      continue;
    }
    if (['-u', '--unset', '-C', '--chdir'].includes(value)) {
      index += 2;
      continue;
    }
    if (value === '--') return index + 1 < words.length ? index + 1 : undefined;
    if (value.startsWith('-')) {
      index += 1;
      continue;
    }
    return index;
  }
  return undefined;
}

function commandIndexAfterSudo(words: readonly WordToken[], start: number): number | undefined {
  const valueOptions = new Set([
    '-u',
    '--user',
    '-g',
    '--group',
    '-h',
    '--host',
    '-p',
    '--prompt',
    '-C',
    '--close-from',
    '-r',
    '--role',
    '-t',
    '--type',
    '-D',
    '--chdir',
  ]);
  let index = start;
  while (index < words.length) {
    const value = words[index].value;
    if (value === '--') return index + 1 < words.length ? index + 1 : undefined;
    if (valueOptions.has(value)) {
      index += 2;
      continue;
    }
    if (/^--(?:user|group|host|prompt|close-from|role|type|chdir)=/.test(value)) {
      index += 1;
      continue;
    }
    if (/^-[ughpCrtD].+/.test(value) || value.startsWith('-')) {
      index += 1;
      continue;
    }
    return index;
  }
  return undefined;
}

function commandIndexAfterPrefixWrapper(
  words: readonly WordToken[],
  start: number,
  wrapperName: string
): number | undefined {
  let index = start;
  if (wrapperName === 'timeout') {
    while (index < words.length) {
      const value = words[index].value;
      if (['-k', '--kill-after', '-s', '--signal'].includes(value)) {
        index += 2;
        continue;
      }
      if (value.startsWith('-')) {
        index += 1;
        continue;
      }
      return index + 1 < words.length ? index + 1 : undefined;
    }
    return undefined;
  }
  while (index < words.length) {
    const value = words[index].value;
    if (value === '--') return index + 1 < words.length ? index + 1 : undefined;
    if (wrapperName === 'command' && ['-v', '-V'].includes(value)) return undefined;
    if (wrapperName === 'time' && ['-f', '--format', '-o', '--output'].includes(value)) {
      index += 2;
      continue;
    }
    if (wrapperName === 'exec' && ['-a'].includes(value)) {
      index += 2;
      continue;
    }
    if (wrapperName === 'nice' && ['-n', '--adjustment'].includes(value)) {
      index += 2;
      continue;
    }
    if (wrapperName === 'nice' && value.startsWith('--adjustment=')) {
      index += 1;
      continue;
    }
    if (value.startsWith('-')) {
      index += 1;
      continue;
    }
    return index;
  }
  return index < words.length ? index : undefined;
}

function commandIndexAfterWrapper(
  words: readonly WordToken[],
  commandIndex: number,
  commandName: string
): number | undefined {
  if (commandName === 'env') return commandIndexAfterEnv(words, commandIndex + 1);
  if (commandName === 'sudo') return commandIndexAfterSudo(words, commandIndex + 1);
  if (PREFIX_WRAPPERS.has(commandName)) {
    return commandIndexAfterPrefixWrapper(words, commandIndex + 1, commandName);
  }
  return undefined;
}

function addExecutable(
  state: ParseState,
  words: readonly WordToken[],
  commandIndex: number,
  segmentIndex: number,
  wrapper = false
): ParsedExecutable {
  const command = words[commandIndex].value;
  if (!command || words[commandIndex].dynamic) state.ambiguities.add('dynamic-executable');
  const executable: ParsedExecutable = {
    name: executableName(command),
    path: command,
    argv: words.slice(commandIndex).map((token) => token.value),
    segmentIndex,
    ...(wrapper ? { wrapper: true } : {}),
  };
  state.executables.push(executable);
  return executable;
}

function walkCommandChain(
  words: readonly WordToken[],
  commandIndex: number,
  segmentIndex: number,
  depth: number,
  state: ParseState,
  allowStdinPayload: boolean
): Set<ParsedSubstitution> {
  const consumedSubstitutions = new Set<ParsedSubstitution>();
  let currentIndex: number | undefined = commandIndex;
  let wrapped = false;

  while (currentIndex !== undefined && currentIndex < words.length) {
    const executable = addExecutable(state, words, currentIndex, segmentIndex, wrapped);
    const name = executable.name;
    if (CONTROL_WORDS.has(name)) state.ambiguities.add('unsupported-control-flow');
    if (name === 'eval') state.ambiguities.add('unsupported-eval');
    if (['source', '.', 'xargs', 'parallel'].includes(name)) {
      state.ambiguities.add('unsupported-indirect-execution');
    }
    if (
      name === 'find' &&
      executable.argv
        .slice(1)
        .some((argument) => ['-exec', '-execdir', '-ok', '-okdir'].includes(argument))
    ) {
      state.ambiguities.add('unsupported-indirect-execution');
    }
    const interpreterFlags = INDIRECT_INTERPRETERS.get(name);
    if (
      interpreterFlags &&
      executable.argv.slice(1).some((argument) => interpreterFlags.has(argument))
    ) {
      state.ambiguities.add('unsupported-indirect-execution');
    }

    if (SHELL_WRAPPERS.has(name)) {
      const inspection = inspectShellInvocation(words, currentIndex, name, allowStdinPayload);
      if (inspection.ambiguity) state.ambiguities.add(inspection.ambiguity);
      if (inspection.payloadIndex !== undefined) {
        const payload = words[inspection.payloadIndex];
        if (!payload) {
          state.ambiguities.add('unsupported-shell-dialect');
        } else {
          for (const substitution of payload.substitutions) {
            consumedSubstitutions.add(substitution);
          }
          parseShell(payload.value, depth + 1, state);
        }
      }
      return consumedSubstitutions;
    }

    const nextIndex = commandIndexAfterWrapper(words, currentIndex, name);
    if (nextIndex === undefined) return consumedSubstitutions;
    currentIndex = nextIndex;
    wrapped = true;
  }
  return consumedSubstitutions;
}

function processSegmentTokens(
  segmentTokens: readonly ShellToken[],
  operator: SegmentOperator,
  depth: number,
  state: ParseState
): void {
  const words: WordToken[] = [];
  let fileDescriptor: number | undefined;

  for (let index = 0; index < segmentTokens.length; index += 1) {
    const token = segmentTokens[index];
    if (token.kind === 'word') {
      words.push(token);
      continue;
    }
    if (!REDIRECT_OPERATORS.has(token.value as RedirectOperator)) continue;

    const redirectOperator = token.value as RedirectOperator;
    if (redirectOperator === '<<') state.ambiguities.add('unsupported-heredoc');

    const previous = words.at(-1);
    if (previous && /^\d+$/.test(previous.value) && segmentTokens[index - 1] === previous) {
      fileDescriptor = Number(previous.value);
      words.pop();
    }
    const target = segmentTokens[index + 1];
    if (!target || target.kind !== 'word') {
      state.ambiguities.add('missing-redirect-target');
      continue;
    }
    if (
      target.dynamic ||
      ((redirectOperator === '>&' || redirectOperator === '<&') &&
        !/^(?:\d+|-)$/.test(target.value))
    ) {
      state.ambiguities.add('dynamic-redirect-target');
    }
    state.redirects.push({
      operator: redirectOperator,
      target: target.value,
      ...(fileDescriptor === undefined ? {} : { fileDescriptor }),
    });
    fileDescriptor = undefined;
    index += 1;
  }

  if (words.length === 0) return;
  const assignments: Record<string, string> = {};
  let commandIndex = 0;
  while (commandIndex < words.length) {
    const assignment = ASSIGNMENT_PATTERN.exec(words[commandIndex].value);
    if (!assignment) break;
    assignments[assignment[1]] = assignment[2];
    commandIndex += 1;
  }
  while (commandIndex < words.length && words[commandIndex].value === '!') {
    commandIndex += 1;
  }
  if (commandIndex >= words.length) return;

  const segmentIndex = state.segments.length;
  addSegment(state, {
    operator,
    source: segmentTokens
      .map((token) => (token.kind === 'word' ? token.raw : token.value))
      .join(' ')
      .trim(),
    argv: words.map((token) => token.value),
    assignments,
  });

  const payloadSubstitutions = walkCommandChain(
    words,
    commandIndex,
    segmentIndex,
    depth,
    state,
    operator === '|'
  );
  for (const word of words) {
    for (const substitution of word.substitutions) {
      if (!payloadSubstitutions.has(substitution))
        parseShell(substitution.source, depth + 1, state);
    }
  }
}

function parseShell(source: string, depth: number, state: ParseState): void {
  enterDepth(state, depth);
  recordUnsupportedSyntax(source, state);
  const tokens = tokenizeShell(source, depth, state);
  let segmentTokens: ShellToken[] = [];
  let pendingOperator: SegmentOperator = 'start';

  const flushSegment = (): void => {
    if (segmentTokens.length > 0)
      processSegmentTokens(segmentTokens, pendingOperator, depth, state);
    segmentTokens = [];
  };

  for (const token of tokens) {
    if (token.kind === 'operator' && SEGMENT_OPERATORS.has(token.value as SegmentOperator)) {
      flushSegment();
      pendingOperator = token.value as SegmentOperator;
      continue;
    }
    if (token.kind === 'operator' && (token.value === '(' || token.value === ')')) continue;
    segmentTokens.push(token);
  }
  flushSegment();
}

function parseStructured(
  input: StructuredCommandInput,
  limits: EffectiveLimits
): CommandParseResult {
  if (typeof input.command !== 'string' || input.command.trim() === '') {
    return { ok: false, ruleId: 'parser.invalid.input', reason: 'Structured command is empty.' };
  }
  const args = input.args ?? [];
  if (!Array.isArray(args) || args.some((argument) => typeof argument !== 'string')) {
    return {
      ok: false,
      ruleId: 'parser.invalid.input',
      reason: 'Structured arguments must be strings.',
    };
  }
  const argv = [input.command, ...args];
  const display = argv.map(shellDisplayArg).join(' ');
  if (display.length > limits.maxLength) {
    return {
      ok: false,
      ruleId: 'parser.limit.length',
      reason: 'Command length exceeds the parser limit.',
    };
  }
  if (argv.length > limits.maxTokens) {
    return {
      ok: false,
      ruleId: 'parser.limit.tokens',
      reason: 'Command token count exceeds the parser limit.',
    };
  }
  if (limits.maxSegments < 1) {
    return {
      ok: false,
      ruleId: 'parser.limit.segments',
      reason: 'Command segment count exceeds the parser limit.',
    };
  }
  const state = createState(limits);
  state.tokenCount = argv.length;
  const words: WordToken[] = argv.map((value) => ({
    kind: 'word',
    value,
    raw: shellDisplayArg(value),
    substitutions: [],
    dynamic: false,
  }));
  addSegment(state, { operator: 'start', source: display, argv, assignments: {} });
  walkCommandChain(words, 0, 0, 0, state, false);
  const failed = ambiguityFailure(state);
  if (failed) return failed;
  const command: ParsedCommand = {
    sourceKind: 'structured',
    source: display,
    display,
    redactedDisplay: redactDisplay(display),
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    argv,
    segments: state.segments,
    executables: state.executables,
    redirects: state.redirects,
    substitutions: state.substitutions,
    ambiguities: [],
    tokenCount: state.tokenCount,
    maxDepth: state.maxDepth,
  };
  return { ok: true, command };
}

export function parseCommandInput(
  input: string | StructuredCommandInput,
  limits: CommandParseLimits = {}
): CommandParseResult {
  const bounded = effectiveLimits(limits);
  if (typeof input !== 'string') {
    try {
      return parseStructured(input, bounded);
    } catch (error) {
      if (error instanceof ParseFailure) {
        return { ok: false, ruleId: error.ruleId, reason: error.message };
      }
      throw error;
    }
  }
  if (input.length > bounded.maxLength) {
    return {
      ok: false,
      ruleId: 'parser.limit.length',
      reason: 'Command length exceeds the parser limit.',
    };
  }
  if (input.trim() === '') {
    return { ok: false, ruleId: 'parser.invalid.input', reason: 'Shell command is empty.' };
  }

  const state = createState(bounded);
  try {
    parseShell(input, 0, state);
    const failed = ambiguityFailure(state);
    if (failed) return failed;
    const command: ParsedCommand = {
      sourceKind: 'shell',
      source: input,
      display: input,
      redactedDisplay: redactDisplay(input),
      segments: state.segments,
      executables: state.executables,
      redirects: state.redirects,
      substitutions: state.substitutions,
      ambiguities: [],
      tokenCount: state.tokenCount,
      maxDepth: state.maxDepth,
    };
    return { ok: true, command };
  } catch (error) {
    if (error instanceof ParseFailure) {
      return { ok: false, ruleId: error.ruleId, reason: error.message };
    }
    throw error;
  }
}
