import { spawnSync } from 'node:child_process';

// node-pty catches a dlopen error and reports the last (missing) fallback
// instead. Load the actual release binding in its own Electron ABI first.
const probe = `
  const binding = require(require('node:path').join(process.resourcesPath,
    'app.asar.unpacked/node_modules/node-pty/build/Release/pty.node'));
  require('node:assert/strict').equal(typeof binding.fork, 'function');
  console.log('ORIA_LINUX_PTY_LOADED');
`;

export function verifyLinuxPty(executable) {
  const result = spawnSync(executable, ['-e', probe], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 || !result.stdout.split(/\r?\n/).includes('ORIA_LINUX_PTY_LOADED')) {
    throw new Error(
      `Linux terminal preflight failed for ${executable} (status=${result.status}):\n` +
        (result.stderr || result.stdout || 'No binding confirmation')
    );
  }
}
