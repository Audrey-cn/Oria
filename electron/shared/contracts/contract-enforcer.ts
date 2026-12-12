import { basename, dirname, isAbsolute, resolve, sep } from 'path';
import { realpathSync } from 'fs';
import type { WorkspaceContract } from './types';

export interface WorkspaceContractDecision {
  allowed: boolean;
  reason?: string;
}

const READ_TOOL_PATTERN = /read|list|search|grep|glob|find|cat|view/i;
const WRITE_TOOL_PATTERN = /write|edit|patch|create|restore|delete|remove|rename|move|mkdir|touch/i;
const SHELL_TOOL_PATTERN = /shell|bash|terminal|command|exec|run/i;
const DELEGATION_TOOLS = new Set(['runSubagent', 'runSubagentTeam', 'delegate_batch']);
const PATH_KEYS = new Set([
  'path',
  'filePath',
  'relativePath',
  'targetPath',
  'cwd',
  'rootPath',
  'file_paths',
  'paths',
  'screenshot_out_file',
  'output_dir',
  'destination_root',
  'files',
  'dir',
  'debug_image_out',
  'image_path',
]);
const FILE_PATH_COMMANDS = new Set([
  'cat',
  'cp',
  'file',
  'find',
  'grep',
  'head',
  'less',
  'ls',
  'more',
  'mv',
  'open',
  'readlink',
  'rg',
  'rm',
  'rmdir',
  'sed',
  'stat',
  'tail',
  'touch',
  'tree',
]);
const SYSTEM_COMMAND_NAMES = new Set([
  'awk',
  'bash',
  'cat',
  'cmake',
  'command',
  'cp',
  'curl',
  'dash',
  'env',
  'find',
  'git',
  'grep',
  'java',
  'ls',
  'make',
  'mkdir',
  'mv',
  'node',
  'npm',
  'npx',
  'pnpm',
  'python',
  'python3',
  'rm',
  'sed',
  'sh',
  'sudo',
  'tar',
  'unzip',
  'zsh',
  'zip',
]);

type CommandInvocation =
  { kind: 'shell'; command: string } | { kind: 'argv'; command: string; args: string[] };

interface CommandNormalization {
  invocations: CommandInvocation[];
  error?: string;
}

interface ShellToken {
  type: 'word' | 'operator';
  value: string;
}

interface DynamicScript {
  commandName: string;
  script: string;
}

const CONTROL_OPERATORS = new Set([';', '&&', '||', '|', '&', '\n']);
const DYNAMIC_SCRIPT_COMMANDS = new Set([
  'bash',
  'dash',
  'node',
  'perl',
  'python',
  'python3',
  'ruby',
  'sh',
  'zsh',
]);
const DYNAMIC_SCRIPT_FLAGS = new Set(['-c', '--command', '-e', '--eval']);

export function enforceWorkspaceContract(
  contract: WorkspaceContract,
  toolName: string,
  input: unknown = {}
): WorkspaceContractDecision {
  if (!isAllowedTool(contract, toolName)) {
    return { allowed: false, reason: `Tool is not allowed by workspace contract: ${toolName}` };
  }

  const inputRecord = isRecord(input) ? input : undefined;
  const toolKind = inferToolKind(toolName, input);
  const workingDir =
    typeof inputRecord?.cwd === 'string' && inputRecord.cwd.trim()
      ? inputRecord.cwd.trim()
      : contract.projectRoot;

  if (toolKind === 'shell') {
    const cwdDecision = validatePath(contract, workingDir, contract.projectRoot, 'read');
    if (!cwdDecision.allowed) {
      return { allowed: false, reason: `Shell cwd is outside project root: ${workingDir}` };
    }

    const normalized = normalizeCommandInvocations(input);
    if (normalized.error) return { allowed: false, reason: normalized.error };
    for (const invocation of normalized.invocations) {
      const commandDecision = validateCommandInvocation(contract, invocation, workingDir);
      if (!commandDecision.allowed) return commandDecision;
    }
  }

  const paths = extractInputPaths(input);
  for (const pathValue of paths) {
    const decision = validatePath(contract, pathValue, workingDir, toolKind);
    if (!decision.allowed) return decision;
  }

  return { allowed: true };
}

