import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function checkPortableTree(root) {
  for (const item of await readdir(root, { withFileTypes: true })) {
    if (item.isDirectory()) await checkPortableTree(path.join(root, item.name));
    else if (!item.isFile() || /\.(node|dylib|dll|so|exe)$/i.test(item.name)) {
      throw new Error(`Unexpected non-portable WhatsApp dependency: ${item.name}`);
    }
  }
}

// Release-only, after verifying the copied sources and before sealing the final tree.
// No lifecycle scripts, host npmrc, user tokens, links or native optional packages.
export async function stageWhatsAppBridge(packagedRoot) {
  const bridge = path.join(packagedRoot, 'scripts', 'whatsapp-bridge');
  const manifest = await readFile(path.join(bridge, 'package.json'));
  const lock = await readFile(path.join(bridge, 'package-lock.json'), 'utf8');
  const { lockfileVersion, packages } = JSON.parse(lock);
  if (lockfileVersion !== 3 || !packages?.['node_modules/@whiskeysockets/baileys']) {
    throw new Error('Missing locked WhatsApp bridge dependencies');
  }
  for (const [name, entry] of Object.entries(packages)) {
    if (!name) continue;
    if (
      !entry.resolved?.startsWith('https://registry.npmjs.org/') ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity) ||
      entry.link
    ) {
      throw new Error(`Unpinned WhatsApp dependency: ${name}`);
    }
  }
  const cwd = await mkdtemp(path.join(tmpdir(), 'oria-bridge-'));
  try {
    await writeFile(path.join(cwd, 'package.json'), manifest);
    await writeFile(path.join(cwd, 'package-lock.json'), lock);
    const args = [
      'ci',
      '--ignore-scripts',
      '--omit=dev',
      '--omit=optional',
      '--no-bin-links',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
    ];
    const env = { HOME: cwd, USERPROFILE: cwd, PATH: process.env.PATH };
    let command = 'npm';
    if (process.platform === 'win32') {
      env.SystemRoot = process.env.SystemRoot;
      command = process.execPath;
      args.unshift(path.join(path.dirname(command), 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    }
    await run(command, args, { cwd, env, timeout: 240_000, windowsHide: true });
    const modules = path.join(cwd, 'node_modules');
    await checkPortableTree(modules);
    const hash = createHash('sha256').update(manifest).digest('hex').slice(0, 16);
    await writeFile(path.join(modules, '.hermes-pkg-hash'), hash);
    await cp(modules, path.join(bridge, 'node_modules'), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
