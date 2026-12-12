import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { Minimatch } from 'minimatch';
import { isIP } from 'node:net';
import { homedir, userInfo } from 'node:os';
import { delimiter, join, parse, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { DiscoveredSshHost, SshConfigHost } from './types';

export function isSshConfigAlias(value: string): boolean {
  return /^[a-z0-9_][a-z0-9_.-]*$/i.test(value) || isIP(value) !== 0;
}

function parseConfigDirective(line: string) {
  const directive = /^\s*([a-z]+)(?:\s*=\s*|\s+)(.*)$/i.exec(line);
  if (!directive) return undefined;
  const [, name, body] = directive;
  // Keep quoted spaces and hashes. An unquoted hash starts a comment.
  const tokens: string[] = body.match(/"(?:\\.|[^"\\])*"|(?:\\[ \t"#\\]|[^\s"#])+|#/g) ?? [];
  const comment = tokens.indexOf('#');
  const values = (comment < 0 ? tokens : tokens.slice(0, comment)).map((value) =>
    value.startsWith('"')
      ? value.slice(1, -1).replace(/\\(["\\])/g, '$1')
      : value.replace(/\\([ \t"#\\])/g, '$1')
  );
  return { keyword: name.toLowerCase(), values };
}

export function parseSshConfig(config: string): SshConfigHost[] {
  const hosts = new Map<string, SshConfigHost>();
  const fields = {
    hostname: 'hostName',
    user: 'user',
    identityfile: 'identityFile',
    proxyjump: 'proxyJump',
  } as const;
  let active: SshConfigHost[] = [];

  for (const line of config.split(/\r?\n/)) {
    const directive = parseConfigDirective(line);
    if (!directive) continue;
    const { keyword, values } = directive;
    const [value] = values;

    switch (keyword) {
      case 'host':
        active = values.filter(isSshConfigAlias).map((alias) => {
          const id = alias.toLowerCase();
          const entry = hosts.get(id) ?? { alias };
          hosts.set(id, entry);
          return entry;
        });
        break;
      case 'match':
        active = [];
        break;
      case 'hostname':
      case 'user':
      case 'identityfile':
      case 'proxyjump': {
        if (!value) break;
        const field = fields[keyword];
        for (const entry of active) entry[field] ??= value;
        break;
      }
      case 'port': {
        if (!/^\d+$/.test(value ?? '')) break;
        const port = Number(value);
        if (port < 1 || port > 65535) break;
        for (const entry of active) entry.port ??= port;
        break;
      }
    }
  }

  return [...hosts.values()];
}

// Discovery is a bounded, read-only subset of OpenSSH configuration loading.
// Includes are expanded only from the root config, never from included files.
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_TOTAL_CONFIG_BYTES = 4 * MAX_CONFIG_BYTES;
const MAX_CONFIG_FILES = 64;
const MAX_PATH_CHECKS = 4096;

async function readLocalSshConfig(home: string): Promise<string> {
  const sshDirectory = join(home, '.ssh');
  let pathChecks = 0;
  let filesRead = 0;
  let bytesRead = 0;

  async function expandPattern(pattern: string): Promise<string[]> {
    // Do not interpret shell syntax, environment variables, or ~other-user.
    if (pattern.startsWith('~') && pattern !== '~' && !pattern.startsWith('~/')) return [];
    const expanded =
      pattern === '~' ? home : pattern.startsWith('~/') ? join(home, pattern.slice(2)) : pattern;
    const absolute = resolve(sshDirectory, expanded);
    const root = parse(absolute).root;
    const segments = absolute.slice(root.length).split(sep).filter(Boolean);
    if (segments.length > 32) return [];
    let candidates = [root];
    for (const [index, segment] of segments.entries()) {
      const next: string[] = [];
      for (const parent of candidates) {
        if (pathChecks >= MAX_PATH_CHECKS) break;
        const names: string[] = [];
        if (/[*?[]/.test(segment)) {
          const matcher = new Minimatch(segment, {
            nobrace: true,
            noext: true,
            noglobstar: true,
            nonegate: true,
            nocomment: true,
          });
          try {
            const directory = await opendir(parent);
            for await (const entry of directory) {
              if (++pathChecks > MAX_PATH_CHECKS) break;
              if (!entry.isSymbolicLink() && matcher.match(entry.name)) names.push(entry.name);
            }
          } catch {
            // Missing or unreadable directories are optional.
          }
          names.sort();
        } else {
          names.push(segment);
        }
        for (const name of names) {
          if (++pathChecks > MAX_PATH_CHECKS) break;
          const path = join(parent, name);
          try {
            const stat = await lstat(path);
            if (stat.isSymbolicLink()) continue;
            if (index === segments.length - 1 ? stat.isFile() : stat.isDirectory()) next.push(path);
          } catch {
            // Missing files and symlinks are deliberately ignored.
          }
        }
      }
      candidates = next;
      if (!candidates.length) break;
    }
    return candidates;
  }

  async function readConfig(path: string): Promise<string> {
    if (filesRead >= MAX_CONFIG_FILES || bytesRead >= MAX_TOTAL_CONFIG_BYTES) return '';
    filesRead++;
    try {
      // NOFOLLOW also protects the final component if it changes after lstat.
      // NONBLOCK avoids blocking on a file replaced with a FIFO.
      const file = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      );
      try {
        const stat = await file.stat();
        const limit = Math.min(MAX_CONFIG_BYTES, MAX_TOTAL_CONFIG_BYTES - bytesRead);
        if (!stat.isFile() || stat.size > limit) return '';
        const buffer = Buffer.alloc(limit + 1);
        let length = 0;
        while (length < buffer.length) {
          const result = await file.read(buffer, length, buffer.length - length, length);
          if (!result.bytesRead) break;
          length += result.bytesRead;
        }
        bytesRead += length;
        return length > limit ? '' : buffer.subarray(0, length).toString('utf8');
      } finally {
        await file.close();
      }
    } catch {
      return '';
    }
  }

  const [rootConfig] = await expandPattern(join(sshDirectory, 'config'));
  if (!rootConfig) return '';
  const config = await readConfig(rootConfig);
  const lines: string[] = [];
  for (const line of config.split(/\r?\n/)) {
    const directive = parseConfigDirective(line);
    if (directive?.keyword !== 'include') {
      lines.push(line);
      continue;
    }
    for (const pattern of directive.values) {
      for (const path of await expandPattern(pattern)) lines.push(await readConfig(path));
    }
  }
  // Parsing the expanded text once preserves first-value precedence and alias deduplication.
  return lines.join('\n');
}

const runFile = promisify(execFile);

function tailscaleEnvironment(): NodeJS.ProcessEnv {
  // Finder launches Electron with a minimal PATH. Include Homebrew's bins
  // while preserving precedence for a CLI already on the user's PATH.
  if (process.platform !== 'darwin') return process.env;
  return {
    ...process.env,
    PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(delimiter),
  };
}

function tailscaleCommands(): string[] {
  return process.platform === 'darwin'
    ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']
    : ['tailscale'];
}

export async function discoverTailscaleHosts(run: typeof runFile = runFile) {
  let stdout: string | Buffer | undefined;
  for (const command of tailscaleCommands()) {
    try {
      const result = await run(command, ['status', '--json'], {
        timeout: 2_000,
        env: tailscaleEnvironment(),
        killSignal: 'SIGKILL',
        maxBuffer: 2 * 1024 * 1024,
        shell: false,
        windowsHide: true,
      });
      stdout = result.stdout;
      break;
    } catch {
      // Try next candidate CLI path (e.g. macOS Tailscale.app bundle).
    }
  }
  if (stdout === undefined) return [];
  try {
    const status: unknown = JSON.parse(stdout.toString());
    if (!status || typeof status !== 'object' || !('Peer' in status)) return [];
    const peers = status.Peer;
    if (!peers || typeof peers !== 'object' || Array.isArray(peers)) return [];
    const results = new Map<string, { name: string; host: string }>();
    for (const peer of Object.values(peers)) {
      if (!Array.isArray(peer?.TailscaleIPs)) continue;
      const ip = peer.TailscaleIPs.find(
        (value: unknown) => typeof value === 'string' && isIP(value)
      );
      if (!ip) continue;
      // The peer IP also works for tailnets with MagicDNS disabled.
      const name = typeof peer.HostName === 'string' ? peer.HostName.trim() : '';
      results.set(ip.toLowerCase(), { name: name || ip, host: ip });
    }
    return [...results.values()];
  } catch {
    // Tailscale is optional, including when its daemon is stopped.
    return [];
  }
}

export async function discoverLocalSshHosts(): Promise<DiscoveredSshHost[]> {
  const [config, peers] = await Promise.all([
    readLocalSshConfig(homedir()),
    discoverTailscaleHosts(),
  ]);
  let localUser = '';
  try {
    localUser = userInfo().username;
  } catch {
    // OpenSSH can still resolve the user for a configured alias.
  }
  return [
    ...parseSshConfig(config).map((entry) => ({
      ...entry,
      source: 'ssh-config' as const,
      name: entry.alias,
      host: entry.alias,
      username: entry.user ?? '',
    })),
    ...peers.map((peer) => ({ ...peer, source: 'tailscale' as const, username: localUser })),
  ];
}