function isAllowedTool(contract: WorkspaceContract, toolName: string): boolean {
  return contract.allowedTools.some(
    (allowedTool) =>
      allowedTool === toolName ||
      ((allowedTool.endsWith('.*') || allowedTool.endsWith('_*')) &&
        toolName.startsWith(allowedTool.slice(0, -1)))
  );
}

function inferToolKind(toolName: string, input: unknown): 'read' | 'write' | 'shell' {
  // Delegation tools may start with "run", but their input is task metadata rather
  // than a shell command. Each child action is still checked at its own tool boundary.
  if (DELEGATION_TOOLS.has(toolName)) return 'read';
  if (SHELL_TOOL_PATTERN.test(toolName) || hasCommandInput(input)) return 'shell';
  if (WRITE_TOOL_PATTERN.test(toolName)) return 'write';
  if (READ_TOOL_PATTERN.test(toolName)) return 'read';
  return 'read';
}

function hasCommandInput(input: unknown): boolean {
  if (typeof input === 'string') return true;
  if (!isRecord(input)) return false;
  return typeof input.command === 'string' || typeof input.cmd === 'string' || 'commands' in input;
}

function normalizeCommandInvocations(input: unknown): CommandNormalization {
  const invocations: CommandInvocation[] = [];

  const visit = (value: unknown): string | undefined => {
    if (typeof value === 'string') {
      if (!value.trim()) return 'Shell command must not be empty.';
      invocations.push({ kind: 'shell', command: value });
      return undefined;
    }

    if (Array.isArray(value)) {
      if (value.length === 0) return 'Shell command list must not be empty.';
      for (const item of value) {
        const error = visit(item);
        if (error) return error;
      }
      return undefined;
    }

    if (!isRecord(value)) return 'Shell command input must contain a command string.';

    if ('commands' in value) return visit(value.commands);

    const command = typeof value.command === 'string' ? value.command : value.cmd;
    if (typeof command !== 'string' || !command.trim()) {
      return 'Shell command input must contain a command string.';
    }

    if ('args' in value) {
      if (!Array.isArray(value.args) || value.args.some((arg) => typeof arg !== 'string')) {
        return 'Structured shell command args must be an array of strings.';
      }
      invocations.push({ kind: 'argv', command, args: value.args });
      return undefined;
    }

    invocations.push({ kind: 'shell', command });
    return undefined;
  };

  const error = visit(input);
  if (error) return { invocations: [], error };
  if (invocations.length === 0) {
    return { invocations: [], error: 'Shell command input must contain at least one command.' };
  }
  return { invocations };
}

function validateCommandInvocation(
  contract: WorkspaceContract,
  invocation: CommandInvocation,
  workingDir: string
): WorkspaceContractDecision {
  if (invocation.kind === 'argv') {
    const command = invocation.command.trim();
    if (!command) return { allowed: false, reason: 'Structured shell command is empty.' };
    const commandName = basenameCommand(command);
    if (commandName === 'cd' || commandName === 'pushd') {
      return { allowed: false, reason: 'Structured shell commands cannot change directories.' };
    }
    const commandDecision = validateCommandExecutable(contract, command, commandName, workingDir);
    if (!commandDecision.allowed) return commandDecision;
    for (const arg of invocation.args) {
      const decision = validateCommandArgument(contract, arg, workingDir, {
        forcePath: false,
        fileCommand: FILE_PATH_COMMANDS.has(commandName),
      });
      if (!decision.allowed) return decision;
    }
    const dynamicScript = extractDynamicScript([command, ...invocation.args], 0);
    if (dynamicScript !== null) {
      const scriptDecision = validateDynamicScript(contract, dynamicScript, workingDir);
      if (!scriptDecision.allowed) return scriptDecision;
    }
    return { allowed: true };
  }

  const tokens = lexShellCommand(invocation.command);
  if ('error' in tokens) return { allowed: false, reason: tokens.error };

  let logicalCwd = workingDir;
  let segment: ShellToken[] = [];
  const validateSegment = (): WorkspaceContractDecision => {
    if (segment.length === 0) return { allowed: true };
    const decision = validateShellSegment(contract, segment, logicalCwd);
    if (decision.nextCwd) logicalCwd = decision.nextCwd;
    return decision;
  };

  for (const token of tokens) {
    if (token.type === 'operator' && CONTROL_OPERATORS.has(token.value)) {
      const decision = validateSegment();
      if (!decision.allowed) return decision;
      segment = [];
    } else {
      segment.push(token);
    }
  }

  return validateSegment();
}

