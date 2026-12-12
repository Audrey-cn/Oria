import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { validWslDistro } from '../../shared/companion-screen';

export type WslRoute = { distro: string; cwd: string };
const unsupported =
  'Unsupported SSH RemoteCommand. Choose a direct host or a named WSL distribution.';

export function parseWslRoute(command: string): WslRoute | undefined {
  const args = (command.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? []).map((arg) =>
    arg.replace(/^(["'])(.*)\1$/, '$2')
  );
  if (!args.length || (args.length === 1 && args[0].toLowerCase() === 'none')) return;
  if (args[0] === '&') args.shift();
  if (!/^(?:.*[\\/])?wsl(?:\.exe)?$/i.test(args.shift() ?? '')) throw new Error(unsupported);
  let distro: string | undefined;
  let cwd: string | undefined;
  while (args.length) {
    const option = args.shift();
    const value = args.shift();
    if (!value) throw new Error(unsupported);
    if ((option === '-d' || option === '--distribution') && distro === undefined) distro = value;
    else if (option === '--cd' && cwd === undefined) cwd = value;
    else throw new Error(unsupported);
  }
  if (
    !distro ||
    !validWslDistro(distro) ||
    (cwd && cwd !== '~' && !/^\/[A-Za-z0-9._ /-]*$/.test(cwd))
  )
    throw new Error(unsupported);
  return { distro, cwd: cwd ?? '~' };
}

// Only on a requested connection. Picker discovery must never run Match exec.
export async function resolveSshRoute(args: string[], signal?: AbortSignal) {
  const { stdout } = await promisify(execFile)('ssh', ['-G', ...args], {
    signal,
    timeout: 5_000,
    killSignal: 'SIGKILL',
    windowsHide: true,
    maxBuffer: 256 * 1024,
  });
  if (!/^hostname\s+\S+/im.test(stdout)) throw new Error('Could not resolve the SSH host.');
  return parseWslRoute(/^remotecommand[ \t]+(.+)$/im.exec(stdout)?.[1] ?? '');
}

export function wslGuard(distro: string) {
  if (!distro || !validWslDistro(distro)) throw new Error(unsupported);
  return `[ "$(uname -s)" = Linux ] && uname -r | grep -qi microsoft && [ "$WSL_DISTRO_NAME" = '${distro}' ] && [ -n "$(hostname)" ] && [ -d "$HOME" ] && [ -d "$PWD" ] || exit 125`;
}

export function wslCommand(route: WslRoute, command: string) {
  // Preserve stdin for binary streams. Only validated launcher options and
  // base64 cross Windows shell parsing, never interpolated POSIX syntax.
  const data = Buffer.from(wslGuard(route.distro) + '\n' + command).toString('base64');
  const cwd = route.cwd === '~' ? '~' : `"${route.cwd}"`;
  return `wsl.exe -d "${route.distro}" --cd ${cwd} --exec python3 -I -B -c "import os,base64;os.execl('/bin/bash','bash','-c',base64.b64decode('${data}'))"`;
}
