import { verifyRpeDelivery } from './rpe-runtime.mjs';
import { withOriaCoreVerificationIsolation } from './oria-core-verification-isolation.mjs';
import { assertDmgBudget } from './package-size-budgets.mjs';
import { spawnSync } from 'node:child_process';
import { extractFile, listPackage } from '@electron/asar';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const projectRoot = process.cwd();
const supportedGrammars = ['typescript', 'tsx', 'javascript', 'python', 'go', 'rust', 'java'];

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function defaultArtifact() {
  if (process.platform === 'darwin') {
    const appBundle = path.join(
      projectRoot,
      'release',
      process.arch === 'arm64' ? 'mac-arm64' : 'mac',
      'Oria.app'
    );
    return {
      executable: path.join(appBundle, 'Contents', 'MacOS', 'Oria'),
      resources: path.join(appBundle, 'Contents', 'Resources'),
    };
  }
  if (process.platform === 'win32') {
    const directory = process.arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked';
    const appDirectory = path.join(projectRoot, 'release', directory);
    return {
      executable: path.join(appDirectory, 'Oria.exe'),
      resources: path.join(appDirectory, 'resources'),
    };
  }
  const appDirectory = path.join(projectRoot, 'release', 'linux-unpacked');
  return {
    executable: path.join(appDirectory, 'oria'),
    resources: path.join(appDirectory, 'resources'),
  };
}

const explicitExecutable = argumentValue('--executable');
const explicitResources = argumentValue('--resources');
if (Boolean(explicitExecutable) !== Boolean(explicitResources)) {
  throw new Error('--executable and --resources must be provided together.');
}
const artifact = explicitExecutable
  ? {
      executable: path.resolve(projectRoot, explicitExecutable),
      resources: path.resolve(projectRoot, explicitResources),
    }
  : defaultArtifact();
const archive = path.join(artifact.resources, 'app.asar');
const unpacked = path.join(artifact.resources, 'app.asar.unpacked');

for (const requiredPath of [artifact.executable, archive, unpacked]) {
  if (!existsSync(requiredPath)) {
    throw new Error(`Packaged runtime path does not exist: ${requiredPath}`);
  }
}

const pluginDirectory = path.join(artifact.resources, 'plugins', 'builtin');
const distributable = new Set([
  'runtime',
  'superpowers',
  'skills-collection',
  'excalidraw',
  'github-code-review',
]);
for (const entry of readdirSync(pluginDirectory, { withFileTypes: true })) {
  if (!entry.isDirectory() || !distributable.has(entry.name)) {
    throw new Error('Unreviewed plugin resource in distribution: ' + entry.name);
  }
}
for (const name of distributable) {
  if (!existsSync(path.join(pluginDirectory, name)))
    throw new Error('Missing bundled resource: ' + name);
}
console.log('DISTRIBUTION_PLUGIN_SET_OK');

const archiveBytes = statSync(archive).size;
if (archiveBytes > 105_000_000) {
  throw new Error(`Packaged app.asar exceeds 105000000 bytes: ${archiveBytes} bytes`);
}
console.log(`PACKAGED_ASAR_SIZE_OK ${archiveBytes}`);

if (process.platform === 'darwin' && !explicitExecutable) {
  const releaseRoot = path.join(projectRoot, 'release');
  const dmgCandidates = readdirSync(releaseRoot)
    .filter((entry) => entry.endsWith(`-${process.arch}.dmg`))
    .map((entry) => path.join(releaseRoot, entry))
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
  if (dmgCandidates.length === 0) {
    throw new Error(`Packaged macOS DMG does not exist for ${process.arch}.`);
  }
  const dmgBytes = statSync(dmgCandidates[0]).size;
  assertDmgBudget(dmgBytes);
  console.log(`PACKAGED_DMG_SIZE_OK ${dmgBytes}`);
}