interface SegmentDecision extends WorkspaceContractDecision {
  nextCwd?: string;
}

/** Flags that negate the meaning of the next path-like argument. */
const NEGATION_FLAGS = new Set(['-not', '!', '-exclude', '--exclude', '--exclude-from']);

function validateShellSegment(
  contract: WorkspaceContract,
  tokens: ShellToken[],
  workingDir: string
): SegmentDecision {
  const words = tokens.filter((token) => token.type === 'word').map((token) => token.value);
  if (words.length === 0) return { allowed: true };

  let commandIndex = 0;
  while (commandIndex < words.length && isShellAssignment(words[commandIndex])) commandIndex += 1;
  if (commandIndex >= words.length) return { allowed: true };

  const commandName = basenameCommand(words[commandIndex]);
  const fileCommand = FILE_PATH_COMMANDS.has(commandName);
  const commandDecision = validateCommandExecutable(
    contract,
    words[commandIndex],
    commandName,
    workingDir
  );
  if (!commandDecision.allowed) return commandDecision;
  let nextCwd: string | undefined;
  const cdTarget =
    commandName === 'cd' || commandName === 'pushd' ? findCdTarget(words, commandIndex) : undefined;
  if (commandName === 'cd' || commandName === 'pushd') {
    if (!cdTarget) {
      return { allowed: false, reason: 'Directory-changing commands require a workspace path.' };
    }
    const cdDecision = validateCommandArgument(contract, cdTarget, workingDir, {
      forcePath: true,
      fileCommand: true,
    });
    if (!cdDecision.allowed) return cdDecision;
    nextCwd = normalizePath(cdTarget, workingDir);
  }

  let redirectTarget = false;
  let skipNextPath = false;
  for (const token of tokens) {
    if (token.type === 'operator') {
      redirectTarget = token.value.startsWith('>') || token.value.startsWith('<');
      continue;
    }
    if (token.value === words[commandIndex]) continue;
    if (redirectTarget) {
      const redirectDecision = validateCommandArgument(contract, token.value, workingDir, {
        forcePath: true,
        fileCommand: true,
      });
      if (!redirectDecision.allowed) return redirectDecision;
      redirectTarget = false;
      continue;
    }
    if (token.value === '--') continue;

    // Skip the path argument that follows a negation/exclusion flag — it
    // describes what to AVOID, not what to access.
    if (skipNextPath) {
      skipNextPath = false;
      continue;
    }
    if (NEGATION_FLAGS.has(token.value)) {
      skipNextPath = true;
      continue;
    }

    const optionValue = optionPathValue(token.value);
    const decision = validateCommandArgument(contract, optionValue ?? token.value, workingDir, {
      forcePath: Boolean(optionValue),
      fileCommand,
    });
    if (!decision.allowed) return decision;
  }

  // Catch absolute paths embedded in scripts passed to `sh -c`, Python, etc.
  for (const embedded of extractEmbeddedAbsolutePaths(words.slice(commandIndex + 1).join(' '))) {
    const decision = validatePath(contract, embedded, workingDir, 'read');
    if (!decision.allowed) return decision;
  }

  const dynamicScript = extractDynamicScript(words, commandIndex);
  if (dynamicScript !== null) {
    const scriptDecision = validateDynamicScript(contract, dynamicScript, workingDir);
    if (!scriptDecision.allowed) return scriptDecision;
  }

  return { allowed: true, nextCwd };
}

function lexShellCommand(command: string): ShellToken[] | { error: string } {
  const tokens: ShellToken[] = [];
  let buffer = '';
  let quote: "'" | '"' | null = null;

  const pushWord = (): void => {
    if (buffer) tokens.push({ type: 'word', value: buffer });
    buffer = '';
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];
    if (quote) {
      if (char === quote) {
        quote = null;
      } else if (char === '\\' && quote === '"' && next) {
        buffer += next;
        index += 1;
      } else {
        buffer += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === '`' || (char === '$' && next === '(')) {
      return { error: 'Shell command contains unsupported command substitution.' };
    }
    if (char === '\\' && next) {
      buffer += next;
      index += 1;
      continue;
    }
    if (/\s/.test(char)) {
      pushWord();
      if (char === '\n') tokens.push({ type: 'operator', value: '\n' });
      continue;
    }
    if (char === ';' || char === '|' || char === '&') {
      pushWord();
      const operator =
        char === '&' && next === '&' ? '&&' : char === '|' && next === '|' ? '||' : char;
      tokens.push({ type: 'operator', value: operator });
      if (operator.length === 2) index += 1;
      continue;
    }
    if (char === '>' || char === '<') {
      pushWord();
      const operator = next === char ? `${char}${char}` : char;
      tokens.push({ type: 'operator', value: operator });
      if (operator.length === 2) index += 1;
      continue;
    }
    if (char === '(' || char === ')' || char === '{' || char === '}') {
      return { error: 'Shell command contains unsupported grouping syntax.' };
    }
    buffer += char;
  }

  if (quote) return { error: 'Shell command contains an unterminated quote.' };
  pushWord();
  return tokens;
}

