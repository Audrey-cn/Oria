const POSIX_SHELLS = new Set(['ash', 'bash', 'dash', 'ksh', 'mksh', 'sh', 'zsh']);
const PLAIN_PATH = /^[\w./:][\w./:-]*$/;

export function shellProgram(shellName: string): string {
  return shellName
    .toLowerCase()
    .replace(/^.*[\\/]/, '')
    .replace(/^-/, '')
    .replace(/\.exe$/, '');
}

export function hasControlCharacter(path: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\x00-\x1f\x7f-\x9f]/.test(path);
}

export function quotePathForShell(path: string, shellName: string): string | null {
  const name = shellProgram(shellName);

  if (name.startsWith('pwsh') || name.startsWith('powershell')) {
    return `'${path.replace(/['‘’‚‛]/g, '$&$&')}'`;
  }

  if (name === 'cmd') {
    if (path.includes('!')) return null;
    return path
      .split('%')
      .map((part) => `"${part.replace(/"/g, '""')}"`)
      .join('^%');
  }

  if (name === 'fish') {
    return `'${path.replace(/[\\']/g, '\\$&')}'`;
  }

  if (POSIX_SHELLS.has(name)) {
    if (PLAIN_PATH.test(path)) return path;
    return `'${path.replace(/'/g, "'\\''")}'`;
  }

  const quoted = `'${path.replace(/'/g, "'\\''")}'`;

  if (name === 'csh' || name === 'tcsh') {
    return quoted.replace(/!/g, '\\!');
  }

  return PLAIN_PATH.test(path) ? path : null;
}