const allowedAsarTopLevelEntries = new Set(['node_modules', 'out', 'package.json']);
const rendererOnlyPackages = [
  '@sentry/react',
  '@xterm/addon-fit',
  '@xterm/xterm',
  'katex',
  'lucide-react',
  'mermaid',
  'react',
  'react-dom',
  'react-markdown',
  'react-router',
  'rehype-katex',
  'remark-gfm',
  'remark-math',
  'shiki',
  'zustand',
  'classic-level',
];
const asarEntries = listPackage(archive).map((entry) =>
  entry.replaceAll('\\', '/').replace(/^\/+/, '')
);
const asarTopLevelEntries = Array.from(
  new Set(asarEntries.map((entry) => entry.split('/')[0]).filter(Boolean))
).sort();
const unexpectedAsarTopLevelEntries = asarTopLevelEntries.filter(
  (entry) => !allowedAsarTopLevelEntries.has(entry)
);
if (unexpectedAsarTopLevelEntries.length > 0) {
  throw new Error(
    `Unexpected packaged app.asar top-level entries: ${unexpectedAsarTopLevelEntries.join(', ')}`
  );
}
console.log(`PACKAGED_ASAR_BOUNDARY_OK ${asarTopLevelEntries.join(',')}`);

const packagedRendererOnlyDependencies = rendererOnlyPackages.filter((dependency) => {
  const packageRoot = `node_modules/${dependency}`;
  return asarEntries.some((entry) => entry === packageRoot || entry.startsWith(`${packageRoot}/`));
});
if (packagedRendererOnlyDependencies.length > 0) {
  throw new Error(
    `Renderer-only dependency leaked into packaged runtime: ${packagedRendererOnlyDependencies.join(', ')}`
  );
}
console.log(
  `PACKAGED_RUNTIME_DEPENDENCY_BOUNDARY_OK ${rendererOnlyPackages.length} renderer-only packages excluded`
);

const packagedMainEntries = asarEntries.filter(
  (entry) => entry.startsWith('out/main/') && entry.endsWith('.mjs')
);
if (packagedMainEntries.length === 0) {
  throw new Error('Packaged app.asar does not contain any main-process modules.');
}
const packagedMain = packagedMainEntries
  .map((entry) => extractFile(archive, entry.split('/').join(path.sep)).toString('utf8'))
  .join('\n');
if (
  !packagedMain.includes('app.asar.unpacked') ||
  !packagedMain.includes('Tree-sitter runtime initialization failed')
) {
  throw new Error(
    'Packaged main bundle does not contain the Tree-sitter app.asar resolver and fallback diagnostic.'
  );
}

const oauthRuntimeMarkers = [
  'mcp-oauth-vault.json',
  'mcp:cancel-oauth',
  'Secure credential storage is unavailable',
  '127.0.0.1',
  'finishAuth',
];
const missingOAuthMarkers = oauthRuntimeMarkers.filter((marker) => !packagedMain.includes(marker));
if (missingOAuthMarkers.length > 0 || packagedMain.includes('mcp:complete-oauth')) {
  throw new Error(
    `Packaged native MCP OAuth boundary mismatch: missing=${missingOAuthMarkers.join(',') || 'none'}`
  );
}
console.log(`PACKAGED_MCP_OAUTH_BOUNDARY_OK ${oauthRuntimeMarkers.length} markers`);

