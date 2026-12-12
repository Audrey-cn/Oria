interface PathMessage {
  type: 'resolve-paths';
  payload: {
    text: string;
    platform: 'win32' | 'darwin' | 'linux';
    cwd?: string;
  };
}

interface ResolvedPath {
  raw: string;
  resolved: string;
  start: number;
  end: number;
  kind: 'absolute' | 'relative' | 'home' | 'unc' | 'env-var';
}

interface PathResponse {
  type: 'paths-result';
  payload: {
    paths: ResolvedPath[];
    platform: string;
  };
}

const WIN_ABSOLUTE = /(?:[A-Za-z]:\\[^\s"'<>|:]*|\\\\[^\s"'<>|]+\\[^\s"'<>|]*)/g;
const UNIX_ABSOLUTE = /(?:\/[^\s"'<>|:]*)/g;
const HOME_PATH = /~[/\\][^\s"'<>|:]*/g;
const RELATIVE_PATH = /(?:\.{1,2}[/\\][^\s"'<>|:]*)/g;
const ENV_VAR_WIN = /%([A-Za-z_][A-Za-z0-9_]*)%/g;
const ENV_VAR_UNIX = /\$([A-Za-z_][A-Za-z0-9_]*)/g;

function resolvePaths(
  text: string,
  platform: 'win32' | 'darwin' | 'linux',
  cwd?: string
): ResolvedPath[] {
  const paths: ResolvedPath[] = [];
  const seen = new Set<string>();

  if (platform === 'win32') {
    collectMatches(text, WIN_ABSOLUTE, 'absolute', paths, seen);
    collectMatches(text, /\\\\[^\s"'<>|]+/g, 'unc', paths, seen);
    collectMatches(text, ENV_VAR_WIN, 'env-var', paths, seen);
  } else {
    collectMatches(text, UNIX_ABSOLUTE, 'absolute', paths, seen);
    collectMatches(text, ENV_VAR_UNIX, 'env-var', paths, seen);
  }

  collectMatches(text, HOME_PATH, 'home', paths, seen);
  collectMatches(text, RELATIVE_PATH, 'relative', paths, seen);

  for (const p of paths) {
    if (p.kind === 'home' && p.raw.startsWith('~')) {
      const home = platform === 'win32' ? 'C:\\Users\\user' : '/home/user';
      p.resolved = home + p.raw.slice(1);
    } else if (p.kind === 'relative' && cwd) {
      p.resolved = cwd + (platform === 'win32' ? '\\' : '/') + p.raw;
    } else {
      p.resolved = p.raw;
    }
  }

  return paths.sort((a, b) => a.start - b.start);
}

function collectMatches(
  text: string,
  regex: RegExp,
  kind: ResolvedPath['kind'],
  results: ResolvedPath[],
  seen: Set<string>
): void {
  let match: RegExpExecArray | null;
  regex.lastIndex = 0;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    if (seen.has(raw)) continue;
    if (raw.length < 3) continue;
    seen.add(raw);
    results.push({
      raw,
      resolved: raw,
      start: match.index,
      end: match.index + raw.length,
      kind,
    });
  }
}

self.onmessage = (event: MessageEvent<PathMessage>) => {
  if (event.data.type === 'resolve-paths') {
    const { text, platform, cwd } = event.data.payload;
    const paths = resolvePaths(text, platform, cwd);

    const response: PathResponse = {
      type: 'paths-result',
      payload: { paths, platform },
    };
    self.postMessage(response);
  }
};