function validateCommandArgument(
  contract: WorkspaceContract,
  rawValue: string,
  workingDir: string,
  options: { forcePath: boolean; fileCommand: boolean }
): WorkspaceContractDecision {
  let value = rawValue.trim().replace(/^['"]|['"]$/g, '');
  if (!value || value === '--') return { allowed: true };
  const unwrapped = unwrapPathArgument(value);
  value = unwrapped.value;
  if (/^file:\/\//i.test(value)) {
    return { allowed: false, reason: 'Shell commands cannot access file:// URLs.' };
  }
  if (unwrapped.localReference && /^(?:https?|ssh|git):\/\//i.test(value)) {
    return { allowed: false, reason: 'At-prefixed command arguments must be local paths.' };
  }
  if (
    (!unwrapped.localReference && /^(?:https?|ssh|git):\/\//i.test(value)) ||
    (!unwrapped.localReference && /^[^/\\\s]+@[^/\\\s]+:/.test(value))
  ) {
    return { allowed: true };
  }
  if (isSafeSpecialPath(value)) {
    return { allowed: true };
  }

  value = value.replace(/(?:\$PWD|\$\{PWD\}|%CD%)/g, workingDir);
  if (hasUnresolvedHomeReference(value) || hasUnresolvedEnvironmentReference(value)) {
    return {
      allowed: false,
      reason: `Command contains an unresolved path expression: ${rawValue}`,
    };
  }
  const normalizedValue = value;
  if (
    !options.forcePath &&
    !options.fileCommand &&
    !isPathCandidate(contract, normalizedValue, workingDir)
  ) {
    return { allowed: true };
  }
  return validatePath(contract, normalizedValue, workingDir, 'read');
}

function unwrapPathArgument(value: string): { value: string; localReference: boolean } {
  if (value.startsWith('@')) return { value: value.slice(1), localReference: true };
  if (/^(?:file|path|filename)=(?=.+)/i.test(value)) {
    return {
      value: value.replace(/^(?:file|path|filename)=(?=.+)/i, ''),
      localReference: true,
    };
  }
  return { value, localReference: false };
}

function looksLikePath(value: string): boolean {
  return (
    value === '.' ||
    value === '..' ||
    value.startsWith('./') ||
    value.startsWith('../') ||
    value.startsWith('.\\') ||
    value.startsWith('..\\') ||
    value.includes('/') ||
    value.includes('\\') ||
    /^[^/\\\s]+\.[^/\\\s]+$/.test(value) ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.startsWith('\\\\')
  );
}

function isPathCandidate(contract: WorkspaceContract, value: string, workingDir: string): boolean {
  return (
    looksLikePath(value) ||
    containsBlockedBasename(contract, value) ||
    isOutsideWorkspace(value, workingDir)
  );
}

function isOutsideWorkspace(value: string, workingDir: string): boolean {
  return !isWithinPath(normalizePath(value, workingDir), workingDir);
}

function extractEmbeddedAbsolutePaths(text: string): string[] {
  const withoutUrls = text.replace(/\b(?:https?|ssh|git):\/\/[^\s'"`]+/gi, '');
  const matches =
    withoutUrls.match(/(?:^|[\s'"(=,:])((?:\/(?!\/)|[A-Za-z]:[\\/]|\\\\)[^\s'"`;|&()<>},]+)/g) ??
    [];
  return matches
    .map((match) =>
      match
        .trim()
        .replace(/^[\s'"(=,:]/, '')
        .replace(/[),]}]+$/, '')
    )
    .filter((value) => Boolean(value) && !isSafeSpecialPath(value));
}

function isSafeSpecialPath(value: string): boolean {
  return /^(?:\/dev\/(?:null|stdin|stdout|stderr)|NUL)$/i.test(value);
}

function extractDynamicScript(words: string[], commandIndex: number): DynamicScript | null {
  for (let index = commandIndex; index < words.length; index += 1) {
    const commandName = basenameCommand(words[index]);
    if (!DYNAMIC_SCRIPT_COMMANDS.has(commandName)) continue;
    for (let flagIndex = index + 1; flagIndex < words.length; flagIndex += 1) {
      const [flag, inlineScript] = words[flagIndex].split('=', 2);
      if (!DYNAMIC_SCRIPT_FLAGS.has(flag)) continue;
      return {
        commandName,
        script: inlineScript ?? words[flagIndex + 1] ?? '',
      };
    }
  }
  return null;
}

function validateDynamicScript(
  contract: WorkspaceContract,
  dynamicScript: DynamicScript,
  workingDir: string
): WorkspaceContractDecision {
  if (!dynamicScript.script.trim()) {
    return { allowed: false, reason: 'Dynamic shell commands require a script.' };
  }

  if (new Set(['bash', 'dash', 'sh', 'zsh']).has(dynamicScript.commandName)) {
    return validateCommandInvocation(
      contract,
      { kind: 'shell', command: dynamicScript.script },
      workingDir
    );
  }

  if (
    hasUnresolvedHomeReference(dynamicScript.script) ||
    hasUnresolvedEnvironmentReference(dynamicScript.script)
  ) {
    return {
      allowed: false,
      reason: 'Dynamic script contains an unresolved home or environment reference.',
    };
  }

  for (const candidate of extractEmbeddedScriptPaths(dynamicScript.script)) {
    const decision = validateCommandArgument(contract, candidate, workingDir, {
      forcePath: true,
      fileCommand: true,
    });
    if (!decision.allowed) return decision;
  }
  return { allowed: true };
}

function extractEmbeddedScriptPaths(text: string): string[] {
  const withoutUrls = text.replace(/\b(?:https?|ssh|git):\/\/[^\s'"`]+/gi, '');
  const matches =
    withoutUrls.match(
      /(?:^|[\s'"(=,:])((?:\.\.?[\\/]|[A-Za-z]:[\\/]|\\\\|\/)[^\s'"`;|&()<>},]+)/g
    ) ?? [];
  return matches
    .map((match) =>
      match
        .trim()
        .replace(/^[\s'"(=,:]/, '')
        .replace(/[),]}]+$/, '')
    )
    .filter(Boolean);
}

function findCdTarget(words: string[], commandIndex: number): string | undefined {
  for (const word of words.slice(commandIndex + 1)) {
    if (word === '--') continue;
    if (word.startsWith('-')) continue;
    return word;
  }
  return undefined;
}

function optionPathValue(value: string): string | undefined {
  const equalIndex = value.indexOf('=');
  if (equalIndex <= 0 || !value.startsWith('-')) return undefined;
  return value.slice(equalIndex + 1);
}

function isShellAssignment(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(value);
}

function basenameCommand(command: string): string {
  const normalized = command.replace(/\\/g, '/');
  return (normalized.split('/').pop() ?? normalized).toLowerCase();
}

function validateCommandExecutable(
  contract: WorkspaceContract,
  command: string,
  commandName: string,
  workingDir: string
): WorkspaceContractDecision {
  if (!looksLikePath(command)) return { allowed: true };

  const normalized = normalizePath(command, workingDir);
  const withinProject = isWithinPath(normalized, contract.projectRoot);
  const blockedPath = contract.blockedPaths.find(
    (candidate) =>
      isWithinPath(normalized, candidate) ||
      (withinProject && basename(command) === basename(candidate))
  );
  if (blockedPath) {
    return { allowed: false, reason: `Path is blocked by workspace contract: ${blockedPath}` };
  }

  // Absolute system executables such as /usr/bin/curl are valid network tools;
  // relative escapes and workspace executables still go through the contract.
  if (SYSTEM_COMMAND_NAMES.has(commandName) && isAbsolute(command)) return { allowed: true };
  return validateCommandArgument(contract, command, workingDir, {
    forcePath: true,
    fileCommand: false,
  });
}

function extractInputPaths(input: unknown): string[] {
  const paths: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === 'string' && value.trim()) {
      paths.push(value.trim());
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) collect(item);
      return;
    }
    if (!isRecord(value)) return;

    for (const [key, nested] of Object.entries(value)) {
      if (PATH_KEYS.has(key)) collect(nested);
      else collectNestedPaths(nested, collect);
    }
  };
  collect(input);
  return paths;
}

function collectNestedPaths(value: unknown, collect: (value: unknown) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) collectNestedPaths(item, collect);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, nested] of Object.entries(value)) {
    if (PATH_KEYS.has(key)) collect(nested);
    else collectNestedPaths(nested, collect);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizePath(pathValue: string, workingDir: string): string {
  const portablePath = sep === '/' ? pathValue.replace(/\\/g, '/') : pathValue.replace(/\//g, '\\');
  return isAbsolute(portablePath) ? resolve(portablePath) : resolve(workingDir, portablePath);
}

function validatePath(
  contract: WorkspaceContract,
  rawPath: string,
  workingDir: string,
  kind: 'read' | 'write' | 'shell'
): WorkspaceContractDecision {
  if (/^[A-Za-z]:[\\/]|^\\\\/.test(rawPath) && sep === '/') {
    return { allowed: false, reason: `Path is outside project root: ${rawPath}` };
  }
  if (hasUnresolvedHomeReference(rawPath) || hasUnresolvedEnvironmentReference(rawPath)) {
    return {
      allowed: false,
      reason: `Path contains an unresolved home or environment reference: ${rawPath}`,
    };
  }
  const normalizedPath = normalizePath(rawPath, workingDir);
  const withinProject = isWithinPath(normalizedPath, contract.projectRoot);

  for (const blockedPath of contract.blockedPaths) {
    // Only enforce the basename shortcut for paths actually inside the project.
    // Outside the project the basename match is meaningless (e.g. /tmp/dist
    // should not be blocked just because the project has a dist/ directory).
    if (
      isWithinPath(normalizedPath, blockedPath) ||
      (withinProject && basename(rawPath) === basename(blockedPath))
    ) {
      return { allowed: false, reason: `Path is blocked by workspace contract: ${blockedPath}` };
    }
  }

  if (!isWithinPath(normalizedPath, contract.projectRoot)) {
    return { allowed: false, reason: `Path is outside project root: ${normalizedPath}` };
  }

  if (kind === 'write') {
    const allowed = contract.writablePaths.some((allowedPath) =>
      isWithinPath(normalizedPath, allowedPath)
    );
    if (!allowed) {
      return { allowed: false, reason: `Path is outside writable paths: ${normalizedPath}` };
    }
    return { allowed: true };
  }

  const allowed = contract.readablePaths.some((allowedPath) =>
    isWithinPath(normalizedPath, allowedPath)
  );
  if (!allowed) {
    return { allowed: false, reason: `Path is outside readable paths: ${normalizedPath}` };
  }

  return { allowed: true };
}

function containsBlockedBasename(contract: WorkspaceContract, value: string): boolean {
  const segments = value.replace(/\\/g, '/').split('/').filter(Boolean);
  return contract.blockedPaths.some((blockedPath) =>
    segments.includes(basename(blockedPath).replace(/\\/g, '/'))
  );
}

function hasUnresolvedEnvironmentReference(value: string): boolean {
  return /(?:^|[^\\])(?:\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%)/.test(
    value
  );
}

function hasUnresolvedHomeReference(value: string): boolean {
  return /(?:^|[^\\A-Za-z0-9])~(?:[^/\\\s]*)?(?=$|[/\\])/.test(value);
}

function isWithinPath(pathValue: string, rootValue: string): boolean {
  const resolvedPath = resolveThroughExistingAncestor(pathValue);
  const resolvedRoot = resolveThroughExistingAncestor(rootValue);
  if (!resolvedPath || !resolvedRoot) return false;
  return (
    resolvedPath === resolvedRoot ||
    resolvedPath.startsWith(resolvedRoot.endsWith(sep) ? resolvedRoot : `${resolvedRoot}${sep}`)
  );
}

function resolveThroughExistingAncestor(pathValue: string): string | null {
  let candidate = resolve(pathValue);
  const missingSegments: string[] = [];

  while (true) {
    try {
      return resolve(realpathSync(candidate), ...missingSegments);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return null;
      const parent = dirname(candidate);
      if (parent === candidate) return null;
      missingSegments.unshift(basename(candidate));
      candidate = parent;
    }
  }
}
