import { execFile } from 'child_process';
import { lstat, realpath } from 'fs/promises';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
export const MAX_HUNK_PATCH_LENGTH = 1_048_576;
export const HUNK_PATCH_ACTIONS = ['stage', 'unstage', 'revert'] as const;
export type HunkPatchAction = (typeof HUNK_PATCH_ACTIONS)[number];

// Keep paths literal, portable, and away from Git's control files and pathspecs.
export function validateRelativeGitPath(filePath: string): void {
  if (
    !filePath ||
    filePath.length > 4096 ||
    /[\\:]/.test(filePath) ||
    Array.from(filePath).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127
    ) ||
    path.posix.isAbsolute(filePath) ||
    path.win32.isAbsolute(filePath) ||
    filePath
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
  ) {
    throw new Error('Patch path must be a safe workspace-relative file.');
  }
}

function decodeGitPath(value: string): string {
  if (!value.startsWith('"')) return value;
  if (!value.endsWith('"')) throw new Error('Invalid quoted patch path.');
  const bytes: number[] = [];
  const escapes: Record<string, number> = {
    a: 7,
    b: 8,
    t: 9,
    n: 10,
    v: 11,
    f: 12,
    r: 13,
    '"': 34,
    '\\': 92,
  };
  for (let index = 1; index < value.length - 1; index += 1) {
    if (value[index] !== '\\') {
      const codePoint = value.codePointAt(index)!;
      bytes.push(...Buffer.from(String.fromCodePoint(codePoint)));
      if (codePoint > 0xffff) index += 1;
      continue;
    }
    const escaped = value[++index];
    const octal = /^[0-7]{1,3}/.exec(value.slice(index));
    if (octal) {
      bytes.push(Number.parseInt(octal[0], 8));
      index += octal[0].length - 1;
    } else if (escaped in escapes) bytes.push(escapes[escaped]);
    else throw new Error('Invalid quoted patch path.');
  }
  return Buffer.from(bytes).toString('utf8');
}

function patchPath(line: string, prefix: 'a/' | 'b/'): string | null {
  const value = decodeGitPath(line.slice(4));
  if (value === '/dev/null') return null;
  if (!value.startsWith(prefix)) throw new Error('Invalid patch path prefix.');
  const filePath = value.slice(2);
  validateRelativeGitPath(filePath);
  return filePath;
}

function selectedPatchPath(patch: string): string {
  if (
    typeof patch !== 'string' ||
    !patch.length ||
    patch.length > MAX_HUNK_PATCH_LENGTH ||
    patch.includes('\0') ||
    !patch.endsWith('\n')
  )
    throw new Error('Invalid hunk patch.');
  const lines = patch.split('\n');
  lines.pop();
  let index = 0;
  const diffHeader = lines[index]?.startsWith('diff --git ') ? lines[index++] : null;
  while (
    /^(?:index [0-9a-f]+\.\.[0-9a-f]+(?: 100(?:644|755))?|(?:new|deleted) file mode 100(?:644|755))$/.test(
      lines[index] ?? ''
    )
  )
    index += 1;
  if (!lines[index]?.startsWith('--- ') || !lines[index + 1]?.startsWith('+++ '))
    throw new Error('Expected one regular text file patch.');
  const oldPath = patchPath(lines[index++], 'a/');
  const newPath = patchPath(lines[index++], 'b/');
  if ((!oldPath && !newPath) || (oldPath && newPath && oldPath !== newPath))
    throw new Error('Patch must target one file without renaming.');
  const target = oldPath ?? newPath!;
  if (diffHeader && diffHeader !== `diff --git a/${target} b/${target}`) {
    const quoted = /^diff --git ("(?:\\.|[^"])*") ("(?:\\.|[^"])*")$/.exec(diffHeader);
    if (
      !quoted ||
      decodeGitPath(quoted[1]) !== `a/${target}` ||
      decodeGitPath(quoted[2]) !== `b/${target}`
    ) {
      throw new Error('Patch header paths must match the selected file.');
    }
  }
  const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(lines[index++] ?? '');
  if (!hunk) throw new Error('Expected one text hunk.');
  let oldCount = 0;
  let newCount = 0;
  let changed = false;
  let previousWasContent = false;
  for (; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === '\\ No newline at end of file' && previousWasContent) {
      previousWasContent = false;
      continue;
    }
    if (line.startsWith(' ')) {
      oldCount += 1;
      newCount += 1;
    } else if (line.startsWith('-')) {
      oldCount += 1;
      changed = true;
    } else if (line.startsWith('+')) {
      newCount += 1;
      changed = true;
    } else throw new Error('Patch must contain exactly one text hunk.');
    previousWasContent = true;
  }
  if (!changed || oldCount !== Number(hunk[2] ?? 1) || newCount !== Number(hunk[4] ?? 1))
    throw new Error('Invalid hunk line counts.');
  return oldPath ?? newPath!;
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export async function validateWorkspaceGitPath(
  workspaceRoot: string,
  filePath: string,
  repositoryRelative = false
): Promise<{ repositoryRoot: string; absolutePath: string }> {
  validateRelativeGitPath(filePath);
  const workspace = await realpath(workspaceRoot);
  const { stdout } = await execFileAsync('git', ['-C', workspace, 'rev-parse', '--show-toplevel'], {
    timeout: 10_000,
    windowsHide: true,
  });
  const repositoryRoot = await realpath(stdout.trim());
  const absolutePath = path.resolve(repositoryRelative ? repositoryRoot : workspace, filePath);
  if (!isWithin(workspace, absolutePath))
    throw new Error('Patch target is outside the session workspace.');
  const relative = path.relative(workspace, absolutePath);
  let current = workspace;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw new Error('Symbolic links are not supported for hunk operations.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }
  return { repositoryRoot, absolutePath };
}

export async function applyWorkspaceHunkPatch(
  rootPath: string,
  patch: string,
  action: HunkPatchAction
): Promise<void> {
  if (!HUNK_PATCH_ACTIONS.includes(action)) throw new Error('Invalid hunk action.');
  const filePath = selectedPatchPath(patch);
  const { repositoryRoot } = await validateWorkspaceGitPath(rootPath, filePath, true);
  await new Promise<void>((resolve, reject) => {
    const child = execFile(
      'git',
      [
        '-C',
        repositoryRoot,
        'apply',
        ...(action === 'revert' ? [] : ['--cached']),
        ...(action === 'stage' ? [] : ['--reverse']),
        '--unidiff-zero',
        '--whitespace=nowarn',
        '-',
      ],
      { timeout: 10_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error) => {
        if (error) reject(new Error(`Git hunk ${action} failed: ${error.message}`));
        else resolve();
      }
    );
    child.stdin?.on('error', reject);
    child.stdin?.end(patch);
  });
}
