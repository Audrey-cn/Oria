import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

// macOS verification uses a disposable loopback server, identity and known_hosts.
// Put root first on the Electron child's PATH so ssh never uses the account config.
export async function startSshLoopback() {
  const root = await mkdtemp('/private/tmp/oria-ssh-');
  const key = join(root, 'client');
  const hostKey = join(root, 'host');
  const username = userInfo().username;
  let daemon;
  let exited;
  async function close() {
    daemon?.kill();
    await exited;
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }

  try {
    const run = promisify(execFile);
    await Promise.all(
      [hostKey, key].map((file) =>
        run('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', file])
      )
    );
    const allocator = createServer().listen(0, '127.0.0.1');
    await once(allocator, 'listening');
    const { port } = allocator.address();
    await new Promise((resolve) => allocator.close(resolve));
    await writeFile(join(root, 'authorized_keys'), await readFile(key + '.pub'));
    await writeFile(
      join(root, 'sshd.conf'),
      [
        'ListenAddress 127.0.0.1',
        `Port ${port}`,
        `HostKey ${hostKey}`,
        `AuthorizedKeysFile ${root}/authorized_keys`,
        `PidFile ${root}/sshd.pid`,
        'StrictModes no',
        'UsePAM no',
        'DisableForwarding yes',
        'PermitUserRC no',
        `AllowUsers ${username}`,
        `SetEnv HOME=${root} ZDOTDIR=${root}`,
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
      ].join('\n') + '\n'
    );
    const publicKey = (await readFile(hostKey + '.pub', 'utf8')).trim();
    await writeFile(join(root, 'known_hosts'), `[127.0.0.1]:${port} ${publicKey}\n`);
    // macOS runs path_helper in /etc/zprofile and can put /usr/bin before the fixture.
    await writeFile(join(root, '.zprofile'), `export PATH="${root}:$PATH"\n`);
    await writeFile(
      join(root, 'ssh.conf'),
      [
        'Host *',
        `  UserKnownHostsFile ${root}/known_hosts`,
        '  GlobalKnownHostsFile /dev/null',
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
      ].join('\n') + '\n'
    );
    await writeFile(
      join(root, 'ssh'),
      `#!/bin/sh\n: > "${root}/ssh-used" || exit 1\nexec /usr/bin/ssh -F "${root}/ssh.conf" "$@"\n`,
      {
        mode: 0o700,
      }
    );
    daemon = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', join(root, 'sshd.conf')], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    exited = new Promise((resolve) => daemon.once('close', resolve));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Loopback sshd startup timed out')), 10_000);
      let diagnostics = '';
      function finish(error) {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      }
      daemon.once('error', finish);
      daemon.once('close', () => finish(new Error(`Loopback sshd exited: ${diagnostics}`)));
      daemon.stderr.on('data', (chunk) => {
        diagnostics = (diagnostics + chunk).slice(-4096);
        if (diagnostics.includes(`Server listening on 127.0.0.1 port ${port}.`)) finish();
      });
    });
    return { root, key, username, port, close };
  } catch (error) {
    await close();
    throw error;
  }
}