const smokeProgram = String.raw`
(async () => {
  const fs = require('fs');
  const path = require('path');
  const archive = process.env.NEWCC_PACKAGE_ASAR;
  const unpacked = process.env.NEWCC_PACKAGE_UNPACKED;
  const grammars = JSON.parse(process.env.NEWCC_TREE_SITTER_GRAMMARS);
  const grammarDirectory = path.join(
    unpacked,
    'node_modules',
    '@repomix',
    'tree-sitter-wasms',
    'out'
  );
  const actualGrammars = fs
    .readdirSync(grammarDirectory)
    .filter((name) => name.endsWith('.wasm'))
    .sort();
  const expectedGrammars = grammars
    .map((grammar) => 'tree-sitter-' + grammar + '.wasm')
    .sort();
  if (JSON.stringify(actualGrammars) !== JSON.stringify(expectedGrammars)) {
    throw new Error(
      'Packaged grammar boundary mismatch: expected=' +
        JSON.stringify(expectedGrammars) +
        ' actual=' +
        JSON.stringify(actualGrammars)
    );
  }

  const bindingPath = path.join(
    archive,
    'node_modules',
    'web-tree-sitter',
    'web-tree-sitter.cjs'
  );
  const runtimeWasm = path.join(
    unpacked,
    'node_modules',
    'web-tree-sitter',
    'web-tree-sitter.wasm'
  );
  const grammarWasm = path.join(grammarDirectory, 'tree-sitter-typescript.wasm');
  const module = require(bindingPath);
  const Parser = module.Parser || module.default || module;
  const Language = module.Language || Parser.Language;
  await Parser.init({ locateFile: () => runtimeWasm });
  const language = await Language.load(grammarWasm);
  const parser = new Parser();
  parser.setLanguage(language);
  const tree = parser.parse('export function packagedSmoke() { return 42 }');
  const syntaxTree = tree.rootNode.toString();
  if (tree.rootNode.type !== 'program' || !syntaxTree.includes('function_declaration')) {
    throw new Error('Tree-sitter did not produce the expected TypeScript AST: ' + syntaxTree);
  }
  tree.delete();
  if (typeof parser.delete === 'function') parser.delete();
  console.log('PACKAGED_TREE_SITTER_OK ' + syntaxTree);

  if (process.platform === 'win32') {
    const packagedModules = path.join(archive, 'node_modules');
    const Database = require(path.join(packagedModules, 'better-sqlite3'));
    const database = new Database(':memory:');
    try {
      if (database.prepare('SELECT 1 AS healthy').get().healthy !== 1) {
        throw new Error('Packaged SQLite failed its in-memory query.');
      }
    } finally {
      database.close();
    }

    // Resolve the same native file as get-windows without calling its window APIs.
    const manifest = path.join(packagedModules, 'get-windows', 'package.json');
    const preGyp = require(path.join(packagedModules, '@mapbox', 'node-pre-gyp'));
    const bindingPath = preGyp.find(manifest);
    const binding = require(bindingPath);
    if (typeof binding.getActiveWindow !== 'function' || typeof binding.getOpenWindows !== 'function') {
      throw new Error('Packaged get-windows native binding lacks the expected exports.');
    }
    console.log('PACKAGED_WINDOWS_NATIVE_OK');
  }

  const nodePty = require(path.join(archive, 'node_modules', 'node-pty'));
  const ptyOutput = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => {
      try { terminal.kill(); } catch {}
      reject(new Error('Packaged node-pty smoke timed out.'));
    }, 10000);
    const childProgram =
      "process.stdout.write('TTY:' + [process.stdin.isTTY, process.stdout.isTTY, process.stderr.isTTY].join(','))";
    // The Windows Electron executable is a GUI app. Use the console Node
    // executable for the child while exercising node-pty from the packaged app.
    const consoleExecutable =
      process.platform === 'win32' ? process.env.NEWCC_PACKAGE_CONSOLE_NODE : process.execPath;
    const terminal = nodePty.spawn(consoleExecutable, ['-e', childProgram], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: path.dirname(archive),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', TERM: 'xterm-256color' },
    });
    terminal.onData((data) => {
      output += data;
    });
    terminal.onExit(({ exitCode }) => {
      clearTimeout(timeout);
      if (exitCode !== 0) {
        reject(new Error('Packaged node-pty child exited with code ' + exitCode + ': ' + output));
        return;
      }
      resolve(output);
    });
  });
  if (!ptyOutput.includes('TTY:true,true,true')) {
    throw new Error('Packaged node-pty did not create a real TTY: ' + ptyOutput);
  }
  console.log('PACKAGED_NODE_PTY_OK ' + ptyOutput.trim());

  const { pathToFileURL } = require('url');
  const os = require('os');
  const pluginRuntimeRoot = path.join(
    process.env.NEWCC_PACKAGE_RESOURCES,
    'plugins',
    'builtin',
    'runtime'
  );
  const prebuildsRoot = path.join(
    pluginRuntimeRoot,
    'node_modules',
    'classic-level',
    'prebuilds'
  );
  const expectedPrebuild =
    process.platform === 'darwin'
      ? 'darwin-x64+arm64'
      : process.platform + '-' + process.arch;
  const packagedPrebuilds = fs.readdirSync(prebuildsRoot).sort();
  if (JSON.stringify(packagedPrebuilds) !== JSON.stringify([expectedPrebuild])) {
    throw new Error(
      'Packaged ClassicLevel prebuild boundary mismatch: expected=' +
        expectedPrebuild +
        ' actual=' +
        JSON.stringify(packagedPrebuilds)
    );
  }

  const { ClassicLevel } = await import(
    pathToFileURL(path.join(pluginRuntimeRoot, 'classic-level.mjs')).href
  );
  const levelRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newcc-packaged-classic-level-'));
  const level = new ClassicLevel(levelRoot, {
    keyEncoding: 'utf8',
    valueEncoding: 'utf8',
  });
  try {
    await level.open();
    await level.put('packaged-smoke', 'ok');
    if ((await level.get('packaged-smoke')) !== 'ok') {
      throw new Error('Packaged ClassicLevel round-trip returned an unexpected value.');
    }
  } finally {
    await level.close();
    fs.rmSync(levelRoot, { recursive: true, force: true });
  }
  console.log('PACKAGED_CLASSIC_LEVEL_OK ' + expectedPrebuild);
  if (process.platform === 'win32') {
    // ConPTY may retain worker handles after its child exits.
    process.stdout.write('', () => process.exit(0));
  }
})().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});
`;

