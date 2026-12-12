export interface DiffLine {
  type: 'context' | 'added' | 'removed' | 'hunk-header' | 'file-header';
  content: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export type DiffFileKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'binary';

export interface DiffFile {
  filePath: string;
  oldPath?: string;
  newPath?: string;
  kind: DiffFileKind;
  hunks: DiffLine[][];
  additions: number;
  deletions: number;
  isBinary?: boolean;
}

export function parseUnifiedDiff(diffText: string): DiffFile[] {
  const files: DiffFile[] = [];
  const lines = diffText.split('\n');
  const state: { currentFile: DiffFile | null } = { currentFile: null };
  let currentHunk: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;

  const flushHunk = () => {
    if (currentHunk.length > 0 && state.currentFile) {
      state.currentFile.hunks.push(currentHunk);
      currentHunk = [];
    }
  };

  const ensureFile = (filePath: string, oldPath?: string): DiffFile => {
    if (state.currentFile && state.currentFile.filePath === filePath) {
      if (oldPath && !state.currentFile.oldPath) state.currentFile.oldPath = oldPath;
      return state.currentFile;
    }

    state.currentFile = {
      filePath,
      oldPath,
      kind: oldPath && oldPath !== filePath ? 'renamed' : 'modified',
      hunks: [],
      additions: 0,
      deletions: 0,
    };
    files.push(state.currentFile);
    return state.currentFile;
  };

  const getCurrentFile = (): DiffFile | null => state.currentFile;

  const normalizeDiffPath = (value: string): string => {
    if (value === '/dev/null') return value;
    return value.replace(/^[ab]\//, '');
  };

  const updateKindFromPaths = (file: DiffFile) => {
    if (file.isBinary) {
      file.kind = 'binary';
      return;
    }
    if (file.oldPath === '/dev/null') {
      file.kind = 'added';
      return;
    }
    if (file.newPath === '/dev/null') {
      file.kind = 'deleted';
      return;
    }
    if (file.oldPath && file.oldPath !== file.filePath) {
      file.kind = 'renamed';
      return;
    }
    file.kind = 'modified';
  };

  for (const line of lines) {
    if (line.startsWith('diff --git')) {
      flushHunk();
      const match = line.match(/diff --git a\/(.+?) b\/(.+)/);
      if (match) {
        ensureFile(match[2] || match[1], match[1]);
      }
      continue;
    }

    const activeFile = getCurrentFile();

    if (line.startsWith('rename from ') && activeFile) {
      activeFile.oldPath = line.slice('rename from '.length).trim();
      updateKindFromPaths(activeFile);
      continue;
    }

    if (line.startsWith('rename to ') && activeFile) {
      activeFile.filePath = line.slice('rename to '.length).trim();
      activeFile.newPath = activeFile.filePath;
      updateKindFromPaths(activeFile);
      continue;
    }

    if (line.startsWith('Binary files ') && activeFile) {
      activeFile.isBinary = true;
      activeFile.kind = 'binary';
      continue;
    }

    if (line.startsWith('--- ')) {
      const oldPath = normalizeDiffPath(line.slice(4).trim().split(/\s+/)[0] ?? '');
      if (oldPath) {
        const file =
          getCurrentFile() ?? ensureFile(oldPath === '/dev/null' ? 'unknown' : oldPath, oldPath);
        file.oldPath = oldPath;
        updateKindFromPaths(file);
      }
      continue;
    }

    if (line.startsWith('+++ ')) {
      const newPath = normalizeDiffPath(line.slice(4).trim().split(/\s+/)[0] ?? '');
      if (newPath) {
        const file = getCurrentFile() ?? ensureFile(newPath, undefined);
        file.newPath = newPath;
        if (newPath !== '/dev/null') {
          file.filePath = newPath;
        } else if (file.oldPath && file.oldPath !== '/dev/null') {
          file.filePath = file.oldPath;
        }
        updateKindFromPaths(file);
      }
      continue;
    }

    if (line.startsWith('@@')) {
      flushHunk();
      const match = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) {
        oldLine = parseInt(match[1], 10);
        newLine = parseInt(match[2], 10);
      }
      if (!state.currentFile) {
        ensureFile('patch');
      }
      currentHunk.push({
        type: 'hunk-header',
        content: line,
      });
      continue;
    }

    const file = getCurrentFile();
    if (!file) continue;

    if (line.startsWith('---') || line.startsWith('+++')) {
      continue;
    }

    if (line.startsWith('+')) {
      file.additions++;
      currentHunk.push({
        type: 'added',
        content: line.slice(1),
        newLineNumber: newLine++,
      });
    } else if (line.startsWith('-')) {
      file.deletions++;
      currentHunk.push({
        type: 'removed',
        content: line.slice(1),
        oldLineNumber: oldLine++,
      });
    } else if (line.startsWith(' ')) {
      currentHunk.push({
        type: 'context',
        content: line.slice(1),
        oldLineNumber: oldLine++,
        newLineNumber: newLine++,
      });
    } else if (line.startsWith('\\')) {
      currentHunk.push({
        type: 'context',
        content: line,
      });
    }
  }

  flushHunk();
  return files;
}

export function formatDiffStats(file: DiffFile): string {
  return `+${file.additions} -${file.deletions}`;
}
