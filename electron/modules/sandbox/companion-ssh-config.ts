import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, posix } from 'node:path';
import {
  validSshHost,
  validSshUser,
  validWslDistro,
  type CompanionHost,
} from '../../shared/companion-screen';
import { isSshIdentityPath } from '../../shared/ssh-identity-path';

// Only extract picker fields. OpenSSH itself interprets Include, Match, proxies and tokens
// when the user connects to the alias. Discovery never executes or follows these directives.
function parseConfig(text: string, savedHosts: readonly CompanionHost[]): CompanionHost[] {
  type Fields = Partial<Omit<CompanionHost, 'alias'>> & { skipRemoteCommand?: boolean };
  const blocks: { patterns: string[]; fields: Fields }[] = [];
  let fields: Fields | undefined = {};
  blocks.push({ patterns: ['*'], fields });
  const aliases = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = /^\s*([a-z]+)(?:\s*=\s*|\s+)(.*)$/i.exec(raw);
    if (!line) continue;
    const key = line[1].toLowerCase();
    // Quoted values can contain spaces and #. Preserve Windows path backslashes.
    const tokens = line[2].match(/"(?:[^"\\]|\\.)*"|'[^']*'|#[^\n]*|[^\s#]+/g) ?? [];
    const args = tokens
      .filter((value) => !value.startsWith('#'))
      .map((value) => value.replace(/^(["'])(.*)\1$/, '$2'));
    const value = args[0];
    if (key === 'match') {
      fields = undefined;
    } else if (key === 'host') {
      fields = {};
      const patterns = args.map((arg) => arg.toLowerCase());
      blocks.push({ patterns, fields });
      for (const alias of args) {
        if (validSshHost(alias) && !aliases.has(alias.toLowerCase()))
          aliases.set(alias.toLowerCase(), alias);
      }
    } else if (
      fields &&
      fields.skipRemoteCommand === undefined &&
      key === 'remotecommand' &&
      args.length > 0
    ) {
      // The screen tunnel overrides RemoteCommand=none. Include WSL launchers (also
      // PowerShell's & 'C:\Program Files\WSL\wsl.exe'), keeping other commands hidden.
      const executable = value === '&' ? args[1] : value;
      const launchesWsl = /^(?:.*[\\/])?wsl(?:\.exe)?$/i.test(executable ?? '');
      fields.skipRemoteCommand =
        !launchesWsl && !(args.length === 1 && value.toLowerCase() === 'none');
      if (launchesWsl) {
        const option = args.findIndex((arg) => arg === '-d' || arg === '--distribution');
        const distro = option === -1 ? '' : args[option + 1];
        if (distro !== undefined && validWslDistro(distro)) fields.wslDistro = distro;
        else fields.skipRemoteCommand = true;
      }
    } else if (fields && value && args.length === 1) {
      if (key === 'hostname' && validSshHost(value)) fields.host ??= value;
      if (key === 'user' && validSshUser(value)) fields.user ??= value;
      if (key === 'port' && /^\d{1,5}$/.test(value) && +value > 0 && +value <= 65535)
        fields.port ??= +value;
      if (
        key === 'identityfile' &&
        value.length <= 4096 &&
        isSshIdentityPath(value) &&
        value.toLowerCase() !== 'none'
      )
        fields.keyPath ??= value;
    }
  }

  // Apply fields in file order (OpenSSH takes the first value), including Host * defaults.
  const candidates = new Set([
    ...aliases.keys(),
    ...savedHosts.map(({ alias }) => alias.toLowerCase()),
  ]);
  const result = new Map<string, Fields>();
  const matches = (alias: string, pattern: string) =>
    alias === pattern ||
    // OpenSSH wildcards are * and ?. Brackets in IPv6 literals match themselves.
    (/^[a-z\d_.:?*[\]-]+$/.test(pattern) &&
      posix.matchesGlob(alias, pattern.replaceAll('[', '[[]')));
  for (const { patterns, fields: values } of blocks) {
    if (!Object.keys(values).length) continue;
    const excluded = patterns
      .filter((pattern) => pattern.startsWith('!'))
      .map((pattern) => pattern.slice(1));
    for (const pattern of patterns) {
      if (pattern.startsWith('!')) continue;
      const names = /[*?]/.test(pattern) ? candidates : candidates.has(pattern) ? [pattern] : [];
      for (const alias of names) {
        if (!matches(alias, pattern) || excluded.some((exclude) => matches(alias, exclude)))
          continue;
        const current = result.get(alias) ?? {};
        current.host ??= values.host;
        current.user ??= values.user;
        current.port ??= values.port;
        current.keyPath ??= values.keyPath;
        if (current.skipRemoteCommand === undefined) {
          current.skipRemoteCommand = values.skipRemoteCommand;
          current.wslDistro = values.wslDistro;
        }
        result.set(alias, current);
      }
    }
  }
  const hosts: CompanionHost[] = [];
  const identity = ({ alias, user, port, keyPath }: CompanionHost) =>
    JSON.stringify([alias, user, port, keyPath]);
  const known = new Set<string>();
  for (const [name, alias] of aliases) {
    const data = result.get(name);
    if (data?.skipRemoteCommand) continue;
    const host = {
      alias,
      host: data?.host ?? alias,
      user: data?.user ?? '',
      port: data?.port ?? 22,
      keyPath: data?.keyPath ?? '',
      ...(data?.wslDistro !== undefined ? { wslDistro: data.wslDistro, remoteVncPort: 5901 } : {}),
    };
    hosts.push(host);
    known.add(identity(host));
  }
  // Saved connections also use OpenSSH. Apply the same RemoteCommand and HostName
  // rules to their destination, including entries matched only by wildcard blocks.
  for (const saved of savedHosts) {
    const data = result.get(saved.alias.toLowerCase());
    const key = identity(saved);
    if (data?.skipRemoteCommand || known.has(key)) continue;
    hosts.push({
      ...saved,
      host: data?.host ?? saved.host,
      ...(data?.wslDistro !== undefined ? { wslDistro: data.wslDistro, remoteVncPort: 5901 } : {}),
    });
    known.add(key);
  }
  return hosts;
}

const configLimit = 256 * 1024;
async function readConfig(home: string): Promise<string> {
  const path = join(home, '.ssh', 'config');
  // Windows has no O_NOFOLLOW. Skip user-config symlinks there as well.
  if (!constants.O_NOFOLLOW && !(await lstat(path).catch(() => null))?.isFile()) return '';
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  ).catch(() => null);
  if (!handle) return '';
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > configLimit) return '';
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return buffer.toString('utf8', 0, offset);
  } finally {
    await handle.close();
  }
}

export async function listLocalSshConfigHosts(
  home = homedir(),
  savedHosts: readonly CompanionHost[] = []
): Promise<CompanionHost[]> {
  return parseConfig(await readConfig(home).catch(() => ''), savedHosts);
}