const isCrossArchDarwinSmoke = (() => {
  if (process.platform !== 'darwin' || !explicitExecutable) return false;
  const inspected = spawnSync('/usr/bin/file', ['-b', artifact.executable], {
    encoding: 'utf8',
    shell: false,
  });
  const archInfo = `${inspected.stdout ?? ''}`.trim();
  const hostMarker = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const targetMarker = process.arch === 'arm64' ? 'x86_64' : 'arm64';
  return inspected.status === 0 && archInfo.includes(targetMarker) && !archInfo.includes(hostMarker);
})();

if (isCrossArchDarwinSmoke) {
  const targetArch = process.arch === 'arm64' ? 'x64' : 'arm64';
  const targetMarker = targetArch === 'x64' ? 'x86_64' : 'arm64';
  const releaseRoot = path.join(projectRoot, 'release');
  const dmgCandidates = readdirSync(releaseRoot)
    .filter((entry) => entry.endsWith(`-${targetArch}.dmg`))
    .map((entry) => path.join(releaseRoot, entry))
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
  if (dmgCandidates.length === 0) {
    throw new Error(`Packaged macOS DMG does not exist for ${targetArch}.`);
  }
  const dmgBytes = statSync(dmgCandidates[0]).size;
  assertDmgBudget(dmgBytes);
  console.log(`PACKAGED_DMG_SIZE_OK ${dmgBytes}`);
  const helper = path.join(
    unpacked,
    'node_modules',
    'node-pty',
    'prebuilds',
    `darwin-${targetArch}`,
    'spawn-helper'
  );
  const helperInfo = spawnSync('/usr/bin/file', ['-b', helper], {
    encoding: 'utf8',
    shell: false,
  });
  if (helperInfo.status !== 0 || !`${helperInfo.stdout ?? ''}`.includes(targetMarker)) {
    throw new Error(`Expected ${targetMarker} node-pty helper at ${helper}`);
  }
  console.log(`PACKAGED_CROSS_ARCH_MAC_OK darwin-${targetArch}`);
} else {
  const result = spawnSync(artifact.executable, ['-e', smokeProgram], {
    cwd: path.dirname(projectRoot),
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NEWCC_PACKAGE_ASAR: archive,
      NEWCC_PACKAGE_UNPACKED: unpacked,
      NEWCC_PACKAGE_RESOURCES: artifact.resources,
      NEWCC_PACKAGE_CONSOLE_NODE: process.execPath,
      NEWCC_TREE_SITTER_GRAMMARS: JSON.stringify(supportedGrammars),
    },
  });

  if (result.status !== 0) {
    throw new Error(
      `Packaged runtime smoke failed (status=${String(result.status)}):\n${result.stderr || result.stdout}`
    );
  }
  if (!result.stdout.includes('PACKAGED_TREE_SITTER_OK')) {
    throw new Error(
      `Packaged Tree-sitter smoke did not emit its success marker:\n${result.stdout}`
    );
  }
  if (process.platform === 'win32' && !result.stdout.includes('PACKAGED_WINDOWS_NATIVE_OK')) {
    throw new Error(
      `Packaged Windows native checks did not emit their success marker:\n${result.stdout}`
    );
  }
  if (!result.stdout.includes('PACKAGED_NODE_PTY_OK')) {
    throw new Error(`Packaged node-pty smoke did not emit its success marker:\n${result.stdout}`);
  }
  if (!result.stdout.includes('PACKAGED_CLASSIC_LEVEL_OK')) {
    throw new Error(
      `Packaged ClassicLevel smoke did not emit its success marker:\n${result.stdout}`
    );
  }

  process.stdout.write(result.stdout);
}

await withOriaCoreVerificationIsolation((env) =>
  verifyRpeDelivery(
    path.join(
      artifact.resources,
      'oria-engine',
      'python',
      process.platform === 'win32' ? 'oria-engine.exe' : 'bin/oria-engine'
    ),
    env
  )
);
