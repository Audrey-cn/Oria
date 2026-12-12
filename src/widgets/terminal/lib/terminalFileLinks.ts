import type { Terminal, ILinkProvider, ILink } from '@xterm/xterm';

export interface FileLinkMatch {
  path: string;
  line?: number;
  col?: number;
}

export interface TerminalFileLinkOptions {
  cwd: string;
  workspaceRoot?: string;
  onOpenFile: (path: string, line?: number) => void;
}

const FILE_LINK_REGEX =
  /(?:^|[\s"'`(<])([.~/]?[\w./-]+(?:\.[\w]+)?):(\d+)(?::(\d+))?(?=$|[\s"'`)>])/;

export function parseFileLinkMatch(text: string): FileLinkMatch | null {
  const match = FILE_LINK_REGEX.exec(text);
  if (!match) return null;

  const path = match[1];
  const line = match[2] ? parseInt(match[2], 10) : undefined;
  const col = match[3] ? parseInt(match[3], 10) : undefined;

  return { path, line, col };
}

export function resolveFilePath(path: string, cwd: string, workspaceRoot?: string): string {
  if (path.startsWith('/')) return path;
  if (path.startsWith('~/')) {
    const home = workspaceRoot?.split('/').slice(0, 3).join('/') || '';
    return path.replace('~', home);
  }
  if (path.startsWith('./')) {
    return `${cwd}/${path.slice(2)}`.replace(/\/+/g, '/');
  }
  return `${cwd}/${path}`.replace(/\/+/g, '/');
}

export class TerminalFileLinkProvider implements ILinkProvider {
  constructor(private readonly options: TerminalFileLinkOptions) {}

  provideLinks(bufferLineNumber: number, callback: (links: ILink[] | undefined) => void): void {
    const terminal = (this as TerminalFileLinkProvider & { terminal?: Terminal }).terminal;
    if (!terminal) {
      callback(undefined);
      return;
    }

    const line = terminal.buffer.active.getLine(bufferLineNumber - 1);
    if (!line) {
      callback(undefined);
      return;
    }

    const lineText = line.translateToString(true);
    const links: ILink[] = [];

    FILE_LINK_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = FILE_LINK_REGEX.exec(lineText)) !== null) {
      const path = match[1];
      const line = match[2] ? parseInt(match[2], 10) : undefined;

      const startIndex = match.index + match[0].indexOf(path);
      const endIndex = startIndex + match[0].length - 1;

      links.push({
        range: {
          start: { x: startIndex + 1, y: bufferLineNumber },
          end: { x: endIndex, y: bufferLineNumber },
        },
        text: match[0].trim(),
        activate: () => {
          const resolved = resolveFilePath(path, this.options.cwd, this.options.workspaceRoot);
          this.options.onOpenFile(resolved, line);
        },
      });
    }

    callback(links.length > 0 ? links : undefined);
  }
}
