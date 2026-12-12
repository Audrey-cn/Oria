import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const electronDir = path.join(root, 'electron');
const preloadApiDir = path.join(electronDir, 'preload-api');
const ipcIndexPath = path.join(electronDir, 'ipc', 'index.ts');
const lifecyclePath = path.join(electronDir, 'app', 'lifecycle.ts');
// The single source of truth for channel names. Its exported const objects
// (INVOKE_CHANNELS / SEND_CHANNELS / ON_CHANNELS) are resolved as constants
// when preload (or main) code references them via `CHANNELS.KEY` /
// `CHANNELS['KEY']` — the object keys ARE the channel names.
const ipcChannelsRegistryPath = path.join(electronDir, 'shared', 'ipc-channels.ts');

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath, files);
    } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function read(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function rel(filePath) {
  return path.relative(root, filePath).replace(/\\/g, '/');
}

/**
 * Parse `const NAME = { key: 'value', ... }` object literals into a
 * property-name → string-value map. Shared by the main-process and preload
 * collectors so both sides resolve object-constant channel references the
 * same way (mirrors the pre-existing main-side `objectChannels` logic).
 */
function parseObjectLiteralConstants(text) {
  const objects = new Map();
  for (const object of text.matchAll(
    /const\s+([A-Z][A-Z0-9_]*)\s*=\s*\{([\s\S]*?)\}\s*(?:as const)?;/g
  )) {
    const properties = new Map();
    for (const property of object[2].matchAll(/([A-Za-z0-9_]+):\s*['"`]([^'"`]+)['"`]/g)) {
      properties.set(property[1], property[2]);
    }
    objects.set(object[1], properties);
  }
  return objects;
}

/**
 * Parse the shared channel registry (electron/shared/ipc-channels.ts).
 * Unlike ordinary object constants, registry entries carry metadata objects
 * (`'name': { type: 'invoke', ... }`), so the *key* of each property is the
 * channel name itself — the property map self-maps key → key.
 */
function parseRegistryConstants() {
  const objects = new Map();
  if (!fs.existsSync(ipcChannelsRegistryPath)) {
    return objects;
  }
  const text = read(ipcChannelsRegistryPath);
  for (const object of text.matchAll(
    /export const\s+([A-Z][A-Z0-9_]*)\s*=\s*\{([\s\S]*?)\}\s*as const;/g
  )) {
    const properties = new Map();
    for (const key of object[2].matchAll(/['"`]([^'"`]+)['"`]\s*:/g)) {
      properties.set(key[1], key[1]);
    }
    objects.set(object[1], properties);
  }
  return objects;
}

/**
 * Collect preload channels referenced through constants — `CHANNELS.KEY`,
 * `CHANNELS['KEY']` / `CHANNELS["KEY"]` / `` CHANNELS[`KEY`] `` — resolving
 * against object literals defined in the same file and the shared registry.
 * Literal-string usages (covered by collectChannels) are not matched here, so
 * the two collectors do not double-count. Unresolved constant references are
 * reported (and treated as a contract failure by the CLI) instead of being
 * silently dropped, preserving verification strength.
 */
export function collectPreloadConstantChannels(preloadFiles) {
  const registryConstants = parseRegistryConstants();
  const channels = new Map();
  const unresolved = [];

  const push = (kind, channel, filePath) => {
    if (!channels.has(channel)) {
      channels.set(channel, []);
    }
    channels.get(channel).push({ kind, file: rel(filePath) });
  };

  // Dot access and single/double/backtick bracket access.
  const patterns = [
    /ipcRenderer\s*\.\s*(invoke|send)\(\s*([A-Z][A-Z0-9_]*)\.([A-Za-z0-9_]+)/g,
    /ipcRenderer\s*\.\s*(invoke|send)\(\s*([A-Z][A-Z0-9_]*)\[\s*'([^']+)'\s*\]/g,
    /ipcRenderer\s*\.\s*(invoke|send)\(\s*([A-Z][A-Z0-9_]*)\[\s*"([^"]+)"\s*\]/g,
    /ipcRenderer\s*\.\s*(invoke|send)\(\s*([A-Z][A-Z0-9_]*)\[\s*`([^`]+)`\s*\]/g,
  ];

  for (const filePath of preloadFiles) {
    const text = read(filePath);
    // File-local constants take precedence over the registry on name clashes.
    const constants = new Map([...registryConstants, ...parseObjectLiteralConstants(text)]);
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const [, kind, objectName, key] = match;
        const channel = constants.get(objectName)?.get(key);
        if (!channel) {
          unresolved.push({ file: rel(filePath), kind, objectName, key });
          continue;
        }
        push(kind, channel, filePath);
      }
    }
  }

  return { channels, unresolved };
}

/**
 * Collect bare string literals in preload IPC calls (T-6: should use constants).
 * Returns a list of locations where `ipcRenderer.invoke('literal')` or
 * `ipcRenderer.send('literal')` is used directly instead of via a constant.
 */
export function collectPreloadBareLiterals(preloadFiles) {
  const bareLiterals = [];
  const pattern = /ipcRenderer\s*\.\s*(invoke|send)\(\s*['"`]([^'"`]+)['"`]/g;

  for (const filePath of preloadFiles) {
    const text = read(filePath);
    for (const match of text.matchAll(pattern)) {
      const [, kind, channel] = match;
      bareLiterals.push({
        file: rel(filePath),
        kind,
        channel,
      });
    }
  }
  return bareLiterals;
}

function collectChannels(files, regex) {
  const channels = new Map();
  for (const filePath of files) {
    const text = read(filePath);
    for (const match of text.matchAll(regex)) {
      const [, kind, channel] = match;
      if (!channels.has(channel)) {
        channels.set(channel, []);
      }
      channels.get(channel).push({ kind, file: rel(filePath) });
    }
  }
  return channels;
}

export function collectMainChannelDiscovery(files) {
  const channels = collectChannels(
    files,
    /ipcMain\.(handle|on)\(\s*(?:ch\s*\(\s*)?['"`]([^'"`]+)['"`]\s*\)?/g
  );
  const unresolvedObjectChannels = [];

  for (const filePath of files) {
    const text = read(filePath);
    // Workspace-scoped handlers use this local wrapper, whose implementation below
    // delegates directly to ipcMain.handle after validation and sender authorization.
    if (/ipcMain\.handle\(\s*channel\s*,/.test(text)) {
      for (const match of text.matchAll(/registerAuthorized\(\s*['"`]([^'"`]+)['"`]/g)) {
        const channel = match[1];
        if (!channels.has(channel)) {
          channels.set(channel, []);
        }
        channels.get(channel).push({ kind: 'handle', file: rel(filePath) });
      }
    }
    const constants = new Map();
    for (const match of text.matchAll(/const\s+([A-Z][A-Z0-9_]*)\s*=\s*['"`]([^'"`]+)['"`]/g)) {
      constants.set(match[1], match[2]);
    }
    for (const match of text.matchAll(/ipcMain\.(handle|on)\(\s*([A-Z][A-Z0-9_]*)/g)) {
      const [, kind, constantName] = match;
      const channel = constants.get(constantName);
      if (!channel) continue;
      if (!channels.has(channel)) {
        channels.set(channel, []);
      }
      channels.get(channel).push({ kind, file: rel(filePath) });
    }
    const objectChannels = parseObjectLiteralConstants(text);
    for (const match of text.matchAll(
      /ipcMain\.(handle|on)\(\s*([A-Z][A-Z0-9_]*)\.([A-Za-z0-9_]+)/g
    )) {
      const [, kind, objectName, property] = match;
      const channel = objectChannels.get(objectName)?.get(property);
      if (!channel) {
        unresolvedObjectChannels.push({ file: rel(filePath), kind, objectName, property });
        continue;
      }
      if (!channels.has(channel)) {
        channels.set(channel, []);
      }
      channels.get(channel).push({ kind, file: rel(filePath) });
    }
  }

  return { channels, unresolvedObjectChannels };
}

export function collectMainChannels(files) {
  return collectMainChannelDiscovery(files).channels;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const preloadFiles = [...walk(preloadApiDir), path.join(electronDir, 'quick-preload.ts')].filter(
    (filePath) => fs.existsSync(filePath)
  );
  const electronFiles = walk(electronDir);
  const rendererChannels = collectChannels(
    preloadFiles,
    /ipcRenderer\s*\.\s*(invoke|send)\(\s*(?:ch\s*\(\s*)?['"`]([^'"`]+)['"`]\s*\)?/g
  );
  const preloadConstantDiscovery = collectPreloadConstantChannels(preloadFiles);
  for (const [channel, usages] of preloadConstantDiscovery.channels.entries()) {
    if (!rendererChannels.has(channel)) {
      rendererChannels.set(channel, []);
    }
    rendererChannels.get(channel).push(...usages);
  }
  const mainDiscovery = collectMainChannelDiscovery(electronFiles);
  const mainChannels = mainDiscovery.channels;
  const channelFailures = [];
  for (const [channel, usages] of rendererChannels.entries()) {
    const expectedMainKind = usages.some((usage) => usage.kind === 'send') ? 'on' : 'handle';
    const handlers = mainChannels.get(channel) ?? [];
    if (!handlers.some((handler) => handler.kind === expectedMainKind)) {
      channelFailures.push({ channel, expectedMainKind, usages });
    }
  }
  const registrationFailures = [];
  const registrationEntrypointText = [ipcIndexPath, lifecyclePath].map(read).join('\n');
  const registeredFunctions = new Set();
  for (const match of registrationEntrypointText.matchAll(
    /\b(register\w+(?:Ipc|Handlers))\s*\(/g
  )) {
    registeredFunctions.add(match[1]);
  }
  for (const match of registrationEntrypointText.matchAll(
    /\[\s*['"`][^'"`]+['"`]\s*,\s*(register\w+(?:Ipc|Handlers))\s*\]/g
  )) {
    registeredFunctions.add(match[1]);
  }
  for (const filePath of electronFiles) {
    if (!/[/\\]ipc\.ts$/.test(filePath) && !/[/\\]ipc[/\\][^/\\]+\.ipc\.ts$/.test(filePath)) {
      continue;
    }
    if (path.resolve(filePath) === path.resolve(ipcIndexPath)) {
      continue;
    }
    const text = read(filePath);
    for (const match of text.matchAll(/export function (register\w+(?:Ipc|Handlers))\s*\(/g)) {
      const registerName = match[1];
      if (!registeredFunctions.has(registerName)) {
        registrationFailures.push({ registerName, file: rel(filePath) });
      }
    }
  }
  if (
    channelFailures.length ||
    registrationFailures.length ||
    mainDiscovery.unresolvedObjectChannels.length ||
    preloadConstantDiscovery.unresolved.length
  ) {
    console.error('IPC contract verification failed.');
    if (channelFailures.length) {
      console.error('\nMissing main-process handlers for preload channels:');
      for (const failure of channelFailures) {
        console.error(`- ${failure.channel} expects ipcMain.${failure.expectedMainKind}`);
        for (const usage of failure.usages) {
          console.error(`  used by ${usage.file}`);
        }
      }
    }
    if (registrationFailures.length) {
      console.error('\nUnregistered IPC handler groups:');
      for (const failure of registrationFailures) {
        console.error(`- ${failure.registerName} exported from ${failure.file}`);
      }
    }
    if (mainDiscovery.unresolvedObjectChannels.length) {
      console.error('\nUnresolved object-constant IPC channel references:');
      for (const failure of mainDiscovery.unresolvedObjectChannels) {
        console.error(`- ${failure.file}: ${failure.objectName}.${failure.property}`);
      }
    }
    if (preloadConstantDiscovery.unresolved.length) {
      console.error('\nUnresolved preload constant-constant IPC channel references:');
      for (const failure of preloadConstantDiscovery.unresolved) {
        console.error(
          `- ${failure.file}: ${failure.kind}(${failure.objectName}['${failure.key}'])`
        );
      }
    }
    process.exit(1);
  }

  // T-6: Report bare string literals in preload files (should use constants)
  const preloadBareLiterals = collectPreloadBareLiterals(preloadFiles);
  if (preloadBareLiterals.length) {
    console.warn(
      `\nWarning: ${preloadBareLiterals.length} bare string literal(s) found in preload IPC calls (T-6: consider using constants):`
    );
    // Group by file for readability
    const grouped = new Map();
    for (const item of preloadBareLiterals) {
      if (!grouped.has(item.file)) grouped.set(item.file, []);
      grouped.get(item.file).push(item);
    }
    for (const [file, items] of grouped.entries()) {
      console.warn(`  ${file}: ${items.length} occurrence(s)`);
      for (const item of items.slice(0, 5)) {
        console.warn(`    ${item.kind}('${item.channel}')`);
      }
      if (items.length > 5) console.warn(`    ... and ${items.length - 5} more`);
    }
  }

  console.log(
    `IPC contract verification passed: ${rendererChannels.size} preload channel(s), ${mainChannels.size} main channel(s).`
  );
}
